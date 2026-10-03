-- ============================================================================
-- Turnos operativos (T1 / T2 / T3).
--
-- Configurables por el ADMIN desde la consola. Definen quienes atienden las
-- solicitudes de retiro segun la hora: al cerrar un turno, el key (o los valet
-- del turno de madrugada) se encargan de las solicitudes pendientes.
-- ============================================================================

create table if not exists public.shift_schedules (
  id          uuid        primary key default extensions.gen_random_uuid(),
  code        text        not null unique,
  name        text        not null,
  start_time  time        not null,
  end_time    time        not null,
  is_active   boolean     not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

comment on table public.shift_schedules is
  'Turnos operativos configurables (T1 dia, T2 tarde/noche, T3 madrugada).';

insert into public.shift_schedules (code, name, start_time, end_time) values
  ('T1', 'Turno 1 · dia',          '06:00', '18:30'),
  ('T2', 'Turno 2 · tarde/noche',  '18:30', '00:00'),
  ('T3', 'Turno 3 · madrugada',    '00:00', '04:00')
on conflict (code) do nothing;

alter table public.shift_schedules enable row level security;

drop policy if exists shift_schedules_select on public.shift_schedules;
create policy shift_schedules_select on public.shift_schedules for select to authenticated
  using (true);

drop policy if exists shift_schedules_write on public.shift_schedules;
create policy shift_schedules_write on public.shift_schedules for all to authenticated
  using (public.has_permission('stations.manage'))
  with check (public.has_permission('stations.manage'));

drop trigger if exists shift_schedules_set_updated_at on public.shift_schedules;
create trigger shift_schedules_set_updated_at before update on public.shift_schedules
  for each row execute function public.set_updated_at();
