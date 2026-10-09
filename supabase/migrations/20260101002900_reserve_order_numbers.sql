-- ---------------------------------------------------------------------------
-- Reserva de numeros de orden por bloque (soporte offline).
--
-- `next_order_number()` entrega UN numero por llamada: es atomico pero exige
-- red en el momento del alta. Para operar un corte de minutos, cada dispositivo
-- reserva de antemano un bloque de N numeros del dia y los consume localmente
-- (cork). La reserva usa el mismo contador diario, asi que convive sin
-- colisiones con el camino de un numero a la vez.
-- ---------------------------------------------------------------------------

create or replace function public.reserve_order_numbers(batch int default 20)
returns setof text
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_day date := current_date;
  v_last bigint;
  v_first bigint;
  v_i bigint;
begin
  if batch <= 0 or batch > 1000 then
    raise exception 'batch debe estar entre 1 y 1000';
  end if;

  -- Igual que next_order_number(): el upsert bloquea la fila y avanza de a un
  -- bloque entero en una sola vuelta. Dos reservas concurrentes no coinciden.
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

comment on function public.reserve_order_numbers(int) is
  'Reserva un bloque de numeros de orden del dia para consumo offline (cork). Atomico: los bloques no se enciman entre dispositivos ni con next_order_number().';