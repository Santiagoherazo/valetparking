-- ============================================================================
-- 42. Seguridad de dinero: RLS, sobrepago y reembolsos (lote 1 de la auditoria)
--
-- 1) Elimina la rama "dueno" (`o.user_id = auth.uid()`) de las politicas de
--    *escritura* de `order_items` y `order_status_history`: los clientes ya no
--    tienen cuenta (tabla `customers`, migracion 40), asi que esa via quedaba
--    siendo un agujero de seguridad para el personal autenticado.
--
-- 2) `payments_write` (ALL con rama dueno + payments.manage) se reemplaza por
--    una politica de SOLO INSERT con `payments.manage`: nadie puede tocar el
--    estado, monto o reembolsos de un pago directamente. Los reembolsos pasan
--    obligatoriamente por el RPC `refund_payment`.
--
-- 3) Trigger `payments_overpay_guard`: ninguna insercion puede superar el
--    saldo de la orden (total menos lo ya cobrado neto de reembolsos), con una
--    tolerancia de 0,01 para el redondeo. Antes el tope solo lo ponia la UI.
--
-- 4) RPC `refund_payment`: reembolso parcial con confirmacion desde la app,
--    exige el permiso `payments.refund` y el ambito de la sede. Un reembolso
--    parcial deja el pago APPROVED (el neto cobrado baja); solo el reembolso
--    total lo marca REFUNDED. Se otorga `payments.refund` tambien a Banco.
-- ============================================================================

begin;

-- ----------------------------------------------------------------------------
-- 1) Quitar la rama dueno en escrituras de order_items / order_status_history
-- ----------------------------------------------------------------------------

drop policy if exists order_items_write on order_items;

create policy order_items_write on order_items
  for all to authenticated
  using (
    exists (
      select 1
      from public.orders o
      where o.id = order_items.order_id
        and public.has_permission('orders.manage')
        and (public.has_global_scope() or o.branch_id = public.current_branch_id())
    )
  )
  with check (
    exists (
      select 1
      from public.orders o
      where o.id = order_items.order_id
        and public.has_permission('orders.manage')
        and (public.has_global_scope() or o.branch_id = public.current_branch_id())
    )
  );

drop policy if exists order_status_history_insert on order_status_history;

create policy order_status_history_insert on order_status_history
  for insert to authenticated
  with check (
    exists (
      select 1
      from public.orders o
      where o.id = order_status_history.order_id
        and public.has_permission('orders.manage')
        and (public.has_global_scope() or o.branch_id = public.current_branch_id())
    )
  );

-- ----------------------------------------------------------------------------
-- 2) payments: solo INSERT con payments.manage (nada de UPDATE/DELETE directo)
-- ----------------------------------------------------------------------------

drop policy if exists payments_write on payments;

create policy payments_insert on payments
  for insert to authenticated
  with check (
    exists (
      select 1
      from public.orders o
      where o.id = payments.order_id
        and public.has_permission('payments.manage')
        and (public.has_global_scope() or o.branch_id = public.current_branch_id())
    )
  );

-- ----------------------------------------------------------------------------
-- 3) Tope de sobrepago (server-side)
-- ----------------------------------------------------------------------------

create or replace function public.payments_overpay_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_total numeric;
  v_paid   numeric;
begin
  select total into v_total
    from public.orders
   where id = new.order_id;

  if v_total is null then
    raise exception 'La orden a la que pertenece el pago no existe';
  end if;

  -- Neto ya cobrado (los reembolsos restan) sin contar la fila que se inserta
  -- y, si es un UPDATE de monto, sin contar esta misma fila.
  select coalesce(sum(p.amount - p.refunded_amount), 0)
    into v_paid
    from public.payments p
   where p.order_id = new.order_id
     and (tg_op = 'INSERT' or p.id <> new.id);

  if (v_paid + new.amount) > v_total + 0.01 then
    raise exception
      'Sobrepago en la orden: el saldo es % y este pago lo supera',
      v_total;
  end if;

  return new;
end;
$$;

drop trigger if exists payments_overpay_guard on payments;

create trigger payments_overpay_guard
  before insert or update of amount on payments
  for each row execute function public.payments_overpay_guard();

-- ----------------------------------------------------------------------------
-- 4) RPC de reembolso (parcial) con permiso y ambito
-- ----------------------------------------------------------------------------

create or replace function public.refund_payment(payment_id uuid, amount numeric)
returns table (status public.payment_status, refunded_amount numeric)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_order_id  uuid;
  v_branch    uuid;
  v_amount    numeric;
  v_refunded  numeric;
  v_remaining numeric;
  v_status    public.payment_status;
  v_new       public.payment_status;
begin
  if not public.has_permission('payments.refund') then
    raise exception 'No tienes permiso para reembolsar pagos';
  end if;

  if amount is null or amount <= 0 then
    raise exception 'El monto del reembolso debe ser mayor a cero';
  end if;

  select p.order_id, o.branch_id, p.amount, p.refunded_amount, p.status
    into v_order_id, v_branch, v_amount, v_refunded, v_status
    from public.payments p
    join public.orders o on o.id = p.order_id
   where p.id = payment_id;

  if v_order_id is null then
    raise exception 'El pago no existe';
  end if;

  if v_status <> 'APPROVED'::public.payment_status then
    raise exception 'Solo se pueden reembolsar pagos aprobados';
  end if;

  if not public.has_global_scope() and v_branch <> public.current_branch_id() then
    raise exception 'El pago pertenece a otra sede';
  end if;

  v_remaining := v_amount - v_refunded;
  if amount > v_remaining + 0.01 then
    raise exception
      'El reembolso supera el saldo reembolsable de este pago (%)',
      v_remaining;
  end if;

  v_refunded := v_refunded + amount;
  -- Solo el reembolso total pone el pago REFUNDED: un parcial deja APPROVED y
  -- el neto cobrado se calcula como (amount - refunded_amount).
  if v_refunded >= (v_amount - 0.001) then
    v_new := 'REFUNDED'::public.payment_status;
  else
    v_new := 'APPROVED'::public.payment_status;
  end if;

  update public.payments
     set refunded_amount = v_refunded,
         status = v_new,
         refunded_at = now(),
         updated_at = now()
   where id = payment_id;

  return query select v_new, v_refunded;
end;
$$;

revoke all on function public.refund_payment(uuid, numeric) from public;
grant execute on function public.refund_payment(uuid, numeric) to authenticated;

-- ----------------------------------------------------------------------------
-- 4b) Los reembolsos los gestiona tesoreria (Banco) y Administrador
-- ----------------------------------------------------------------------------

insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r, public.permissions p
where r.name = 'Banco'
  and p.code = 'payments.refund'
on conflict (role_id, permission_id) do nothing;

commit;