-- ============================================================================
-- Medios de la orden (objetos de valor, reporte visual y firma) + receptor
--
--   * `order_media`: evidencia ligada a la orden. `kind` distingue objetos de
--     valor (VALUABLE), reporte visual del vehiculo (VEHICLE) y la firma del
--     cliente (SIGNATURE). Solo se admiten foto o video.
--   * Bucket `media` publico de lectura y con subida autenticada.
--   * `orders.received_by`: quien recibe el vehiculo en el punto (el BANCO u
--     otra persona si no puede).
-- ============================================================================

do $$ begin
  create type media_kind as enum ('VALUABLE', 'VEHICLE', 'SIGNATURE');
exception when duplicate_object then null; end $$;

do $$ begin
  create type media_type as enum ('PHOTO', 'VIDEO');
exception when duplicate_object then null; end $$;

create table if not exists public.order_media (
  id            uuid        primary key default extensions.gen_random_uuid(),
  order_id      uuid        not null references public.orders (id) on delete cascade,
  inspection_id uuid        references public.vehicle_inspections (id) on delete set null,
  kind          media_kind  not null,
  media_type    media_type  not null,
  storage_path  text        not null,
  description   text,
  created_by    uuid        references public.users (id) on delete set null,
  created_at    timestamptz not null default now()
);

comment on table public.order_media is
  'Evidencia multimedia de la orden: objetos de valor, reporte visual y firma.';

create index if not exists order_media_order_idx on public.order_media (order_id, created_at);

-- Quien recibe el vehiculo (BANCO u otra persona del punto).
alter table public.orders
  add column if not exists received_by uuid references public.users (id) on delete set null;

comment on column public.orders.received_by is
  'Usuario que recibio el vehiculo en el punto de trabajo.';

-- ---------------------------------------------------------------------------
-- RLS de order_media
-- ---------------------------------------------------------------------------

alter table public.order_media enable row level security;

drop policy if exists order_media_select on public.order_media;
create policy order_media_select on public.order_media for select to authenticated
  using (
    exists (
      select 1 from public.orders o
      where o.id = order_media.order_id
        and public.can_access_branch(o.branch_id)
        and (public.has_permission('inspections.view') or public.has_permission('orders.view'))
    )
  );

drop policy if exists order_media_write on public.order_media;
create policy order_media_write on public.order_media for all to authenticated
  using (
    exists (
      select 1 from public.orders o
      where o.id = order_media.order_id
        and public.can_access_branch(o.branch_id)
        and (public.has_permission('inspections.manage') or public.has_permission('orders.manage'))
    )
  )
  with check (
    exists (
      select 1 from public.orders o
      where o.id = order_media.order_id
        and public.can_access_branch(o.branch_id)
        and (public.has_permission('inspections.manage') or public.has_permission('orders.manage'))
    )
  );

-- ---------------------------------------------------------------------------
-- Bucket `media` + politicas de Storage
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'media',
  'media',
  true,
  62914560,
  array['image/png', 'image/jpeg', 'image/webp', 'video/mp4', 'video/quicktime', 'video/webm']
)
on conflict (id) do update set public = true;

drop policy if exists media_public_read on storage.objects;
create policy media_public_read on storage.objects for select to public
  using (bucket_id = 'media');

drop policy if exists media_authenticated_insert on storage.objects;
create policy media_authenticated_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'media');

drop policy if exists media_authenticated_update on storage.objects;
create policy media_authenticated_update on storage.objects for update to authenticated
  using (bucket_id = 'media');

drop policy if exists media_authenticated_delete on storage.objects;
create policy media_authenticated_delete on storage.objects for delete to authenticated
  using (bucket_id = 'media');
