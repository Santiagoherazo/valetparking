/**
 * OCR de placa vehicular, 100 % en el dispositivo.
 *
 * Usa Tesseract.js/WASM con el worker, el core y el lenguaje servidos desde el
 * propio origen (`/tessdata`, sincronizados con `scripts/tessdata-sync.mjs`):
 * la CSP del despliegue es estricta (`script-src 'self'`, `worker-src 'self'
 * blob:`) y Tesseract no podria cargarlos desde su CDN. Al quedar dentro de la
 * PWA tambien funciona en el APK de Capacitor y sin conexion tras la primera
 * lectura (el worker cachea el modelo en IndexedDB).
 *
 * Flujo: foto o video de la placa -> reescala -> escala de grises + binarizado
 * local (Sauvola) + margen -> OCR -> normalizacion a formato colombiano
 * (LLL-NNN o LLL-NNL).
 */

import { createWorker, OEM, PSM } from 'tesseract.js';
import type { LoggerMessage, Worker } from 'tesseract.js';

const TESSDATA = `${import.meta.env.BASE_URL}tessdata`;

export interface PlateMatch {
  plate: string;
  confidence: number;
}

// Un solo worker por app, caliente: carga el modelo una vez y se recicla.
let workerPromise: Promise<Worker> | null = null;

function getWorker(): Promise<Worker> {
  if (!workerPromise) {
    workerPromise = createWorker('eng', OEM.LSTM_ONLY, {
      workerPath: `${TESSDATA}/worker.min.js`,
      corePath: TESSDATA,
      langPath: TESSDATA,
      logger: (message: LoggerMessage) => {
        // El progreso por paso se ignora: la UI muestra un indicador
        // indeterminado mientras la promesa esta en vuelo.
        void message;
      },
    }).then(async (worker) => {
      // Modo esparcido: la placa puede aparecer en cualquier zona del encuadre
      // y rodeada de otros textos (todo terreno, lonas, publicidad).
      //
      // `user_defined_dpi` fija la resolucion: sin esto Tesseract estima un DPI
      // disparatado sobre los canvas (imprime "Estimating resolution as NNNN"),
      // reescala la imagen enana y devuelve texto vacio. Con 300 lee igual de
      // bien una placa que ocupa todo el encuadre que una dentro de la escena.
      await worker.setParameters({
        tessedit_pageseg_mode: PSM.SPARSE_TEXT,
        user_defined_dpi: '300',
        // Solo caracteres de placa: evita simbolos/puntuacion espuria.
        tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
      });
      return worker;
    });
    workerPromise.catch(() => {
      workerPromise = null; // permite reintentar la proxima lectura
    });
  }
  return workerPromise;
}

/** Correcciones tipicas de OCR solo sobre posiciones de digito de una placa. */
const DIGIT_FIX: Record<string, string> = { I: '1', O: '0', S: '5', Z: '2', B: '8' };

/**
 * Convierte el texto reconocido en una placa colombiana canonica (LLL-NNN o
 * LLL-NNL). Devuelve null si no hay un candidato creible.
 */
