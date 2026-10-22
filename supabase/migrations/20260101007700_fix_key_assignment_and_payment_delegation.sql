-- =====================================================================
-- 77. Correcciones del flujo KEY/valet detectadas en la prueba en vivo.
--
--   (a) El rol KEY perdio `assignments.manage`: la migracion 300
--       (`operational_roles`) borra TODOS los permisos de los roles de campo y
--       los re-siembra, pero su seed del KEY omite `assignments.manage` que la
--       migracion 13 (`key_assigns_valet`) habia agregado. Como
--       `assign_delivery_driver` y la politica `service_assignments_write`
--       exigen ese permiso, el KEY recibia 403 al dar salida ("no autorizado
--       para asignar entregas") y el flujo se rompia ahi. Se reasegura de forma
--       idempotente para que no vuelva a perderse.
--
--   (b) El cobro delegado al valet se perdia: cuando el BANCO pide el retiro
--       con "quien cobra = el valet que entregue", `orders.payment_owner` queda
--       en 'DELIVERER' como INTENCION, y la delegacion real debia resolverse al
--       asignar el conductor. Pero `assign_delivery_driver` solo escribia
--       `delivery_assigned_to`: `payment_delegated_to` quedaba null, el valet no
--       veia "Cobrar" y la orden se quedaba sin cobrar. Ahora, si la orden tiene
--       `payment_owner = 'DELIVERER'`, se delega el cobro al mismo conductor
--       asignado; si es 'BANK' (o null), se limpia la delegacion.
-- =====================================================================

begin;

-- (a) El KEY necesita asignar entregas (dar salida, crear asignaciones).
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
cross join public.permissions p
where r.code = 'KEY'
  and p.code = 'assignments.manage'
on conflict do nothing;

-- (b) Al asignar el conductor desde el KEY, resolver la delegacion del cobro.
create or replace function public.assign_delivery_driver(p_order_id uuid, p_user_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_branch uuid;
  v_owner  text;
begin
  if not public.has_permission('assignments.manage') then
    raise exception 'no autorizado para asignar entregas' using errcode = '42501';
  end if;

  select o.branch_id, o.payment_owner
    into v_branch, v_owner
    from public.orders o
   where o.id = p_order_id;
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

  -- `DELIVERER` = el valet que entregue cobra: el mismo conductor asignado.
  -- `BANK` (o sin definicion) = cobra el banco: sin delegacion a valet.
  update public.orders
     set delivery_assigned_to = p_user_id,
         delivery_assigned_at = case when p_user_id is null then null else now() end,
         payment_delegated_to = case
           when p_user_id is not null and v_owner = 'DELIVERER' then p_user_id
           else null
         end,
         payment_delegated_at = case
           when p_user_id is not null and v_owner = 'DELIVERER' then now()
           else null
         end
   where id = p_order_id;
end;
$$;

comment on function public.assign_delivery_driver(uuid, uuid) is
  'Asigna (o limpia con null) el conductor que lleva el vehiculo al punto de entrega. Exige assignments.manage y acceso a la sede; el destinatario debe ser un valet ACTIVE de esa sede. Si la orden tiene payment_owner=DELIVERER, delega tambien el cobro al conductor asignado.';

commit;
