-- ============================================================================
-- Deshacer una solicitud de retiro (equivocacion) sin anular la orden
-- ----------------------------------------------------------------------------
-- El BANCO puede pedir el retiro de un vehiculo por error. Mientras el patio no
-- lo haya traido, se puede deshacer: la operacion de parqueo vuelve a PARKED,
-- el vehiculo reaparece en "Recibidos" y se limpia el destino del retiro. La
-- orden sigue en curso (no se anula). Exige `parking.operate`, el mismo permiso
-- que permite solicitar el retiro.
-- ---------------------------------------------------------------------------

-- 1) La transicion EXIT_REQUESTED -> PARKED solo se permite desde el RPC
--    privilegiado (app.cancel_exit_request = on); el resto sigue igual.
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

  -- Anulacion privilegiada de la orden (revert_order): solo permite CANCELLED.
  if current_setting('app.revert_operation', true) = 'on' then
    v_allowed := array['CANCELLED'];
  end if;

  -- Deshacer una solicitud de retiro equivocada (cancel_parking_exit_request).
  if current_setting('app.cancel_exit_request', true) = 'on'
     and old.status = 'EXIT_REQUESTED' then
    v_allowed := array['PARKED'];
  end if;

  if not (new.status::text = any (v_allowed)) then
    raise exception 'Transicion de estado invalida en parking_operations: % -> %', old.status, new.status;
  end if;
  return new;
end;
$$;

-- 2) RPC para deshacer la solicitud de retiro de una operacion en curso.
create or replace function public.cancel_parking_exit_request(p_op_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid    uuid := auth.uid();
  v_op     public.parking_operations%rowtype;
  v_order  uuid;
  v_branch uuid;
begin
  if v_uid is null then
    raise exception 'Se requiere una sesion' using errcode = '42501';
  end if;
  if not public.has_permission('parking.operate') then
    raise exception 'No autorizado para cancelar solicitudes de retiro' using errcode = '42501';
  end if;

  select * into v_op from public.parking_operations where id = p_op_id;
  if not found then
    raise exception 'La operacion de parqueo no existe' using errcode = 'P0001';
  end if;
  if v_op.status <> 'EXIT_REQUESTED' then
    raise exception 'Solo se puede cancelar una solicitud de retiro en curso' using errcode = 'P0001';
  end if;

  select oi.order_id, o.branch_id into v_order, v_branch
  from public.order_items oi
  join public.orders o on o.id = oi.order_id
  where oi.id = v_op.order_item_id;

  if not public.can_access_branch(v_branch) then
    raise exception 'No tienes acceso a la sede de esta operación' using errcode = '42501';
  end if;

  perform set_config('app.cancel_exit_request', 'on', true);

  update public.parking_operations
     set status = 'PARKED',
         exit_requested_at = null,
         exit_reminder_at  = null,
         updated_at = now()
   where id = p_op_id;

  perform set_config('app.cancel_exit_request', 'off', true);

  -- El destino solo se eligio para este retiro: al deshacerlo, se limpia.
  if v_order is not null then
    update public.orders
       set destination_station_id = null,
           sector_id = null,
           delivery_location = null
     where id = v_order;
  end if;

  perform public.log_audit_event(
    'parking.exit_request_cancelled',
    'user_action',
    'parking_operations',
    'parking_operation',
    p_op_id::text,
    'success',
    'Solicitud de retiro cancelada',
    jsonb_build_object('order_id', v_order, 'parked_at', v_op.parked_at)
  );

  return jsonb_build_object('operation_id', p_op_id, 'status', 'PARKED', 'order_id', v_order);
end;
$$;

comment on function public.cancel_parking_exit_request(uuid) is
  'Deshace una solicitud de retiro: la operacion vuelve a PARKED y se limpia el destino.';

revoke all on function public.cancel_parking_exit_request(uuid) from public, anon;
grant execute on function public.cancel_parking_exit_request(uuid) to authenticated;
