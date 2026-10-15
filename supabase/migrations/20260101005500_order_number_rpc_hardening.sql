-- =====================================================================
-- 55. Endurece las RPC de numeracion de ordenes y el oraculo de permisos.
--
-- S-1: `next_order_number()` (mig. 15) y `reserve_order_numbers()` (mig. 29)
--   quedaron ejecutables por `anon` (nunca se revoco EXECUTE). La clave `anon`
--   viaja en el bundle del navegador por diseno: cualquiera podia inflationar
--   la numeracion o estimar el volumen diario llamando `reserve_order_numbers`
--   en bucle. Ahora exigen sesion y `orders.create` (igual que la RLS de
--   `orders`) y la reserva por bloque se topea en 100 (el cliente pide 20).
--
-- S-7: `user_has_permission(uid, code)` revela si CUALQUIER usuario tiene un
--   permiso: era un oraculo consultable por `anon`. Se revoca de `anon`/`public`
--   y queda solo para `authenticated`/`service_role` (las edge functions).
--   `has_permission` (sin uid) se mantiene para `anon` a proposito: la politica
--   `app_releases_select` (rol `public`) lo evalua.
-- =====================================================================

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
  if auth.uid() is null or not public.has_permission('orders.create') then
    raise exception 'no autorizado para numerar ordenes' using errcode = '42501';
  end if;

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

create or replace function public.reserve_order_numbers(batch int default 20)
returns setof text
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_day   date := current_date;
  v_last  bigint;
  v_first bigint;
  v_i     bigint;
begin
  if auth.uid() is null or not public.has_permission('orders.create') then
    raise exception 'no autorizado para reservar numeros de orden' using errcode = '42501';
  end if;
  if batch <= 0 or batch > 100 then
    raise exception 'batch debe estar entre 1 y 100';
  end if;

  -- Igual que next_order_number(): el upsert bloquea la fila y avanza de a un
  -- bloque, asi que dos reservas concurrentes no comparten numeros.
  insert into public.order_number_counters as c (day, last_sequence)
  values (v_day, batch)
  on conflict (day) do update
    set last_sequence = c.last_sequence + batch
  returning last_sequence into v_last;

  v_first := v_last - batch + 1;
  for v_i in v_first..v_last loop
    return next 'ORD-' || to_char(v_day, 'YYYYMMDD') || '-' || lpad(v_i::text, 6, '0');
  end loop;
end;
$$;

comment on function public.next_order_number() is
  'Siguiente numero de orden del dia. Exige sesion y orders.create; atomico frente a altas concurrentes.';
comment on function public.reserve_order_numbers(int) is
  'Reserva un bloque de hasta 100 numeros de orden (soporte offline). Exige sesion y orders.create.';

revoke execute on function public.next_order_number() from public, anon;
revoke execute on function public.reserve_order_numbers(int) from public, anon;
grant execute on function public.next_order_number() to authenticated, service_role;
grant execute on function public.reserve_order_numbers(int) to authenticated, service_role;

-- S-7: el oraculo de permisos por usuario deja de ser publico.
revoke execute on function public.user_has_permission(uuid, text) from public, anon;
grant execute on function public.user_has_permission(uuid, text) to authenticated, service_role;