export function normalizePlate(text: string): string | null {
  const up = text.toUpperCase();
  // Captura "LLL" + "NNN/NNL": los separadores pueden leerse como nada, guion,
  // punto o espacio (ABC123, ABC-123, ABC.123, ABC 123...).
  const pattern = /(?:^|[^A-Z0-9])([A-Z]{3})[\s]*[-.\s'`·]?[\s]*(\d{2}[A-Z0-9])(?![A-Z0-9])/g;
  const candidates = new Map<string, number>();
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(up))) {
    const letters = match[1];
    const tailRaw = match[2];
    if (!letters || !tailRaw) continue;
    const a = DIGIT_FIX[tailRaw.charAt(0)] ?? tailRaw.charAt(0);
    const b = DIGIT_FIX[tailRaw.charAt(1)] ?? tailRaw.charAt(1);
    const c = tailRaw.charAt(2);
    const tail = `${a}${b}${c}`;
    if (/^\d{3}$/.test(tail)) {
      const plate = `${letters}-${tail}`;
      candidates.set(plate, (candidates.get(plate) ?? 0) + 1);
    } else if (/^\d{2}[A-Z]$/.test(tail)) {
      const plate = `${letters}-${tail}`;
      candidates.set(plate, (candidates.get(plate) ?? 0) + 1);
    }
  }
  if (candidates.size === 0) return null;
  return [...candidates.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/** Reescala, recorta al centro (opcional), binariza y agrega margen blanco. */
function prepareCanvas(
  source: HTMLImageElement | HTMLVideoElement,
  opts: { cropToCenter?: boolean } = {},
): HTMLCanvasElement {
  const srcW = source instanceof HTMLVideoElement ? source.videoWidth : source.naturalWidth;
  const srcH = source instanceof HTMLVideoElement ? source.videoHeight : source.naturalHeight;
  if (!srcW || !srcH) throw new Error('No se pudo leer la imagen.');

  let sx = 0;
  let sy = 0;
  let sw = srcW;
  let sh = srcH;
  // Recorte opcional al centro (segunda pasada de las fotos, solo cuando el
  // encuadre completo no dio placa). Recorta al cuadro donde el usuario suele
  // encuadrar la placa y descarta texto de fondo (lonas, avisos, "PARQUEADERO
  // 24H") que Tesseract preferia leer en lugar de la placa. La primera pasada
  // sin recorte cubre las fotos donde la placa llega casi a los bordes.
  if (opts.cropToCenter) {
    sx = Math.round(srcW * 0.08);
    sw = Math.round(srcW * 0.84);
    sy = Math.round(srcH * 0.16);
    sh = Math.round(srcH * 0.68);
  }

  // Reescala para que el lado mayor quede cerca de 1000 px: agranda placas
  // pequenas (mejora la altura de x) y reduce placas grandes.
  const maxSide = 1000;
  const scale = Math.min(3, Math.max(0.2, maxSide / Math.max(sw, sh)));
  const w = Math.max(320, Math.round(sw * scale));
  const h = Math.max(240, Math.round(sh * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas no disponible.');
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, w, h);

  // Grayscale + integrales (para el umbral local de Sauvola).
  const img = ctx.getImageData(0, 0, w, h);
  const px = img.data;
  const cols = w + 1;
  const integral = new Float64Array(cols * (h + 1));
  const integralSq = new Float64Array(cols * (h + 1));
  const gray = new Float64Array(w * h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 4;
      const lum = Math.round(0.299 * (px[i] ?? 0) + 0.587 * (px[i + 1] ?? 0) + 0.114 * (px[i + 2] ?? 0));
      gray[y * w + x] = lum;
      const a = (y + 1) * cols + (x + 1);
      const up = y * cols + (x + 1);
      const left = (y + 1) * cols + x;
      const diag = y * cols + x;
      integral[a] = lum + integral[up]! + integral[left]! - integral[diag]!;
      integralSq[a] = lum * lum + integralSq[up]! + integralSq[left]! - integralSq[diag]!;
    }
  }

  // Binarizacion local (Sauvola): separa texto de fondo aunque la iluminacion
  // varie y la placa no ocupe todo el encuadre. Un umbral global (Otsu) metia
  // el fondo de la escena en negro y Tesseract no encontraba nada.
  const radius = Math.max(8, Math.round(Math.min(w, h) / 22));
  const k = 0.2;
  const R = 128;
  const windowSum = (ii: Float64Array, x0: number, y0: number, x1: number, y1: number): number =>
    ii[(y1 + 1) * cols + (x1 + 1)]! - ii[y0 * cols + (x1 + 1)]! - ii[(y1 + 1) * cols + x0]! + ii[y0 * cols + x0]!;
  for (let y = 0; y < h; y += 1) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(h - 1, y + radius);
    for (let x = 0; x < w; x += 1) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(w - 1, x + radius);
      const area = (x1 - x0 + 1) * (y1 - y0 + 1);
      const mean = windowSum(integral, x0, y0, x1, y1) / area;
      const variance = windowSum(integralSq, x0, y0, x1, y1) / area - mean * mean;
      const std = Math.sqrt(Math.max(0, variance));
      const local = mean * (1 + k * (std / R - 1));
      const bin = (gray[y * w + x] ?? 255) > local ? 255 : 0;
      const i = (y * w + x) * 4;
      px[i] = bin;
      px[i + 1] = bin;
      px[i + 2] = bin;
    }
  }
  ctx.putImageData(img, 0, 0);

  // Margen blanco: Tesseract separa mejor el texto del borde del encuadre.
  const pad = Math.round(Math.max(w, h) * 0.05);
  const out = document.createElement('canvas');
  out.width = w + pad * 2;
  out.height = h + pad * 2;
  const octx = out.getContext('2d');
  if (!octx) throw new Error('Canvas no disponible.');
  octx.fillStyle = '#fff';
  octx.fillRect(0, 0, out.width, out.height);
  octx.drawImage(canvas, pad, pad);
  return out;
}

