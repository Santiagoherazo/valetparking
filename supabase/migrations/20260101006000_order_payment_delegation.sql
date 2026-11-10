-- =====================================================================
-- Delegacion del cobro a un valet (entrega + pago)
-- =====================================================================
-- El BANCO puede entregar y cobrar el mismo, o delegar la entrega al VALET.
-- Hasta ahora una sola delegacion (`delivery_assigned_to`) implicaba tambien
-- cobrar. Se separa: `delivery_assigned_to` sigue siendo quien entrega, y
-- `payment_delegated_to` dice quien debe cobrar. Cuando el BANCO elige un valet
-- en "Delegar a" (formulario de pago) NO entrega: pasa entrega + cobro al valet,
-- que desde su app ve "Entregar y pagar" y el pago queda registrado en la orden
-- (sede/turno del banco).
--
-- Si el valet solo tiene la entrega (sin `payment_delegated_to`) ve unicamente
-- "Entregar el vehiculo", sin cobro.

alter table public.orders
  add column if not exists delivery_location text;

comment on column public.orders.delivery_location is
  'Ubicacion (texto libre) donde se entrego el vehiculo al cliente.';

alter table public.orders
  add column if not exists payment_delegated_to uuid references public.users(id) on delete set null,
  add column if not exists payment_delegated_at timestamptz;

-- Quien cobra la orden: el banco o el valet que entrega. Se define al pedir el
-- retiro; la delegacion real (`payment_delegated_to`) se resuelve al asignar
-- el conductor.
alter table public.orders
  add column if not exists payment_owner text not null default 'BANK';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'orders_payment_owner_check'
      and conrelid = 'public.orders'::regclass
  ) then
    alter table public.orders
      add constraint orders_payment_owner_check
      check (payment_owner in ('BANK', 'DELIVERER'));
  end if;
end;
$$;

comment on column public.orders.payment_owner is
  'Quien cobra la orden: BANK (el banco) o DELIVERER (el valet que entrega).';

comment on column public.orders.payment_delegated_to is
  'Valet a quien el BANCO delego el cobro de la entrega (null = lo cobra quien entrega).';
comment on column public.orders.payment_delegated_at is
  'Momento en que el BANCO delego el cobro de la entrega.';

