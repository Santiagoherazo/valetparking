-- =====================================================================
-- 20. Realtime en las tablas del dataset
--
-- Hasta ahora solo `app_releases` estaba en la publicacion `supabase_realtime`,
-- asi que las cuentas abiertas a la vez no se enteraban de los cambios de las
-- otras hasta que corria el sondeo (60 s). Suscribirse a estas tablas permite
-- refrescar en cuanto alguien escribe, sin esperar ni tirar de sondeo.
--
-- Se anaden de forma idempotente: `alter publication ... add table` falla si la
-- tabla ya es miembro.
-- =====================================================================

do $$
declare
  t text;
begin
  foreach t in array array[
    'roles', 'branches', 'users', 'vehicles', 'services', 'service_rates',
    'coupons', 'parking_spaces', 'orders', 'order_items', 'order_status_history',
    'payments', 'parking_operations', 'service_assignments',
    'vehicle_inspections', 'vehicle_inspection_photos', 'damage_claims',
    'ratings', 'shift_schedules'
  ] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;