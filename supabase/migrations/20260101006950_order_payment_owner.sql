-- =====================================================================
-- 69.5. `orders.payment_owner` para despliegues existentes
-- =====================================================================
-- La columna se agrego a mano en el proyecto original y quedo fuera de las
-- migraciones. La 60 ya la crea en instalaciones nuevas; esta migracion la
-- reasegura de forma idempotente para bases que ya pasaron por la 60 antes del
-- arreglo. La 70 (`dataset_load`) y la 73 la leen, asi que debe existir antes.
-- =====================================================================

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
