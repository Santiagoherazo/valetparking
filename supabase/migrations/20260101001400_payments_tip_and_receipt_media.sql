-- =====================================================================
-- 14. Propina en pagos + comprobante de transferencia
--
--   * `payments.tip`: la propina se registra aparte del valor del
--     servicio. `amount` sigue siendo solo el valor del servicio (la
--     propina no entra al total de la orden ni al IVA: tax_rate = 0).
--   * `media_kind` agrega `RECEIPT` para el comprobante de una
--     transferencia: el BANCO no puede confirmar una transferencia sin
--     evidencia y hasta ahora no existia un tipo para guardarla.
-- ============================================================================

alter table public.payments
  add column if not exists tip numeric(12,2) not null default 0;

comment on column public.payments.tip is
  'Propina asociada al pago. No forma parte de amount (valor del servicio).';

do $$
begin
  alter table public.payments
    add constraint payments_tip_non_negative check (tip >= 0);
exception
  when duplicate_object then null;
end $$;

do $$
begin
  alter type media_kind add value if not exists 'RECEIPT';
exception
  when duplicate_object then null;
end $$;
