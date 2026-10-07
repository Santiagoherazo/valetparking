-- ---------------------------------------------------------------------------
-- Alta concurrente: numeracion de ordenes atomica y carga quirurgica.
--
-- 1. `next_order_number` hacia `max(...) + 1` sobre `orders`. Eso no es atomico:
--    dos altas simultaneas leen el mismo max y la segunda revienta contra el
--    unique de `orders.order_number`. Con varias cajas dando entrada a la vez,
--    "numero duplicado" no es hipotetico, es la carrera de siempre.
--    Se sustituye por un contador por dia con `insert ... on conflict do update`,
--    que ademas resuelve en una sola vuelta en vez de escanear `orders`.
--
-- 2. Indice parcial para el catalogo: las ordenes PENDING/IN_PROGRESS son las
--    unicas que se consultan en el patio. El resto (COMPLETED, CANCELLED) ya no
--    se necesita para operar y solo infla los indices.
-- ---------------------------------------------------------------------------

-- 1. Contador diario, atomico.

create table if not exists public.order_number_counters (
  day            date    primary key,
  last_sequence  bigint  not null default 0
);

comment on table public.order_number_counters is
  'Ultimo secuencia usado por dia para orders.order_number. Evita el max() concurrente.';

-- Las ordenes ya creadas sembrando el contador: sin esto, el primer alta del
-- dia arrancaria en 000001 y chocaria con las ordenes que ya existen.
insert into public.order_number_counters (day, last_sequence)
select
  (substring(o.order_number from '^ORD-(\d{8})-\d+$'))::date as day,
  max(substring(o.order_number from '[0-9]+$')::bigint) as last_sequence
from public.orders o
where o.order_number ~ '^ORD-\d{8}-\d+$'
group by 1
on conflict (day) do update
  set last_sequence = greatest(
    public.order_number_counters.last_sequence,
    excluded.last_sequence
  );

create or replace function public.next_order_number()
returns text
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_day   date   := current_date;
  v_seq   bigint;
  v_label text;
begin
  -- `do update ... returning` lee la fila ya bloqueada por el upsert: el
  -- contador avanza de a uno y dos altas concurrentes no pueden obtener el
  -- mismo numero.
  insert into public.order_number_counters as c (day, last_sequence)
  values (v_day, 1)
  on conflict (day) do update
    set last_sequence = c.last_sequence + 1
  returning last_sequence into v_seq;

  v_label := 'ORD-' || to_char(v_day, 'YYYYMMDD') || '-' || lpad(v_seq::text, 6, '0');
  return v_label;
end;
$$;

comment on function public.next_order_number() is
  'Siguiente numero de orden del dia (ORD-YYYYMMDD-000123). Atomico: dos altas concurrentes no pueden obtener el mismo.';

-- 2. Indice parcial para las consultas del patio.
--
-- `order_status` solo tiene PENDING / IN_PROGRESS / COMPLETED / CANCELLED: las
-- dos activas son las que el patio consulta, y COMPLETED/CANCELLED ya no se
-- necesitan para operar. Un indice parcial cubre solo lo vivo, asi que no crece
-- con el historico.

create index if not exists orders_active_created_idx
  on orders (branch_id, created_at desc)
  where status in ('PENDING', 'IN_PROGRESS');
