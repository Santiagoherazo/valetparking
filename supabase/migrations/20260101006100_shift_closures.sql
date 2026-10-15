-- =====================================================================
-- Cierre de caja por turno (automatico)
-- =====================================================================
-- Al terminar un turno (segun `shift_schedules`) se cierra la caja de la sede:
--   * se registra el cierre (turno, dia operativo, cobrado, pendientes),
--   * los vehiculos NO entregados (RECEIVED / PARKED / EXIT_REQUESTED /
--     READY_FOR_DELIVERY) se reasignan al personal del turno entrante tomado del
--     cronograma (`schedule_entries`), repartidos round-robin.
--
-- Lo dispara `pg_cron` cada minuto: `close_shift_dispatch()` detecta el turno
-- cuyo `end_time` cae en el minuto actual y cierra esa caja en cada sede.

create table if not exists public.shift_closures (
  id              uuid        primary key default extensions.gen_random_uuid(),
  branch_id       uuid        not null references public.branches (id) on delete cascade,
  shift_id        uuid        not null references public.shift_schedules (id) on delete cascade,
  entry_date      date        not null,
  closed_at       timestamptz not null default now(),
  window_from     timestamptz not null,
  window_to       timestamptz not null,
  collected       numeric     not null default 0,
  pending         integer     not null default 0,
  reassigned      integer     not null default 0,
  incoming_shift_id uuid      references public.shift_schedules (id) on delete set null,
  created_at      timestamptz not null default now(),
  -- Idempotencia: una caja se cierra una sola vez por sede/turno/dia.
  constraint shift_closures_unique unique (branch_id, shift_id, entry_date)
);

comment on table public.shift_closures is
  'Cierre de caja por turno y sede: cobrado del turno y pendientes reasignados al turno entrante.';

create index if not exists shift_closures_branch_idx on public.shift_closures (branch_id);
create index if not exists shift_closures_date_idx   on public.shift_closures (entry_date);

alter table public.shift_closures enable row level security;

drop policy if exists shift_closures_select on public.shift_closures;
create policy shift_closures_select on public.shift_closures for select to authenticated
  using (public.can_access_branch(branch_id));

