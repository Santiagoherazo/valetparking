-- =====================================================================
-- 19. Huella de cambio del dataset para el refresco en vivo
--
-- El polling recargaba las 19 tablas cada 60 s aunque nadie hubiera tocado
-- nada. Esta funcion devuelve, por tabla cargada, su ultima marca de cambio y
-- el numero de filas: el cliente la llama, compara con la anterior y solo
-- recarga el dataset si algo se movio.
--
-- Se incluye el conteo ademas del timestamp para detectar tambien los borrados
-- (un DELETE deja el `max(updated_at)` intacto pero baja el conteo).
--
-- `security invoker`: corre con los privilegios de quien llama, asi que las RLS
-- se aplican igual que en las consultas normales. No expone nada que el usuario
-- no pueda leer ya.
-- =====================================================================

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
  ) s;
$$;

comment on function public.dataset_change_marker() is
  'Ultima marca de cambio y conteo por tabla del dataset. El refresco en vivo lo usa para no recargar si nada cambio.';

-- Supabase otorga EXECUTE a anon/authenticated por defecto. Se quita a PUBLIC y
-- a anon (la app solo la llama con sesion); queda para authenticated y
-- service_role.
revoke execute on function public.dataset_change_marker() from public, anon;
grant execute on function public.dataset_change_marker() to authenticated, service_role;