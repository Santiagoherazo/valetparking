-- =====================================================================
-- 57. `assign_delivery_driver`: el KEY asigna quien lleva el vehiculo al
--     punto de entrega.
--
-- El retiro lo pide el BANCO, pero el conductor que trae el vehiculo de vuelta
-- se elige en el KEY, al marcarlo listo. Escribir `orders.delivery_assigned_to`
-- directo NO funciona para el KEY: la politica `orders_update` exige
-- `orders.manage`, permiso que el KEY no tiene (solo `orders.view`). La escritura
-- silenciosamente afectaba 0 filas (RLS no lanza error), asi que la asignacion
-- se perdia. Este RPC `security definer` escribe el campo con una comprobacion
-- puntual (`assignments.manage`, que si tienen KEY/BANCO/VALET/ADMIN) y acota la
-- orden a la sede de quien pide.
-- =====================================================================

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

  update public.orders
     set delivery_assigned_to = p_user_id,
         delivery_assigned_at = case when p_user_id is null then null else now() end
   where id = p_order_id;
end;
$$;

comment on function public.assign_delivery_driver(uuid, uuid) is
  'Asigna (o limpia con null) el conductor que lleva el vehiculo al punto de entrega. Exige assignments.manage y acceso a la sede.';

revoke execute on function public.assign_delivery_driver(uuid, uuid) from public, anon;
grant execute on function public.assign_delivery_driver(uuid, uuid) to authenticated, service_role;
