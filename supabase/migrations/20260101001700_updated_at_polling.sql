-- =====================================================================
-- 17. Marca de cambio (updated_at) para el sondeo incremental
--
-- El refresco en vivo comparara max(updated_at) por tabla para decidir si hace
-- falta recargar el dataset completo. payments y service_rates cambian despues
-- del alta (reembolsos / estado y tarifas) y no tenian updated_at;
-- vehicle_inspections puede editarse (kilometraje, observaciones). Sin esta
-- marca esos cambios no se podrian detectar.
--
-- Las tablas append-only (ratings, vehicle_inspection_photos,
-- order_status_history) no se tocan: su deteccion va por created_at/changed_at.
-- =====================================================================

alter table public.payments
  add column if not exists updated_at timestamptz not null default now();
alter table public.service_rates
  add column if not exists updated_at timestamptz not null default now();
alter table public.vehicle_inspections
  add column if not exists updated_at timestamptz not null default now();

-- Las filas existentes no han cambiado desde su alta: sin esto el primer
-- sondeo veria un updated_at reciente en todas y recargaria sin necesidad.
update public.payments set updated_at =
  greatest(created_at, coalesce(paid_at, created_at), coalesce(refunded_at, created_at));
update public.service_rates set updated_at = created_at;
update public.vehicle_inspections set updated_at = created_at;

drop trigger if exists payments_set_updated_at on public.payments;
create trigger payments_set_updated_at before update on public.payments
  for each row execute function public.set_updated_at();

drop trigger if exists service_rates_set_updated_at on public.service_rates;
create trigger service_rates_set_updated_at before update on public.service_rates
  for each row execute function public.set_updated_at();

drop trigger if exists vehicle_inspections_set_updated_at on public.vehicle_inspections;
create trigger vehicle_inspections_set_updated_at before update on public.vehicle_inspections
  for each row execute function public.set_updated_at();