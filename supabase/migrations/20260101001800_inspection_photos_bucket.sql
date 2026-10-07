-- =====================================================================
-- 18. Bucket `inspection-photos` + politicas de Storage
--
-- El codigo sube las fotos de inspeccion a `inspection-photos` (operations.ts),
-- pero el bucket nunca se creo: solo existian `apk` y `media`. Se replica el
-- patron de `media`: lectura publica (la URL se guarda en
-- vehicle_inspection_photos.photo_url) y subida/borrado autenticados.
-- =====================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'inspection-photos',
  'inspection-photos',
  true,
  62914560,
  array['image/png', 'image/jpeg', 'image/webp']
)
on conflict (id) do update set public = true;

drop policy if exists inspection_photos_public_read on storage.objects;
create policy inspection_photos_public_read on storage.objects for select to public
  using (bucket_id = 'inspection-photos');

drop policy if exists inspection_photos_authenticated_insert on storage.objects;
create policy inspection_photos_authenticated_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'inspection-photos');

drop policy if exists inspection_photos_authenticated_update on storage.objects;
create policy inspection_photos_authenticated_update on storage.objects for update to authenticated
  using (bucket_id = 'inspection-photos');

drop policy if exists inspection_photos_authenticated_delete on storage.objects;
create policy inspection_photos_authenticated_delete on storage.objects for delete to authenticated
  using (bucket_id = 'inspection-photos');