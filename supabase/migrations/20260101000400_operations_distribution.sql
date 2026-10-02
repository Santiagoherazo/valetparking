-- ============================================================================
-- Operacion por punto de trabajo + distribucion de la app
--
--   * work_points gana una ventana de recepcion (receive_start/end): despues
--     de receive_end solo se entregan vehiculos (no se reciben).
--   * app_releases centraliza las versiones publicadas (web/android/ios) para
--     que la web y la app detecten la ultima version.
--   * Bucket publico `apk` para distribuir el APK (mismo patron que Outloop).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Ventana de recepcion por punto de trabajo
-- ---------------------------------------------------------------------------

alter table public.work_points
  add column if not exists receive_start time not null default '06:00',
  add column if not exists receive_end   time not null default '22:00';

comment on column public.work_points.receive_start is
  'Hora de inicio de la ventana de recepcion de vehiculos en el punto.';
comment on column public.work_points.receive_end is
  'Hora de fin de recepcion; despues solo se entregan vehiculos.';

create or replace function public.work_point_accepts_intake(
  p_work_point_id uuid,
  p_at timestamptz default now()
)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    (
      select case
        when wp.receive_start <= wp.receive_end then
          (p_at at time zone 'America/Bogota')::time between wp.receive_start and wp.receive_end
        else
          (p_at at time zone 'America/Bogota')::time >= wp.receive_start
          or (p_at at time zone 'America/Bogota')::time <= wp.receive_end
      end
      from public.work_points wp
      where wp.id = p_work_point_id and wp.is_active
    ),
    false
  );
$$;

comment on function public.work_point_accepts_intake(uuid, timestamptz) is
  'Indica si el punto de trabajo recibe vehiculos ahora. Despues de receive_end solo entrega.';

-- ---------------------------------------------------------------------------
-- 2. Releases de la app
-- ---------------------------------------------------------------------------

create table if not exists public.app_releases (
  id                    uuid primary key default extensions.gen_random_uuid(),
  platform              text not null check (platform in ('web', 'android', 'ios')),
  version               text not null,
  build_number          integer not null default 1,
  min_supported_version text,
  mandatory             boolean not null default false,
  download_url          text,
  size_bytes            bigint not null default 0,
  release_notes         text,
  offpeak_start_hour    smallint not null default 2 check (offpeak_start_hour between 0 and 23),
  offpeak_end_hour      smallint not null default 5 check (offpeak_end_hour between 0 and 23),
  active                boolean not null default true,
  published_at          timestamptz not null default now(),
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint app_releases_platform_version_unique unique (platform, version)
);

create index if not exists app_releases_platform_active_idx
  on public.app_releases (platform, active, published_at desc);

alter table public.app_releases enable row level security;

drop policy if exists app_releases_select on public.app_releases;
create policy app_releases_select on public.app_releases
  for select using (active = true or public.has_permission('users.manage'));

drop policy if exists app_releases_write on public.app_releases;
create policy app_releases_write on public.app_releases
  for all to authenticated
  using (public.has_permission('users.manage'))
  with check (public.has_permission('users.manage'));

do $$
begin
  alter publication supabase_realtime add table public.app_releases;
exception
  when undefined_object then null;
  when duplicate_object then null;
end;
$$;

insert into public.app_releases (platform, version, build_number, download_url, release_notes, active)
values ('web', '0.0.0', 1, null, 'Version inicial', true)
on conflict (platform, version) do nothing;

-- ---------------------------------------------------------------------------
-- 3. Bucket publico para el APK
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit)
values ('apk', 'apk', true, 209715200)
on conflict (id) do update set public = true;

drop policy if exists apk_public_read on storage.objects;
create policy apk_public_read on storage.objects
  for select using (bucket_id = 'apk');
