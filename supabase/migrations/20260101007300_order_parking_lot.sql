-- ---------------------------------------------------------------------------
-- orders.parking_lot_id + dataset_load
--
-- El BANCO elige, al recibir el vehiculo, el parqueadero al que ira (puede
-- haber varios por sede). Se guarda en la orden para que el VALET lo vea
-- preseleccionado al recibir las llaves; si no elige, decide el valet.
-- ---------------------------------------------------------------------------

alter table public.orders
  add column if not exists parking_lot_id uuid references public.parking_lots (id) on delete set null;

comment on column public.orders.parking_lot_id is
  'Parqueadero de destino elegido en el ingreso (referencia; el valet puede cambiarlo al recibir las llaves).';

create index if not exists orders_parking_lot_idx
  on public.orders (parking_lot_id) where parking_lot_id is not null;

CREATE OR REPLACE FUNCTION public.dataset_load()
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
               o.destination_station_id, o.sector_id, o.delivery_location, o.parking_lot_id,
               o.received_by, o.delivered_by, o.delivery_assigned_to, o.payment_delegated_to, o.payment_owner, o.coupon_id, o.status,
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
        select p.id, p.order_item_id, p.parking_space_id, p.parking_lot_id,
               p.vehicle_id, p.ticket_code,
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
    ), '[]'::jsonb),

    'tracking', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.occurred_at desc)
      from (
        select id, order_id, branch_id, user_id, parking_lot_id, station_id,
               event_type, latitude, longitude, accuracy_m, distance_m, occurred_at
        from public.tracking_events
        order by occurred_at desc
        limit 1000
      ) t
    ), '[]'::jsonb),

    'modules', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.sort_order, t.key)
      from (
        select m.id, m.key, m.label, m.description, m.icon, m.sort_order,
               m.is_active, m.is_system,
               coalesce((
                 select jsonb_agg(mr.role_code order by mr.role_code)
                 from public.module_roles mr
                 where mr.module_id = m.id
               ), '[]'::jsonb) as roles
        from public.modules m
      ) t
    ), '[]'::jsonb),

    'settings', coalesce((
      select jsonb_object_agg(s.key, s.value)
      from public.app_settings s
    ), '{}'::jsonb)
  );
$function$
