-- ============================================================================
-- Reversion de operaciones (anular orden / corregir placa)
-- ----------------------------------------------------------------------------
-- Dos niveles segun que tan avanzada este la operacion:
--
--   operator (orders.revert): la orden aun no se ha recibido/parqueado o no
--     tiene pagos aprobados. Cualquier rol operativo (BANCO / VALET / KEY) puede
--     anularla o corregir la placa.
--   admin (orders.revert_any): la operacion ya avanzo (vehiculo recibido,
--     parqueado, entregado) o hay dinero aprobado. Solo ADMIN / DEVELOPER.
--
-- Nunca se borra: la orden pasa a CANCELLED con motivo, se cancelan items,
-- asignaciones y la operacion de parqueo, y todo queda en la bitacora.
-- ---------------------------------------------------------------------------

-- 1) Permisos nuevos.
insert into public.permissions (code, module, action, description) values
  ('orders.revert',     'orders', 'revert', 'Anular/corregir operaciones en curso'),
  ('orders.revert_any', 'orders', 'revert', 'Anular operaciones avanzadas o pagadas')
on conflict (code) do nothing;

-- TODO el personal operativo puede anular/revertir en estados tempranos.
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
join public.permissions p on p.code = 'orders.revert'
where r.code in ('ADMIN', 'DEVELOPER', 'BANCO', 'VALET', 'KEY')
on conflict do nothing;

-- Solo administracion reabre/revierte operaciones avanzadas o pagadas.
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
join public.permissions p on p.code = 'orders.revert_any'
where r.code in ('ADMIN', 'DEVELOPER')
on conflict do nothing;

-- 2) Permitir el paso a CANCELLED desde cualquier estado cuando la reversión la
--    ejecuta la app a través del RPC `public.revert_order` (flag de sesión).
create or replace function public.assert_order_status_transition()
returns trigger
language plpgsql
as $$
declare
  v_allowed text[];
begin
  if new.status = old.status then
    return new;
  end if;

  v_allowed := case old.status
    when 'PENDING'     then array['IN_PROGRESS','CANCELLED']
    when 'IN_PROGRESS' then array['COMPLETED','CANCELLED']
    else array[]::text[]
  end;

  -- Reversión privilegiada: permite anular incluso una orden COMPLETED.
  if current_setting('app.revert_operation', true) = 'on' then
    v_allowed := array['CANCELLED'];
  end if;

  if not (new.status::text = any (v_allowed)) then
    raise exception 'Transicion de estado invalida en orders: % -> %', old.status, new.status;
  end if;
  return new;
end;
$$;

create or replace function public.assert_parking_status_transition()
returns trigger
language plpgsql
as $$
declare
  v_allowed text[];
begin
  if new.status = old.status then
    return new;
  end if;

  v_allowed := case old.status
    when 'RECEIVED'           then array['PARKED','CANCELLED']
    when 'PARKED'             then array['EXIT_REQUESTED','CANCELLED']
    when 'EXIT_REQUESTED'     then array['READY_FOR_DELIVERY','CANCELLED']
    when 'READY_FOR_DELIVERY' then array['DELIVERED','CANCELLED']
    when 'DELIVERED'          then array['COMPLETED','CANCELLED']
    else array[]::text[]
  end;

  if current_setting('app.revert_operation', true) = 'on' then
    v_allowed := array['CANCELLED'];
  end if;

  if not (new.status::text = any (v_allowed)) then
    raise exception 'Transicion de estado invalida en parking_operations: % -> %', old.status, new.status;
  end if;
  return new;
end;
$$;

