-- ============================================================================
-- 44. orders/ratings: quitar la referencia muerta a users (user_id)
--
-- La migracion 40 (split_customers_from_users) copio los clientes a la tabla
-- `customers` y agrego `customer_id` a vehicles/orders/ratings, pero dejo
-- `orders.user_id` y `ratings.user_id` (NOT NULL, FK -> users) en su lugar.
-- Como los clientes ya no viven en `users`, crear una orden fallaba: el insert
-- ponia `user_id` = id del cliente y la FK a `users` lo rechazaba (y omitirlo
-- rompia el NOT NULL).
--
-- Se eliminan esas columnas (el dataset y el front ya usan `customer_id`, que
-- `dataset_load` expone como `user_id` para no cambiar el contrato) y se rehacen
-- las politicas RLS que todavia tenian la rama muerta `o.user_id = auth.uid()`:
-- los clientes no tienen cuenta de acceso, asi que esa rama nunca puede darse.
--
-- Orden importante: las policies dependen de la columna, asi que se recrean
-- (ya sin la rama cliente) ANTES de hacer `drop column`.
-- ============================================================================
begin;

-- 1) Rehacer politicas RLS dependientes de orders: se elimina la rama
--    `o.user_id = auth.uid()` y queda solo el staff por permiso + sede
--    (`can_access_branch` ya contempla el alcance global).

drop policy if exists order_items_select on public.order_items;
create policy order_items_select on public.order_items for select to authenticated
  using (exists (
    select 1 from public.orders o where o.id = order_items.order_id
      and public.has_permission('orders.view') and public.can_access_branch(o.branch_id)));

drop policy if exists order_status_history_select on public.order_status_history;
create policy order_status_history_select on public.order_status_history for select to authenticated
  using (exists (
    select 1 from public.orders o where o.id = order_status_history.order_id
      and public.has_permission('orders.view') and public.can_access_branch(o.branch_id)));

drop policy if exists payments_select on public.payments;
create policy payments_select on public.payments for select to authenticated
  using (exists (
    select 1 from public.orders o where o.id = payments.order_id
      and public.has_permission('payments.view') and public.can_access_branch(o.branch_id)));

drop policy if exists vehicle_inspections_select on public.vehicle_inspections;
create policy vehicle_inspections_select on public.vehicle_inspections for select to authenticated
  using (exists (
    select 1 from public.orders o where o.id = vehicle_inspections.order_id
      and public.has_permission('inspections.view') and public.can_access_branch(o.branch_id)));
drop policy if exists vehicle_inspections_write on public.vehicle_inspections;
create policy vehicle_inspections_write on public.vehicle_inspections for all to authenticated
  using (exists (
    select 1 from public.orders o where o.id = vehicle_inspections.order_id
      and public.has_permission('inspections.manage') and public.can_access_branch(o.branch_id)))
  with check (exists (
    select 1 from public.orders o where o.id = vehicle_inspections.order_id
      and public.has_permission('inspections.manage') and public.can_access_branch(o.branch_id)));

drop policy if exists vehicle_inspection_photos_select on public.vehicle_inspection_photos;
create policy vehicle_inspection_photos_select on public.vehicle_inspection_photos for select to authenticated
  using (exists (
    select 1 from public.vehicle_inspections vi
    join public.orders o on o.id = vi.order_id
    where vi.id = vehicle_inspection_photos.inspection_id
      and public.has_permission('inspections.view') and public.can_access_branch(o.branch_id)));
drop policy if exists vehicle_inspection_photos_write on public.vehicle_inspection_photos;
create policy vehicle_inspection_photos_write on public.vehicle_inspection_photos for all to authenticated
  using (exists (
    select 1 from public.vehicle_inspections vi
    join public.orders o on o.id = vi.order_id
    where vi.id = vehicle_inspection_photos.inspection_id
      and public.has_permission('inspections.manage') and public.can_access_branch(o.branch_id)))
  with check (exists (
    select 1 from public.vehicle_inspections vi
    join public.orders o on o.id = vi.order_id
    where vi.id = vehicle_inspection_photos.inspection_id
      and public.has_permission('inspections.manage') and public.can_access_branch(o.branch_id)));

drop policy if exists damage_claims_select on public.damage_claims;
create policy damage_claims_select on public.damage_claims for select to authenticated
  using (exists (
    select 1 from public.orders o where o.id = damage_claims.order_id
      and public.has_permission('orders.view') and public.can_access_branch(o.branch_id)));
drop policy if exists damage_claims_write on public.damage_claims;
create policy damage_claims_write on public.damage_claims for all to authenticated
  using (exists (
    select 1 from public.orders o where o.id = damage_claims.order_id
      and public.has_permission('orders.manage') and public.can_access_branch(o.branch_id)))
  with check (exists (
    select 1 from public.orders o where o.id = damage_claims.order_id
      and public.has_permission('orders.manage') and public.can_access_branch(o.branch_id)));

drop policy if exists parking_operations_select on public.parking_operations;
create policy parking_operations_select on public.parking_operations for select to authenticated
  using (exists (
    select 1 from public.order_items oi
    join public.orders o on o.id = oi.order_id
    where oi.id = parking_operations.order_item_id
      and public.has_permission('parking.view') and public.can_access_branch(o.branch_id)));
drop policy if exists parking_operations_write on public.parking_operations;
create policy parking_operations_write on public.parking_operations for all to authenticated
  using (exists (
    select 1 from public.order_items oi
    join public.orders o on o.id = oi.order_id
    where oi.id = parking_operations.order_item_id
      and public.has_permission('parking.operate') and public.can_access_branch(o.branch_id)))
  with check (exists (
    select 1 from public.order_items oi
    join public.orders o on o.id = oi.order_id
    where oi.id = parking_operations.order_item_id
      and public.has_permission('parking.operate') and public.can_access_branch(o.branch_id)));

-- 2) Indice que dependia de orders.user_id
drop index if exists public.orders_user_created_idx;

-- 3) Quitar las columnas (arrastra la FK, el NOT NULL y cualquier indice derivado)
alter table public.orders drop column if exists user_id;
alter table public.ratings drop column if exists user_id;

commit;