-- El BANCO delega entrega + cobro de una orden a un valet (o lo limpia con null).
create or replace function public.delegate_delivery_and_payment(p_order_id uuid, p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.has_permission('assignments.manage') then
    raise exception 'No autorizado para delegar la entrega.'
      using errcode = '42501';
  end if;

  if not exists (
    select 1 from public.orders o
    where o.id = p_order_id and public.can_access_branch(o.branch_id)
  ) then
    raise exception 'Sin acceso a la orden de esa sede.'
      using errcode = '42501';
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
  'El BANCO delega en un valet la entrega y el cobro de una orden (o lo limpia con null). Exige assignments.manage y acceso a la sede.';

revoke execute on function public.delegate_delivery_and_payment(uuid, uuid) from public, anon;
grant execute on function public.delegate_delivery_and_payment(uuid, uuid) to authenticated, service_role;

create or replace function public.dataset_load()
returns jsonb
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'roles', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select id, code, name
        from public.roles
      ) t
    ), '[]'::jsonb),

    'branches', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select id, code, name, city, address, total_capacity, timezone
        from public.branches
      ) t
    ), '[]'::jsonb),

    'users', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select u.id, u.role_id, u.branch_id, u.name, u.last_name, u.document_type,
               u.document_number, u.email, u.phone, u.status, u.created_at, u.last_login_at,
               case when ro.id is null then null
                    else jsonb_build_object('code', ro.code) end as roles
        from public.users u
        left join public.roles ro on ro.id = u.role_id
      ) t
    ), '[]'::jsonb),

    'customers', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select c.id, c.branch_id, c.name, c.last_name, c.document_type,
               c.document_number, c.email, c.phone, c.status, c.created_at
        from public.customers c
      ) t
    ), '[]'::jsonb),

    'vehicles', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select v.id, v.customer_id as user_id, v.plate, v.brand, v.model, v.year, v.color, v.vehicle_type, v.status
        from public.vehicles v
      ) t
    ), '[]'::jsonb),

    'services', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select id, code, name, description, service_type, billing_unit, price, tax_rate, is_active
        from public.services
      ) t
    ), '[]'::jsonb),

    'serviceRates', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select id, service_id, branch_id, vehicle_type, price, valid_from, valid_to
        from public.service_rates
      ) t
    ), '[]'::jsonb),

    'coupons', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select id, code, type, value, valid_from, valid_to, max_uses, is_active
        from public.coupons
      ) t
    ), '[]'::jsonb),

    'spaces', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select id, branch_id, code, zone, floor, space_type, status
        from public.parking_spaces
      ) t
    ), '[]'::jsonb),

    'orders', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select o.id, o.order_number, o.branch_id, o.customer_id as user_id, o.vehicle_id, o.station_id,
               o.destination_station_id, o.sector_id, o.delivery_location,
               o.received_by, o.delivered_by, o.delivery_assigned_to, o.payment_delegated_to, o.coupon_id, o.status,
               o.source, o.subtotal, o.discount, o.tax, o.total, o.cancel_reason,
               o.requested_at, o.completed_at, o.cancelled_at, o.created_at,
               coalesce((
                 select jsonb_agg(to_jsonb(i) order by i.id)
                 from (
                   select id, order_id, service_id, quantity, unit_price, discount, subtotal, status
                   from public.order_items
                   where order_id = o.id
                 ) i
               ), '[]'::jsonb) as order_items
        from public.orders o
      ) t
    ), '[]'::jsonb),

    'history', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select h.id, h.order_id, h.from_status, h.to_status, h.changed_at,
               case when us.id is null then null
                    else jsonb_build_object('name', us.name, 'last_name', us.last_name) end as users
        from public.order_status_history h
        left join public.users us on us.id = h.changed_by
      ) t
    ), '[]'::jsonb),

    'payments', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select id, order_id, amount, tip, method, status, reference, refunded_amount,
               paid_at, refunded_at, created_at
        from public.payments
      ) t
    ), '[]'::jsonb),

    'operations', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select p.id, p.order_item_id, p.parking_space_id, p.vehicle_id, p.ticket_code,
               p.entry_at, p.parked_at, p.exit_requested_at, p.ready_at, p.exit_at,
               p.billed_minutes, p.status,
               case when oi.id is null then null
                    else jsonb_build_object('order_id', oi.order_id) end as order_items
        from public.parking_operations p
        left join public.order_items oi on oi.id = p.order_item_id
      ) t
    ), '[]'::jsonb),

    'assignments', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select a.id, a.order_item_id, a.staff_id, a.assignment_role, a.status,
               a.assigned_at, a.accepted_at, a.started_at, a.finished_at, a.reject_reason,
               case when oi.id is null then null
                    else jsonb_build_object('order_id', oi.order_id) end as order_items
        from public.service_assignments a
        left join public.order_items oi on oi.id = a.order_item_id
      ) t
    ), '[]'::jsonb),

    'inspections', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select i.id, i.order_id, i.vehicle_id, i.inspected_by, i.inspection_type, i.mileage,
               i.fuel_level, i.has_damage, i.customer_signed, i.observations, i.created_at,
               coalesce((
                 select jsonb_agg(to_jsonb(p) order by p.id)
                 from (
                   select id, inspection_id, photo_type, photo_url
                   from public.vehicle_inspection_photos
                   where inspection_id = i.id
                 ) p
               ), '[]'::jsonb) as vehicle_inspection_photos
        from public.vehicle_inspections i
      ) t
    ), '[]'::jsonb),

    'damageClaims', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select id, order_id, description, estimated_cost, paid_cost, status, opened_at, resolved_at
        from public.damage_claims
      ) t
    ), '[]'::jsonb),

    'ratings', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select id, order_id, customer_id as user_id, staff_id, score, nps, comment, created_at
        from public.ratings
      ) t
    ), '[]'::jsonb),

    'shifts', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select id, code, name, start_time, end_time, is_active
        from public.shift_schedules
      ) t
    ), '[]'::jsonb)
  );
$$;

comment on function public.dataset_load() is
  'Dataset completo con customers separado de users en un solo jsonb. Colapsa las peticiones de recarga en una.';

revoke execute on function public.dataset_load() from public, anon;
grant execute on function public.dataset_load() to authenticated, service_role;
