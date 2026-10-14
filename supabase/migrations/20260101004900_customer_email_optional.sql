-- ============================================================================
-- 49. Correo opcional en clientes
--
-- El cliente walk-in se registra con datos minimos (nombre + telefono). Antes
-- `customers.email` era NOT NULL y la app fabricaba un correo sintetico
-- (`cliente-<telefono>@valetparking.local`) solo para satisfacer el constraint.
-- Se quita el NOT NULL: el correo queda opcional y la app deja de inventarlo.
--
-- La unicidad se mantiene: en Postgres los NULL no colisionan entre si, asi que
-- varios clientes sin correo conviven sin romper `customers_email_unique`.
-- ============================================================================

alter table public.customers alter column email drop not null;
