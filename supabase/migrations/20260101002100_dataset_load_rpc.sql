-- =====================================================================
-- 21. dataset_load(): carga del dataset en una sola peticion
-- =====================================================================
--
-- Antes, cada recarga disparaba 17 peticiones HTTP independientes (una por
-- tabla) contra PostgREST. Con varios dispositivos a la vez el pool del pooler
-- se satura y las peticiones hacen cola: medido, la carga escalaba de forma
-- lineal (~+1 s por dispositivo) hasta ~35 s con 30 dispositivos.
--
-- Esta funcion arma el dataset completo en el servidor y lo devuelve como un
-- solo jsonb, asi que cada recarga pasa de 17 peticiones a 1. El servidor hace
-- los joins/agregados (antes los hacia PostgREST con embeds).
--
-- La forma de las claves y las columnas es identica a la que espera
-- `loadSupabaseDataset` (los embeds `roles`, `order_items`, `users` y
-- `vehicle_inspection_photos` se replican como subobjetos/subarreglos).
--
-- `security invoker`: corre con los privilegios y las RLS del usuario que
-- llama, igual que las peticiones PostgREST que reemplaza.
-- =====================================================================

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

    'vehicles', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select id, user_id, plate, brand, model, year, color, vehicle_type, status
        from public.vehicles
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
        select o.id, o.order_number, o.branch_id, o.user_id, o.vehicle_id, o.station_id,
               o.received_by, o.delivered_by, o.delivery_assigned_to, o.coupon_id, o.status,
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
        select id, order_id, user_id, staff_id, score, nps, comment, created_at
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
  'Dataset completo (todas las tablas visibles para la sesion) en un solo jsonb. Colapsa las 17 peticiones de cada recarga en una.';

-- La app solo la llama con sesion: se quita a PUBLIC y a anon.
revoke execute on function public.dataset_load() from public, anon;
grant execute on function public.dataset_load() to authenticated, service_role;