async function loadImageEl(file: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('No se pudo decodificar la imagen.'));
      img.src = url;
    });
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function seekTo(video: HTMLVideoElement, time: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
      resolve(); // avanza igual: un frame parcial es mejor que ninguno
    }, 6000);
    const onSeeked = () => {
      window.clearTimeout(timer);
      video.removeEventListener('seeked', onSeeked);
      resolve();
    };
    const onError = () => {
      window.clearTimeout(timer);
      reject(new Error('No se pudo leer el video.'));
    };
    video.addEventListener('seeked', onSeeked, { once: true });
    video.addEventListener('error', onError, { once: true });
    video.currentTime = time;
  });
}

async function recognizeCanvas(canvas: HTMLCanvasElement): Promise<PlateMatch | null> {
  const worker = await getWorker();
  const { data } = await worker.recognize(canvas, undefined, { text: true });
  const text = (data.text as string) ?? '';
  const confidence = data.confidence as number;
  if (text.trim().length === 0) return null;
  const plate = normalizePlate(text);
  if (!plate) return null;
  return { plate, confidence };
}

/** Lee una placa desde una foto (File del input). */
export async function readPlateFromPhoto(file: Blob): Promise<PlateMatch | null> {
  const img = await loadImageEl(file);
  // Primero el encuadre completo; si no hay placa creible se reintenta con el
  // recorte central (donde el usuario suele encuadrar la placa), que ademas
  // elimina textos de fondo que Tesseract preferia leer en lugar de la placa.
  const full = await recognizeCanvas(prepareCanvas(img));
  if (full) return full;
  return recognizeCanvas(prepareCanvas(img, { cropToCenter: true }));
}

/**
 * Lee la placa del fotograma actual de un `<video>` en vivo (cámara).
 *
 * Devuelve null mientras el video aún no tiene un fotograma listo, para que el
 * bucle de escaneo pueda reintentar sin tratarlo como error. El worker de
 * Tesseract es un singleton: quien la llame debe evitar solapar llamadas
 * (una lectura en vuelo a la vez).
 */
export async function readPlateFromLiveFrame(video: HTMLVideoElement): Promise<PlateMatch | null> {
  if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) return null;
  // Sin recorte: en vivo el usuario encuadra la placa dentro de la guia y esta
  // puede ocupar casi todo el fotograma; recortar cortaba el ultimo caracter.
  return recognizeCanvas(prepareCanvas(video));
}

/** Lee una placa muestreando 3 momentos del video de evidencia. */
export async function readPlateFromVideo(
  file: Blob,
  onProgress?: (label: string) => void,
): Promise<PlateMatch | null> {
  const url = URL.createObjectURL(file);
  try {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => resolve();
      video.onerror = () => reject(new Error('No se pudo leer el video.'));
      video.onabort = () => reject(new Error('No se pudo leer el video.'));
      video.src = url;
      video.load();
    });
    if (video.videoWidth === 0 || video.videoHeight === 0) {
      await seekTo(video, 0);
    }
    // Algunos videos moviles reportan duracion infinita: se muestrea igual
    // sobre una ventana de 30 s (el seek clampa al final del archivo).
    const cap = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 30;

    const results: PlateMatch[] = [];
    for (const f of [0.25, 0.5, 0.75]) {
      onProgress?.('Leyendo placa…');
      await seekTo(video, cap * f);
      if (video.videoWidth === 0 || video.videoHeight === 0) continue;
      const hit = await recognizeCanvas(prepareCanvas(video));
      if (hit) {
        results.push(hit);
        // La misma placa reconocida en dos muestras distintas es muy
        // probablemente la correcta: no vale la pena seguir muestreando.
        const counts = new Map<string, number>();
        for (const r of results) counts.set(r.plate, (counts.get(r.plate) ?? 0) + 1);
        const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
        if (top && top[1] >= 2) {
          return results.find((r) => r.plate === top[0]) ?? null;
        }
      }
    }
    results.sort((a, b) => b.confidence - a.confidence);
    return results[0] ?? null;
  } finally {
    URL.revokeObjectURL(url);
  }
}