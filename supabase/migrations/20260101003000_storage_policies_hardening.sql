-- ============================================================================
-- 30. Endurecimiento de Storage: evidencia de solo escritura
--
-- Los buckets `media` e `inspection-photos` son publicos de lectura (las URL
-- construidas con getPublicUrl() se guardan en filas) y permiten subida
-- autenticada, pero las politicas de update/delete eran para CUALQUIER usuario
-- autenticado sin verificar rama o permiso: un valet de otra sede (o una cuenta
-- comprometida) podia sobrescribir o eliminar firmas, fotos y comprobantes.
--
-- La app nunca actualiza ni borra objetos (las rutas llevan token/timestamp y
-- se suben con `upsert: false`): se eliminan las politicas de update/delete.
-- El service role (dashboard/edge) sigue pudiendo gestionar objetos porque
-- Storage lo exime de RLS.
-- ============================================================================

drop policy if exists media_authenticated_update on storage.objects;
drop policy if exists media_authenticated_delete  on storage.objects;

drop policy if exists inspection_photos_authenticated_update on storage.objects;
drop policy if exists inspection_photos_authenticated_delete  on storage.objects;