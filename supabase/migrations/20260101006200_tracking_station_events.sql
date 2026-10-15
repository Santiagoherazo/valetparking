-- =====================================================================
-- Bitacora por puntos de referencia (geocercas de estaciones)
-- =====================================================================
-- Hasta ahora `tracking_events` solo registraba entradas/salidas de un
-- parqueadero (`parking_lot_id`). Las estaciones (`stations`) ya tienen geocerca
-- (lat/lng + radio, migracion 46) pero esos cruces no se guardaban. Se agrega
-- `station_id` para que el valet registre cuando pasa por cada punto de
-- referencia de la ruta y el BANCO vea la bitacora actualizada sola, sin que el
-- valet tenga que marcar "iniciar ruta" a mano.
--
-- Ademas se incluye `tracking` en `dataset_load` para que la bitacora del banco
-- llegue por el mismo refresco en vivo del resto del dataset.
-- =====================================================================

alter table public.tracking_events
  add column if not exists station_id uuid references public.stations (id) on delete set null;

comment on column public.tracking_events.station_id is
  'Estacion (punto de referencia) cuyo geocerco cruzo el valet, si aplica.';

create index if not exists tracking_events_station_idx
  on public.tracking_events (station_id, occurred_at desc)
  where station_id is not null;

-- ---------------------------------------------------------------------------
-- dataset_load: se agrega el bloque `tracking` (ultimos 1000 eventos).
-- ---------------------------------------------------------------------------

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
    ), '[]'::jsonb)
  );
$$;

comment on function public.dataset_load() is
  'Dataset completo con customers separado de users en un solo jsonb. Colapsa las peticiones de recarga en una.';

revoke execute on function public.dataset_load() from public, anon;
grant execute on function public.dataset_load() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Realtime: la bitacora del banco se refresca en vivo cuando el valet registra
-- un cruce de geocerca.
-- ---------------------------------------------------------------------------

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'tracking_events'
  ) then
    alter publication supabase_realtime add table public.tracking_events;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- dataset_change_marker: se agrega `tracking_events` para que el sondeo de
-- seguridad tambien detecte los cruces de geocerca.
-- ---------------------------------------------------------------------------

create or replace function public.dataset_change_marker()
returns jsonb
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select jsonb_object_agg(t, jsonb_build_object('l', l, 'n', n))
  from (
    select 'roles' as t, max(updated_at) as l, count(*) as n from public.roles
    union all select 'branches', max(updated_at), count(*) from public.branches
    union all select 'users', max(updated_at), count(*) from public.users
    union all select 'vehicles', max(updated_at), count(*) from public.vehicles
    union all select 'services', max(updated_at), count(*) from public.services
    union all select 'service_rates', max(updated_at), count(*) from public.service_rates
    union all select 'coupons', max(updated_at), count(*) from public.coupons
    union all select 'parking_spaces', max(updated_at), count(*) from public.parking_spaces
    union all select 'orders', max(updated_at), count(*) from public.orders
    union all select 'order_items', max(updated_at), count(*) from public.order_items
    union all select 'order_status_history', max(changed_at), count(*) from public.order_status_history
    union all select 'payments', max(updated_at), count(*) from public.payments
    union all select 'parking_operations', max(updated_at), count(*) from public.parking_operations
    union all select 'service_assignments', max(updated_at), count(*) from public.service_assignments
    union all select 'vehicle_inspections', max(updated_at), count(*) from public.vehicle_inspections
    union all select 'vehicle_inspection_photos', max(created_at), count(*) from public.vehicle_inspection_photos
    union all select 'damage_claims', max(updated_at), count(*) from public.damage_claims
    union all select 'ratings', max(created_at), count(*) from public.ratings
    union all select 'shift_schedules', max(updated_at), count(*) from public.shift_schedules
    union all select 'tracking_events', max(occurred_at), count(*) from public.tracking_events
  ) t;
$$;

revoke execute on function public.dataset_change_marker() from public, anon;
grant execute on function public.dataset_change_marker() to authenticated, service_role;
