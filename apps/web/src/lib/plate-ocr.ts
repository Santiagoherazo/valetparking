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
 * Flujo: foto o video de la placa -> 2-4 muestras -> grayscale + reescala +
 * margen -> OCR -> normalizacion a formato colombiano (LLL-NNN o LLL-NNL).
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

/** Reescala a un maximo razonable, grayscale y margen blanco (ayuda al OCR). */
function prepareCanvas(source: HTMLImageElement | HTMLVideoElement): HTMLCanvasElement {
  const srcW = source instanceof HTMLVideoElement ? source.videoWidth : source.naturalWidth;
  const srcH = source instanceof HTMLVideoElement ? source.videoHeight : source.naturalHeight;
  if (!srcW || !srcH) throw new Error('No se pudo leer la imagen.');

  const maxSide = 1000;
  const scale = Math.min(1, maxSide / Math.max(srcW, srcH));
  const w = Math.max(640, Math.round(srcW * scale));
  const h = Math.max(480, Math.round(srcH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas no disponible.');
  ctx.drawImage(source, 0, 0, w, h);

  // Grayscale por luminancia.
  const img = ctx.getImageData(0, 0, w, h);
  const px = img.data;
  for (let i = 0; i < px.length; i += 4) {
    const lum = 0.299 * (px[i] ?? 0) + 0.587 * (px[i + 1] ?? 0) + 0.114 * (px[i + 2] ?? 0);
    px[i] = lum;
    px[i + 1] = lum;
    px[i + 2] = lum;
  }
  ctx.putImageData(img, 0, 0);

  // Acentuar levemente el contraste (las placas leen mejor asi).
  const stats = (() => {
    const data = ctx.getImageData(0, 0, w, h).data;
    let min = 255;
    let max = 0;
    for (let i = 0; i < data.length; i += 4) {
      if ((data[i] ?? 255) < min) min = data[i] ?? 255;
      if ((data[i] ?? 0) > max) max = data[i] ?? 0;
    }
    return { min, max };
  })();
  const span = Math.max(1, stats.max - stats.min);
  ctx.drawImage(canvas, 0, 0);
  const adj = ctx.getImageData(0, 0, w, h);
  for (let i = 0; i < adj.data.length; i += 4) {
    const v = (((adj.data[i] ?? 0) - stats.min) / span) * 255;
    adj.data[i] = v;
    adj.data[i + 1] = v;
    adj.data[i + 2] = v;
  }
  ctx.putImageData(adj, 0, 0);

  // Margen blanco: Tesseract separa mejor el texto del borde del encuadre.
  const pad = Math.round(w * 0.04);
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
  return recognizeCanvas(prepareCanvas(img));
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