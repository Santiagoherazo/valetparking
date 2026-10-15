-- ============================================================================
-- 53. Cronograma: turnos + puestos (estaciones) + personal por fecha
-- ============================================================================
--
-- El cronograma es un calendario operativo. Cada entrada asocia una FECHA con:
--   * un turno    (`shift_id`   -> shift_schedules: T1/T2/T3)
--   * un puesto   (`station_id` -> stations: el banco/estacion con su ubicacion)
--   * una persona (`user_id`    -> users) en un rol concreto (`role`).
--
-- Una misma fecha + turno + puesto puede tener varias personas (una fila por
-- persona y rol). La ubicacion del puesto se resuelve desde `stations`
-- (latitude/longitude), asi no se duplica aca.
--
-- Solo ADMIN/DEVELOPER editan: se reutilizan los permisos de estaciones
-- (`stations.view` / `stations.manage`), igual que los horarios base.
-- ============================================================================

create table if not exists public.schedule_entries (
  id          uuid        primary key default extensions.gen_random_uuid(),
  branch_id   uuid        references public.branches (id) on delete set null,
  entry_date  date        not null,
  shift_id    uuid        not null references public.shift_schedules (id) on delete cascade,
  station_id  uuid        not null references public.stations (id) on delete cascade,
  user_id     uuid        not null references public.users (id) on delete cascade,
  role        text        not null,
  notes       text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint schedule_entries_role_check
    check (role in ('ADMIN', 'DEVELOPER', 'VALET', 'BANCO', 'KEY')),
  -- Una persona no puede quedar dos veces en el mismo turno/fecha (evita
  -- choques de horario); en puestos distintos si, pero no repetida.
  constraint schedule_entries_unique_person
    unique (entry_date, shift_id, user_id)
);

comment on table public.schedule_entries is
  'Cronograma: persona asignada a un puesto (estacion) en un turno y fecha.';

create index if not exists schedule_entries_date_idx    on public.schedule_entries (entry_date);
create index if not exists schedule_entries_shift_idx   on public.schedule_entries (shift_id);
create index if not exists schedule_entries_station_idx on public.schedule_entries (station_id);
create index if not exists schedule_entries_user_idx    on public.schedule_entries (user_id);
create index if not exists schedule_entries_branch_idx  on public.schedule_entries (branch_id);

alter table public.schedule_entries enable row level security;

drop policy if exists schedule_entries_select on public.schedule_entries;
create policy schedule_entries_select on public.schedule_entries for select to authenticated
  using (public.has_permission('stations.view') and public.can_access_branch(branch_id));

drop policy if exists schedule_entries_write on public.schedule_entries;
create policy schedule_entries_write on public.schedule_entries for all to authenticated
  using (public.has_permission('stations.manage') and public.can_access_branch(branch_id))
  with check (public.has_permission('stations.manage') and public.can_access_branch(branch_id));

drop trigger if exists schedule_entries_set_updated_at on public.schedule_entries;
create trigger schedule_entries_set_updated_at before update on public.schedule_entries
  for each row execute function public.set_updated_at();
