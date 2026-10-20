/**
 * Redimensionado y compresion de imagenes en el cliente.
 *
 * Sin esto, la foto que saca el movil (varios MB) subia tal cual a Storage y
 * ademas se descargaba completa para pintar miniaturas de 74 px. En datos
 * moviles eso es la diferencia entre entregar y no entregar.
 *
 * Solo se procesan las imagenes: los videos se dejan intactos (recodificar en el
 * movil es caro y el resultado suele ser peor que el original).
 *
 * Se apoya en `createImageBitmap` + `OffscreenCanvas` cuando existen, y cae a
 * un `<canvas>` normal si no. WebView antiguo de Android es el caso que obliga a
 * tener el segundo camino.
 */

export interface CompressOptions {
  /** Lado mayor maximo en px. */
  maxSize?: number;
  /** Calidad JPEG 0..1. */
  quality?: number;
}

/** Limite del bucket `media` en bytes (migracion 0027 lo deja en 200 MB). */
export const MEDIA_MAX_BYTES = 200 * 1024 * 1024;

const ALLOWED_IMAGE_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif']);
const ALLOWED_VIDEO_EXT = new Set(['mp4', 'm4v', 'mov', '3gp', 'webm', 'mkv', 'avi']);

/** Coincide solo con los tipos que admite el bucket `media` (migracion 0026/0027). */
const ALLOWED_IMAGE_TYPE = /^image\/(jpe?g|png|webp|heic|heif)$/;
const ALLOWED_VIDEO_TYPE = /^video\/(mp4|quicktime|webm|3gpp|3gpp2|3gp|x-matroska|mkv|x-msvideo|avi)$/;

/**
 * Valida un archivo contra lo que acepta el bucket `media` ANTES de subir.
 *
 * Sin esto, el error de Storage (tamano o formato) llegaba a mitad del
 * formulario de recepcion: la orden ya estaba creada y quedaba en PENDING
 * (invisible), el numero de orden se consumia y el operador veia el fallo
 * despues de llenar todo. Aqui el problema se detecta al instante y antes de
 * escribir nada.
 */
export function mediaProblem(file: File): string | null {
  const name = file.name || 'archivo';
  if (file.size > MEDIA_MAX_BYTES) {
    return `"${name}" pesa más de 200 MB. Graba un video más corto o baja la calidad de la cámara.`;
  }
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  const type = file.type.trim().toLowerCase();
  const image = ALLOWED_IMAGE_EXT.has(ext) || ALLOWED_IMAGE_TYPE.test(type);
  const video = ALLOWED_VIDEO_EXT.has(ext) || ALLOWED_VIDEO_TYPE.test(type);
  if (!image && !video) {
    return `Formato no admitido ("${name}"). Usa MP4, MOV, 3GP o WEBM (video) y JPG, PNG o HEIC (foto).`;
  }
  return null;
}

/**
 * Por defecto: 1280 px y calidad 0.75.
 *
 * 1280 px basta para leer una placa y para el visor de la app; bajar de 1600
 * recorta ~35% el peso de cada foto en la subida desde datos moviles.
 */
const DEFAULT_MAX_SIZE = 1280;
const DEFAULT_QUALITY = 0.75;

/**
 * Por debajo de este tamano no se toca nada.
 *
 * Un PNG de firma o una captura pequena ya son baratos: recomprimirlos solo
 * degradaria la imagen sin ahorrar bytes.
 */
const MIN_BYTES = 24 * 1024;

/** Si savings < (1 - this) no vale la pena: peor calidad sin ganancia real. */
const WORTH_IT_RATIO = 0.85;

/** Tipos que `drawImage` no siempre decodifica bien (Safari antiguo). */
const SKIP_TYPES = new Set(['image/gif', 'image/svg+xml', 'image/avif']);

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('no se pudo comprimir la imagen'))),
      type,
      quality,
    );
  });
}

/**
 * Codifica el canvas en WebP y cae a JPEG si el navegador no lo soporta.
 *
 * WebP pesa ~25-30% menos que JPEG a igual calidad y el bucket `media` lo
 * admite. `toBlob` devuelve PNG cuando el tipo pedido no esta soportado, asi
 * que se comprueba el `type` del blob antes de aceptarlo.
 */
