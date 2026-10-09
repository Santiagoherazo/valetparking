-- =====================================================================
-- 27. Limite del bucket `media`: 200 MB y tipos admitidos al dia
-- =====================================================================
--
-- El video del vehiculo es obligatorio al recibir y sube tal cual (sin
-- recodificar en el movil). Una vuelta rapida con el celular moderno en
-- 1080p/4K supera facilmente los 60 MB del bucket, y la recepcion completa
-- fallaba a mitad: la orden quedaba en PENDING (invisible), el numero de
-- orden se consumia y el operador veia el error despues de llenar el
-- formulario entero.
--
-- Se sube el limite a 200 MB (una vuelta completa alrededor del carro en
-- 1080p suele quedar muy por debajo) y se deja la lista de mime types como
-- quedo despues de la migracion 0026, ampliada con `image/heif` explicito.
--
-- La app valida tamano y formato en el cliente ANTES de crear la orden
-- (`mediaProblem` en `lib/media.ts`), asi el error nunca llega a mitad de
-- una recepcion; este cambio solo quita el tope de 60 MB del servidor.

update storage.buckets
set file_size_limit = 209715200,
    allowed_mime_types = array[
      'image/png', 'image/jpeg', 'image/webp', 'image/heic', 'image/heif',
      'video/mp4', 'video/quicktime', 'video/webm',
      'video/3gpp', 'video/3gp', 'video/3gpp2', 'video/x-matroska',
      'video/mkv', 'video/x-msvideo', 'video/avi'
    ]
where id = 'media';

-- Las fotos de inspeccion comparten el mismo problema de HEIC/HEIF cuando el
-- cliente no dejo comprimir la imagen; el limite de tamano se mantiene (las
-- fotos se comprimen a JPEG antes de subir).
update storage.buckets
set allowed_mime_types = array[
      'image/png', 'image/jpeg', 'image/webp', 'image/heic', 'image/heif'
    ]
where id = 'inspection-photos';