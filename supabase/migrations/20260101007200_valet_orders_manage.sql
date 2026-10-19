-- ============================================================================
-- El VALET confirma la entrega en la orden (y puede completarla al cobrar)
-- ----------------------------------------------------------------------------
-- La entrega en dos pasos (valet confirma -> despues se cobra) escribe tres
-- cosas en tablas protegidas por `orders.manage`:
--
--   * `order_items.status = COMPLETED`  (politica `order_items_write`)
--   * `orders.delivered_by`             (politica `orders_update`)
--   * `orders.status  = COMPLETED`      (al cobrar, `maybeCompleteDelivery`,
--     junto con `order_status_history`, cuya politica exige lo mismo)
--
-- El VALET no tenia ese permiso y PostgREST no falla: RLS filtra la fila y el
-- update devuelve 0 filas sin error. El resultado era una entrega "hecha" a
-- medias: la operacion de parqueo pasaba a DELIVERED, pero el item seguia
-- ACTIVE, `delivered_by` quedaba nulo (el valet nunca sumaba entregas en su
-- historial) y la orden nunca podia completarse aunque estuviera pagada. Mismo
-- problema de fondo que cerro `20260101006600_...` para el BANCO.
--
-- Se otorga `orders.manage` al VALET (el mismo alcance operativo que ya tiene
-- el BANCO) y, para que ese alcance no se salga de su sede, `orders_update`
-- queda con el mismo filtro de sede que ya usan `order_items_write` y las
-- politicas de pagos. Quien tenga alcance global no cambia.
--
-- Idempotente: se puede correr varias veces.
-- ============================================================================

begin;

insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
cross join public.permissions p
where r.code = 'VALET'
  and p.code = 'orders.manage'
on conflict do nothing;

drop policy if exists orders_update on public.orders;
create policy orders_update on public.orders for update to authenticated
  using (
    public.has_permission('orders.manage')
    and (public.has_global_scope() or branch_id = public.current_branch_id())
  )
  with check (
    public.has_permission('orders.manage')
    and (public.has_global_scope() or branch_id = public.current_branch_id())
  );

commit;