async function encodeCanvas(
  canvas: HTMLCanvasElement | OffscreenCanvas,
  quality: number,
): Promise<Blob> {
  if (typeof OffscreenCanvas !== 'undefined' && canvas instanceof OffscreenCanvas) {
    try {
      const blob = await canvas.convertToBlob({ type: 'image/webp', quality });
      if (blob.type === 'image/webp') return blob;
    } catch {
      // Sin soporte de WebP: se sigue con JPEG.
    }
    return canvas.convertToBlob({ type: 'image/jpeg', quality });
  }
  const html = canvas as HTMLCanvasElement;
  try {
    const blob = await canvasToBlob(html, 'image/webp', quality);
    if (blob.type === 'image/webp') return blob;
  } catch {
    // Sin soporte de WebP: se sigue con JPEG.
  }
  return canvasToBlob(html, 'image/jpeg', quality);
}

async function drawAndEncode(
  source: CanvasImageSource,
  width: number,
  height: number,
  quality: number,
): Promise<Blob> {
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(source, 0, 0, width, height);
      return encodeCanvas(canvas, quality);
    }
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no hay contexto 2D');
  ctx.drawImage(source, 0, 0, width, height);
  return encodeCanvas(canvas, quality);
}

/**
 * Devuelve el archivo comprimido, o el original si no conviene tocarlo.
 *
 * Nunca lanza: si algo falla (formato raro, memoria, WebView sin soporte) se
 * devuelve el `File` de entrada, porque subir la foto tal cual es siempre
 * mejor que impedir la entrega.
 */
export async function compressImage(
  file: File,
  options: CompressOptions = {},
): Promise<File> {
  const maxSize = options.maxSize ?? DEFAULT_MAX_SIZE;
  const quality = options.quality ?? DEFAULT_QUALITY;

  try {
    if (!file.type.startsWith('image/')) return file;
    if (SKIP_TYPES.has(file.type)) return file;
    if (file.size <= MIN_BYTES) return file;

    let bitmap: ImageBitmap | HTMLImageElement;
    let width: number;
    let height: number;

    if (typeof createImageBitmap === 'function') {
      bitmap = await createImageBitmap(file);
      width = bitmap.width;
      height = bitmap.height;
    } else {
      const url = URL.createObjectURL(file);
      try {
        const image = new Image();
        image.decoding = 'async';
        image.src = url;
        await image.decode();
        bitmap = image;
        width = image.naturalWidth;
        height = image.naturalHeight;
      } finally {
        URL.revokeObjectURL(url);
      }
    }

    try {
      // Sin reduction no se toca: recomprimir sin ganancia solo pierde calidad.
      if (width <= maxSize && height <= maxSize) return file;

      const scale = maxSize / Math.max(width, height);
      const blob = await drawAndEncode(
        bitmap,
        Math.max(1, Math.round(width * scale)),
        Math.max(1, Math.round(height * scale)),
        quality,
      );

      if (blob.size >= file.size * WORTH_IT_RATIO) return file;

      const stamp = Date.now();
      const ext = blob.type === 'image/webp' ? 'webp' : 'jpg';
      return new File([blob], `${file.name.replace(/\.[^.]+$/, '')}-${stamp}.${ext}`, {
        type: blob.type,
        lastModified: stamp,
      });
    } finally {
      // Cierra el bitmap en todos los caminos (incluido un error de
      // `drawAndEncode`): un ImageBitmap sin cerrar retiene su decodificacion
      // en memoria hasta que el colector lo recoja.
      if ('close' in bitmap) bitmap.close();
    }
  } catch {
    return file;
  }
}

/**
 * Ejecuta `upload` sobre `items` con varias peticiones a la vez.
 *
 * El limite de 3 es a proposito: con datos moviles, subir diez fotos de golpe
 * sin pausas satura la conexion y el navegador acaba cancelando peticiones;
 * tres mantiene el ancho de banda sin longestorias. El resultado conserva el
 * orden de entrada.
 */
export async function uploadParallel<TItem, TResult>(
  items: TItem[],
  limit: number,
  upload: (item: TItem) => Promise<TResult>,
): Promise<TResult[]> {
  const results: TResult[] = new Array(items.length);
  let cursor = 0;
  // Tras el primer fallo ya no se reclutan items nuevos: la promesa global
  // rechaza y seguir subiendo solo generaria duplicados en el reintento.
  let failed = false;

  async function worker(): Promise<void> {
    for (;;) {
      const index = cursor++;
      if (index >= items.length || failed) return;
      try {
        results[index] = await upload(items[index]!);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  }

  const size = Math.max(1, Math.floor(limit));
  const workers = Array.from({ length: Math.min(size, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}