-- =====================================================================
-- close_shift: cierra la caja de un turno en una sede (idempotente)
-- =====================================================================
create or replace function public.close_shift(
  p_branch_id uuid,
  p_shift_id  uuid,
  p_close_date date
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_start      time;
  v_end        time;
  v_from       timestamptz;
  v_to         timestamptz;
  v_incoming   uuid;
  v_incoming_date date;
  v_collected  numeric := 0;
  v_pending    integer := 0;
  v_reassigned integer := 0;
  v_closure_id uuid;
  v_pending_filter text := $f$
    o.status = 'IN_PROGRESS'
    and exists (
      select 1
      from public.order_items oi
      join public.parking_operations po on po.order_item_id = oi.id
      where oi.order_id = o.id
        and po.status in ('RECEIVED', 'PARKED', 'EXIT_REQUESTED', 'READY_FOR_DELIVERY')
    )
  $f$;
begin
  select start_time, end_time into v_start, v_end
  from public.shift_schedules
  where id = p_shift_id;
  if not found then
    return null;
  end if;

  -- Ventana real del turno en zona de operacion (soporta cruzar medianoche).
  v_from := (p_close_date + v_start) at time zone 'America/Bogota';
  if v_end <= v_start then
    v_to := ((p_close_date + 1) + v_end) at time zone 'America/Bogota';
  else
    v_to := (p_close_date + v_end) at time zone 'America/Bogota';
  end if;

  -- Turno entrante: el que empieza cuando termina este (o el siguiente en el
  -- reloj si hay un hueco, p.ej. T3 04:00 -> T1 06:00).
  select id into v_incoming
  from public.shift_schedules
  where is_active and start_time = v_end
  order by code
  limit 1;
  if v_incoming is null then
    select id into v_incoming
    from public.shift_schedules
    where is_active
    order by start_time
    limit 1;
  end if;
  -- La fecha del turno entrante es la del momento de empalme (en Bogota).
  v_incoming_date := (v_to at time zone 'America/Bogota')::date;

  -- Cobrado del turno: pagos aprobados/reembolsados caidos en la ventana.
  select coalesce(sum(p.amount - p.refunded_amount), 0) into v_collected
  from public.payments p
  join public.orders o on o.id = p.order_id
  where o.branch_id = p_branch_id
    and p.status in ('APPROVED', 'REFUNDED')
    and p.paid_at >= v_from
    and p.paid_at < v_to;

  -- Pendientes: ordenes de la sede con un vehiculo sin entregar.
  execute format(
    'select count(*) from public.orders o where o.branch_id = $1 and %s',
    v_pending_filter
  ) into v_pending using p_branch_id;

  insert into public.shift_closures
    (branch_id, shift_id, entry_date, window_from, window_to, collected, pending, incoming_shift_id)
  values
    (p_branch_id, p_shift_id, p_close_date, v_from, v_to, v_collected, v_pending, v_incoming)
  on conflict (branch_id, shift_id, entry_date) do nothing
  returning id into v_closure_id;

  -- Ya estaba cerrada: no repetir la reasignacion.
  if v_closure_id is null then
    return null;
  end if;

  if v_incoming is not null then
    execute format($q$
      with staff as (
        select user_id,
               (row_number() over (order by user_id) - 1) as rn,
               count(*) over () as total
        from public.schedule_entries
        where branch_id = $1
          and shift_id = $2
          and entry_date = $3
          and role in ('VALET', 'BANCO', 'KEY')
      ),
      pend as (
        select o.id,
               (row_number() over (order by o.order_number) - 1) as rn
        from public.orders o
        where o.branch_id = $1 and %s
      )
      update public.orders o
         set delivery_assigned_to = s.user_id,
             delivery_assigned_at = now()
        from pend pd
        join staff s on s.rn = pd.rn %% s.total
       where o.id = pd.id
    $q$, v_pending_filter)
    using p_branch_id, v_incoming, v_incoming_date;
    get diagnostics v_reassigned = row_count;
  end if;

  update public.shift_closures
     set reassigned = v_reassigned
   where id = v_closure_id;

  return v_closure_id;
end;
$$;

comment on function public.close_shift(uuid, uuid, date) is
  'Cierra la caja de un turno en una sede: guarda el cobrado, cuenta los pendientes y los reasigna round-robin al personal del turno entrante. Idempotente por (sede, turno, dia).';

-- =====================================================================
-- close_shift_dispatch: detecta el turno que termina y cierra las cajas
-- =====================================================================
create or replace function public.close_shift_dispatch()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_clock time := (now() at time zone 'America/Bogota')::time;
  v_date  date := (now() at time zone 'America/Bogota')::date;
  r record;
  b record;
begin
  for r in
    select id, start_time, end_time
    from public.shift_schedules
    where is_active
      and to_char(end_time, 'HH24:MI') = to_char(v_clock, 'HH24:MI')
  loop
    for b in select id from public.branches loop
      perform public.close_shift(
        b.id,
        r.id,
        case when r.end_time <= r.start_time then v_date - 1 else v_date end
      );
    end loop;
  end loop;
end;
$$;

comment on function public.close_shift_dispatch() is
  'Cierra las cajas del turno que termina en el minuto actual, en cada sede. La invoca pg_cron cada minuto.';

revoke all on function public.close_shift(uuid, uuid, date) from public, anon, authenticated;
revoke all on function public.close_shift_dispatch() from public, anon, authenticated;
grant execute on function public.close_shift(uuid, uuid, date) to service_role;
grant execute on function public.close_shift_dispatch() to service_role;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'shift-close-dispatch') then
    perform cron.unschedule('shift-close-dispatch');
  end if;
end;
$$;

select cron.schedule('shift-close-dispatch', '* * * * *', 'select public.close_shift_dispatch();');
