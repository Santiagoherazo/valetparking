-- =====================================================================
-- 26. Tipos admitidos en el bucket `media`
-- =====================================================================
--
-- El selector de archivos del movil entrega videos como 3gp/mkv y fotos como
-- heic (sobre todo cuando la imagen no se pudo comprimir). Storage los
-- rechazaba con un mensaje en ingles y la evidencia no quedaba subida.
--
-- Se amplia la lista de mime types permitidos del bucket `media`. El limite
-- de 60 MB y la politica de subida no cambian.

update storage.buckets
   set allowed_mime_types = (
     select array_agg(distinct mime)
     from unnest(
       allowed_mime_types || array[
         'video/3gpp', 'video/3gp', 'video/3gpp2', 'video/x-matroska',
         'video/mkv', 'video/x-msvideo', 'video/avi', 'video/3g2',
         'image/heic', 'image/heif'
       ]
     ) as mime
   )
 where id = 'media';
