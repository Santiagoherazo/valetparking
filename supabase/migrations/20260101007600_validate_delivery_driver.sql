-- =====================================================================
-- 76. Validacion del destinatario al asignar entregas.
--
-- `assign_delivery_driver` (KEY) y `delegate_delivery_and_payment` (BANCO)
-- escribian `orders.delivery_assigned_to` / `payment_delegated_to` con
-- cualquier uuid, sin comprobar que fuera un valet ACTIVE de la sede de la
-- orden. Un id equivocado (otro valet, un usuario de otra sede o incluso un
-- id de sesion que ya no corresponde a ninguna fila viva) dejaba la entrega
-- asignada a alguien que nunca la veria: para el valet que opera, el vehiculo
-- "desaparecia" de Entregas y el bloqueo de "un carro por valet" no se
-- resolvia solo. Este fue el origen del reporte "al entregar no se reactivan
-- los botones".
--
-- Ambas RPC siguen aceptando `null` (limpiar la asignacion). Cuando viene un
-- uuid, se exige que sea un usuario VALET, ACTIVE y que `can_access_branch`
-- permita la sede de la orden.
-- =====================================================================

begin;

create or replace function public.assign_delivery_driver(p_order_id uuid, p_user_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_branch uuid;
begin
  if not public.has_permission('assignments.manage') then
    raise exception 'no autorizado para asignar entregas' using errcode = '42501';
  end if;

  select o.branch_id into v_branch from public.orders o where o.id = p_order_id;
  if v_branch is null then
    raise exception 'orden no encontrada' using errcode = 'P0002';
  end if;
  if not public.can_access_branch(v_branch) then
    raise exception 'no autorizado para esta sede' using errcode = '42501';
  end if;

  -- El destinatario (cuando no es null) tiene que ser un valet ACTIVE de la
  -- sede de la orden: si no, la entrega quedaria asignada a alguien que no la
  -- vera y el vehiculo se le bloquearia al valet equivocado.
  if p_user_id is not null and not exists (
    select 1
    from public.users u
    join public.roles r on r.id = u.role_id
    where u.id = p_user_id
      and u.deleted_at is null
      and u.status = 'ACTIVE'
      and r.code = 'VALET'
      and u.branch_id = v_branch
  ) then
    raise exception 'el conductor debe ser un valet activo de la sede de la orden'
      using errcode = '22023';
  end if;

  update public.orders
     set delivery_assigned_to = p_user_id,
         delivery_assigned_at = case when p_user_id is null then null else now() end
   where id = p_order_id;
end;
$$;

comment on function public.assign_delivery_driver(uuid, uuid) is
  'Asigna (o limpia con null) el conductor que lleva el vehiculo al punto de entrega. Exige assignments.manage y acceso a la sede; el destinatario debe ser un valet ACTIVE de esa sede.';

create or replace function public.delegate_delivery_and_payment(p_order_id uuid, p_user_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_branch uuid;
begin
  if not public.has_permission('assignments.manage') then
    raise exception 'No autorizado para delegar la entrega.'
      using errcode = '42501';
  end if;

  select o.branch_id into v_branch
  from public.orders o
  where o.id = p_order_id and public.can_access_branch(o.branch_id);

  if v_branch is null then
    raise exception 'Sin acceso a la orden de esa sede.'
      using errcode = '42501';
  end if;

  if p_user_id is not null and not exists (
    select 1
    from public.users u
    join public.roles r on r.id = u.role_id
    where u.id = p_user_id
      and u.deleted_at is null
      and u.status = 'ACTIVE'
      and r.code = 'VALET'
      and u.branch_id = v_branch
  ) then
    raise exception 'el valet delegado debe ser un valet activo de la sede de la orden'
      using errcode = '22023';
  end if;

  update public.orders
     set delivery_assigned_to = p_user_id,
         delivery_assigned_at = case when p_user_id is null then null else now() end,
         payment_delegated_to = p_user_id,
         payment_delegated_at = case when p_user_id is null then null else now() end
   where id = p_order_id;
end;
$$;

comment on function public.delegate_delivery_and_payment(uuid, uuid) is
  'El BANCO delega en un valet la entrega y el cobro de una orden (o lo limpia con null). Exige assignments.manage y acceso a la sede; el valet debe ser ACTIVE de esa sede.';

commit;