-- 3) Nivel de reversión de una orden: 'operator' | 'admin' | 'none'.
create or replace function public.order_revert_tier(p_order_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_status        order_status;
  v_approved      int;
  v_parking       text;
begin
  select status into v_status from public.orders where id = p_order_id;
  if v_status is null then
    return 'none';
  end if;
  if v_status = 'CANCELLED' then
    return 'none';
  end if;

  select count(*) into v_approved
  from public.payments
  where order_id = p_order_id and status = 'APPROVED';

  select po.status into v_parking
  from public.parking_operations po
  join public.order_items oi on oi.id = po.order_item_id
  where oi.order_id = p_order_id
  order by po.created_at desc
  limit 1;

  if v_status = 'COMPLETED' or v_approved > 0 then
    return 'admin';
  end if;

  -- Temprano: aún no se ha guardado el vehículo.
  if v_parking is null or v_parking in ('RECEIVED', 'PARKED') then
    return 'operator';
  end if;

  return 'admin';
end;
$$;

comment on function public.order_revert_tier(uuid) is
  'Nivel de reversión permitido para una orden (operator/admin/none).';

-- 4) Revertir (anular) una orden con motivo, respetando el nivel.
create or replace function public.revert_order(p_order_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid     uuid := auth.uid();
  v_tier    text;
  v_reason  text := nullif(trim(coalesce(p_reason, '')), '');
  v_order   public.orders%rowtype;
begin
  if v_uid is null then
    raise exception 'Se requiere una sesion' using errcode = '42501';
  end if;
  if v_reason is null then
    raise exception 'La reversión exige un motivo';
  end if;

  v_tier := public.order_revert_tier(p_order_id);
  if v_tier = 'none' then
    raise exception 'La orden no existe o ya está anulada' using errcode = 'P0001';
  end if;

  if v_tier = 'operator' and not public.has_permission('orders.revert') then
    raise exception 'No autorizado para anular esta operación' using errcode = '42501';
  end if;
  if v_tier = 'admin' and not public.has_permission('orders.revert_any') then
    raise exception 'Solo un administrador puede revertir una operación avanzada o pagada'
      using errcode = '42501';
  end if;

  select * into v_order from public.orders where id = p_order_id for update;

  -- Flag de sesión: habilita el paso a CANCELLED desde estados terminales.
  perform set_config('app.revert_operation', 'on', true);

  update public.orders
     set status = 'CANCELLED',
         cancel_reason = v_reason
   where id = p_order_id;

  update public.parking_operations po
     set status = 'CANCELLED'
   where po.order_item_id in (select id from public.order_items where order_id = p_order_id)
     and po.status <> 'CANCELLED';

  update public.order_items
     set status = 'CANCELLED'
   where order_id = p_order_id and status = 'ACTIVE';

  update public.service_assignments
     set status = 'CANCELLED'
   where order_item_id in (select id from public.order_items where order_id = p_order_id)
     and status not in ('COMPLETED', 'CANCELLED');

  perform set_config('app.revert_operation', 'off', true);

  perform public.log_audit_event(
    'order.revert',
    'user_action',
    'orders',
    'order',
    p_order_id::text,
    'success',
    v_reason,
    jsonb_build_object(
      'tier', v_tier,
      'previous_status', v_order.status,
      'order_number', v_order.order_number,
      'total', v_order.total
    )
  );

  return jsonb_build_object('order_id', p_order_id, 'tier', v_tier, 'status', 'CANCELLED');
end;
$$;

comment on function public.revert_order(uuid, text) is
  'Anula una orden (y su parqueo/items/asignaciones) respetando el nivel de reversión.';

-- 5) Corregir la placa de un vehículo mal registrado (solo en estados tempranos).
create or replace function public.correct_vehicle_plate(p_order_id uuid, p_new_plate text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid      uuid := auth.uid();
  v_plate    text;
  v_vehicle  uuid;
  v_tier     text;
  v_old      text;
begin
  if v_uid is null then
    raise exception 'Se requiere una sesion' using errcode = '42501';
  end if;
  if not public.has_permission('orders.revert') then
    raise exception 'No autorizado para corregir la operación' using errcode = '42501';
  end if;

  v_tier := public.order_revert_tier(p_order_id);
  if v_tier <> 'operator' then
    raise exception 'La placa solo puede corregirse mientras la operación no haya avanzado'
      using errcode = 'P0001';
  end if;

  v_plate := upper(trim(regexp_replace(coalesce(p_new_plate, ''), '[\s.\-]', '', 'g')));
  if v_plate !~ '^[A-Z0-9]{3,10}$' then
    raise exception 'Placa inválida: usa solo letras y números, entre 3 y 10 caracteres.';
  end if;

  select vehicle_id into v_vehicle from public.orders where id = p_order_id;
  if v_vehicle is null then
    raise exception 'La orden no tiene vehículo registrado' using errcode = 'P0001';
  end if;

  select plate into v_old from public.vehicles where id = v_vehicle;

  if exists (select 1 from public.vehicles where plate = v_plate and id <> v_vehicle) then
    raise exception 'La placa % ya está registrada en otro vehículo', v_plate
      using errcode = '23505';
  end if;

  update public.vehicles set plate = v_plate where id = v_vehicle;

  perform public.log_audit_event(
    'order.correct_plate',
    'user_action',
    'orders',
    'order',
    p_order_id::text,
    'success',
    format('Placa %s → %s', v_old, v_plate),
    jsonb_build_object('order_id', p_order_id, 'old_plate', v_old, 'new_plate', v_plate)
  );

  return jsonb_build_object('order_id', p_order_id, 'plate', v_plate);
end;
$$;

comment on function public.correct_vehicle_plate(uuid, text) is
  'Corrige la placa de un vehículo mal registrado mientras la operación es temprana.';

revoke execute on function public.order_revert_tier(uuid) from public, anon;
grant execute on function public.order_revert_tier(uuid) to authenticated;
revoke execute on function public.revert_order(uuid, text) from public, anon;
grant execute on function public.revert_order(uuid, text) to authenticated;
revoke execute on function public.correct_vehicle_plate(uuid, text) from public, anon;
grant execute on function public.correct_vehicle_plate(uuid, text) to authenticated;
