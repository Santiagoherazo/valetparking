-- ============================================================================
-- 54. Ordenes: una sola orden abierta por vehiculo
-- ============================================================================
--
-- Regla de negocio: un mismo vehiculo (placa) no puede tener dos ordenes
-- abiertas a la vez; no puede estar dos veces adentro del parqueadero. En el
-- historial general si puede repetirse (hoy vino, manana vuelve): en cuanto la
-- orden pasa a COMPLETED o CANCELLED deja de contar.
--
-- La app ya lo valida (`findOpenOrderForVehicle` en createOrder + la vista
-- BANCO), pero este indice unico parcial lo garantiza a nivel de base para
-- cualquier punto de alta, incluso fuera de la app.
-- ============================================================================

create unique index if not exists orders_one_open_per_vehicle
  on public.orders (vehicle_id)
  where status in ('PENDING'::order_status, 'IN_PROGRESS'::order_status);

comment on index public.orders_one_open_per_vehicle is
  'Regla: un vehiculo no puede tener dos ordenes abiertas a la vez.';
