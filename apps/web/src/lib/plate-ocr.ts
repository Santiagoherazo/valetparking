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
  /** Confianza de Tesseract para toda la imagen (poco discriminante: ver `corrections`). */
  confidence: number;
  /** Caracteres corregidos por posicion; 0 = lectura limpia. Sirve para ponderar votos. */
  corrections: number;
}

/** Zona del encuadre donde el usuario coloca la placa (la guia del escaner). */
export interface LiveGuide {
  /** Relacion ancho/alto del area visible del video (object-fit: cover). */
  aspect: number;
  /** Margenes de la guia como fraccion del area visible. */
  insetX: number;
  insetY: number;
}

// Un solo worker por app, caliente: carga el modelo una vez y se recicla.
let workerPromise: Promise<Worker> | null = null;

/**
 * Tras unos minutos sin leer placas el worker se libera: Tesseract/WASM ocupa
 * cientos de MB y en un telefono de gama baja eso penaliza al resto de la app.
 * La siguiente lectura lo recarga desde la cache local (segundos, sin red).
 */
const IDLE_TERMINATE_MS = 3 * 60 * 1000;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleIdleTerminate(): void {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    const pending = workerPromise;
    workerPromise = null;
    pending?.then((worker) => worker.terminate()).catch(() => undefined);
  }, IDLE_TERMINATE_MS);
}

/** Progreso de carga del motor (0..1); la primera vez descarga ~15 MB. */
type ProgressListener = (progress: number, label: string) => void;
const progressListeners = new Set<ProgressListener>();
export function onOcrLoadProgress(listener: ProgressListener): () => void {
  progressListeners.add(listener);
  return () => progressListeners.delete(listener);
}

function getWorker(): Promise<Worker> {
  if (!workerPromise) {
    workerPromise = createWorker('eng', OEM.LSTM_ONLY, {
      workerPath: `${TESSDATA}/worker.min.js`,
      corePath: TESSDATA,
      langPath: TESSDATA,
      logger: (message: LoggerMessage) => {
        // Solo interesa la carga del motor y del modelo (lo que tarda en el
        // primer uso); el progreso del reconocimiento en si se ignora.
        if (!/^loading|initializ/i.test(message.status)) return;
        for (const listener of progressListeners) listener(message.progress ?? 0, message.status);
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

/**
 * Carga el motor y el modelo por adelantado (p.ej. al abrir la pantalla de
 * recepcion), de modo que la primera lectura no espere la descarga.
 */
export async function warmUpPlateOcr(): Promise<void> {
  await getWorker();
  scheduleIdleTerminate();
}

/**
 * Confusiones tipicas del OCR, aplicadas POR POSICION (una placa colombiana es
 * LLL + NN + [N|L]): en las 3 primeras posiciones solo caben letras y en las
 * 2 siguientes solo digitos, asi que un 0 donde va una letra es una O y una O
 * donde va un digito es un 0.
 */
const TO_LETTER: Record<string, string> = { '0': 'O', '1': 'I', '2': 'Z', '4': 'A', '5': 'S', '6': 'G', '8': 'B' };
const TO_DIGIT: Record<string, string> = { O: '0', Q: '0', I: '1', L: '1', Z: '2', A: '4', S: '5', G: '6', B: '8' };
/** Ultima posicion: las letras que el OCR suele leer en lugar de un digito. */
const LAST_AS_DIGIT: Record<string, string> = { O: '0', Q: '0', I: '1', L: '1', Z: '2', S: '5', G: '6', B: '8' };

export interface ParsedPlate {
  /** Placa canonica `LLL-NNN` o `LLL-NNL`. */
  plate: string;
  /** Caracteres que hubo que corregir por posicion (0 = lectura limpia). */
  corrections: number;
}

/**
 * Interpreta un grupo de exactamente 6 caracteres como placa. Admite como mucho
 * UNA correccion en la parte de letras y UNA en la de digitos: con mas, "BOGOTA"
 * o "SOAT26" se convertirian en placas falsas.
 */
function parseWindow(raw: string): ParsedPlate | null {
  if (raw.length !== 6) return null;
  let letters = '';
  let letterFixes = 0;
  for (const ch of raw.slice(0, 3)) {
    if (/[A-Z]/.test(ch)) letters += ch;
    else if (TO_LETTER[ch]) {
      letters += TO_LETTER[ch];
      letterFixes += 1;
    } else return null;
  }
  let digits = '';
  let digitFixes = 0;
  for (const ch of raw.slice(3, 5)) {
    if (/\d/.test(ch)) digits += ch;
    else if (TO_DIGIT[ch]) {
      digits += TO_DIGIT[ch];
      digitFixes += 1;
    } else return null;
  }
  if (letterFixes > 1 || digitFixes > 1) return null;
  const lastRaw = raw.charAt(5);
  let last = lastRaw;
  let lastFixes = 0;
  // Letra al final = moto (LLL-NNL). Si es una letra que el OCR confunde con un
  // digito (O, I, S...) se prefiere el digito: el auto es lo mas comun.
  if (/[A-Z]/.test(lastRaw) && LAST_AS_DIGIT[lastRaw]) {
    last = LAST_AS_DIGIT[lastRaw];
    lastFixes = 1;
  } else if (!/[A-Z0-9]/.test(lastRaw)) return null;
  return { plate: `${letters}-${digits}${last}`, corrections: letterFixes + digitFixes + lastFixes };
}

/**
 * Busca la mejor placa colombiana en el texto reconocido.
 *
 * Los candidatos son "palabras" de exactamente 6 caracteres, o 2-3 palabras
 * contiguas que sumen 6 (ABC 123, ABC-12-3): asi no se inventan placas con
 * trozos de otras palabras (PARQUEADERO, SOAT2026, BOGOTADC). Gana la lectura
 * con menos correcciones; a igualdad, la que mas veces aparece.
 */
export function parsePlate(text: string): ParsedPlate | null {
  const tokens = text.toUpperCase().match(/[A-Z0-9]+/g) ?? [];
  const found = new Map<string, { corrections: number; count: number }>();
  const consider = (raw: string, joined: boolean): void => {
    const parsed = parseWindow(raw);
    if (!parsed) return;
    // Unir palabras es menos fiable que una palabra entera: pesa un poco mas.
    const cost = parsed.corrections + (joined ? 0.5 : 0);
    const prev = found.get(parsed.plate);
    if (!prev) found.set(parsed.plate, { corrections: cost, count: 1 });
    else {
      prev.corrections = Math.min(prev.corrections, cost);
      prev.count += 1;
    }
  };
  for (let i = 0; i < tokens.length; i += 1) {
    const t0 = tokens[i] ?? '';
    consider(t0, false);
    const t1 = tokens[i + 1];
    if (t1 && t0.length + t1.length === 6) consider(t0 + t1, true);
    const t2 = tokens[i + 2];
    if (t1 && t2 && t0.length + t1.length + t2.length === 6) consider(t0 + t1 + t2, true);
  }
  const best = [...found.entries()].sort(
    (a, b) => a[1].corrections - b[1].corrections || b[1].count - a[1].count,
  )[0];
  if (!best) return null;
  return { plate: best[0], corrections: Math.floor(best[1].corrections) };
}

/**
 * Convierte el texto reconocido en una placa colombiana canonica (LLL-NNN o
 * LLL-NNL). Devuelve null si no hay un candidato creible.
 */
export function normalizePlate(text: string): string | null {
  return parsePlate(text)?.plate ?? null;
}

/** Reescala, recorta al centro (opcional), binariza y agrega margen blanco. */
interface PrepareOptions {
  cropToCenter?: boolean;
  /** Recorte en coordenadas de la fuente (tiene prioridad sobre cropToCenter). */
  region?: { x: number; y: number; w: number; h: number };
  /** `false` = solo escala de grises con contraste estirado (sin Sauvola). */
  binarize?: boolean;
  /** Lado mayor tras reescalar (menos = mas rapido; el vivo usa menos). */
  maxSide?: number;
}

/** Buffers reutilizados entre fotogramas: evita ~20 MB de basura por lectura. */
let scratchIntegral: Float64Array = new Float64Array(0);
let scratchIntegralSq: Float64Array = new Float64Array(0);
let scratchGray: Float64Array = new Float64Array(0);
function scratch(buf: Float64Array, size: number): Float64Array {
  return buf.length >= size ? buf : new Float64Array(size);
}

function prepareCanvas(
  source: HTMLImageElement | HTMLVideoElement,
  opts: PrepareOptions = {},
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
  if (opts.region) {
    sx = Math.max(0, Math.round(opts.region.x));
    sy = Math.max(0, Math.round(opts.region.y));
    sw = Math.min(srcW - sx, Math.round(opts.region.w));
    sh = Math.min(srcH - sy, Math.round(opts.region.h));
  } else if (opts.cropToCenter) {
    sx = Math.round(srcW * 0.08);
    sw = Math.round(srcW * 0.84);
    sy = Math.round(srcH * 0.16);
    sh = Math.round(srcH * 0.68);
  }

  // Reescala para que el lado mayor quede cerca de 1000 px: agranda placas
  // pequenas (mejora la altura de x) y reduce placas grandes.
  const maxSide = opts.maxSide ?? 1000;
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
  scratchIntegral = scratch(scratchIntegral, cols * (h + 1));
  scratchIntegralSq = scratch(scratchIntegralSq, cols * (h + 1));
  scratchGray = scratch(scratchGray, w * h);
  const integral = scratchIntegral;
  const integralSq = scratchIntegralSq;
  const gray = scratchGray;
  // Los buffers reutilizados traen datos del fotograma anterior: la primera
  // fila/columna de las integrales debe volver a cero.
  integral.fill(0, 0, cols * (h + 1));
  integralSq.fill(0, 0, cols * (h + 1));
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

  if (opts.binarize === false) {
    // Variante sin binarizar: grises con contraste estirado. Acierta en casos
    // distintos a Sauvola (en pruebas, juntas leen ~1,6x mas placas que cada una).
    let lo = 255;
    let hi = 0;
    for (let i = 0; i < w * h; i += 1) {
      const v = gray[i] ?? 0;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    const span = Math.max(1, hi - lo);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const v = Math.round((((gray[y * w + x] ?? 0) - lo) / span) * 255);
        const i = (y * w + x) * 4;
        px[i] = v;
        px[i + 1] = v;
        px[i + 2] = v;
      }
    }
  } else {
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
  const parsed = parsePlate(text);
  if (!parsed) return null;
  scheduleIdleTerminate();
  return { plate: parsed.plate, confidence, corrections: parsed.corrections };
}

/** Lee una placa desde una foto (File del input). */
export async function readPlateFromPhoto(file: Blob): Promise<PlateMatch | null> {
  const img = await loadImageEl(file);
  // Hasta cuatro pasadas, de la mas barata a la mas exigente, y se corta en la
  // primera que da una placa creible:
  //   1. encuadre completo, binarizado (placa que casi llena la foto)
  //   2. recorte central, binarizado (descarta textos de fondo)
  //   3. encuadre completo en grises   } variantes que aciertan en casos
  //   4. recorte central en grises     } distintos a la binarizada
  const passes: PrepareOptions[] = [
    {},
    { cropToCenter: true },
    { binarize: false },
    { cropToCenter: true, binarize: false },
  ];
  let weak: PlateMatch | null = null;
  for (const opts of passes) {
    const hit = await recognizeCanvas(prepareCanvas(img, opts));
    if (!hit) continue;
    if (hit.corrections === 0) return hit;
    weak ??= hit; // lectura corregida: se conserva por si ninguna otra es limpia
  }
  return weak;
}

/** Region (en pixeles del video) que cubre la guia del escaner, con margen. */
function guideRegion(video: HTMLVideoElement, guide: LiveGuide): PrepareOptions['region'] {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  // `object-fit: cover` muestra solo el area central con la relacion del marco.
  let visW = vw;
  let visH = vh;
  if (vw / vh > guide.aspect) visW = vh * guide.aspect;
  else visH = vw / guide.aspect;
  const offX = (vw - visW) / 2;
  const offY = (vh - visH) / 2;
  const margin = 0.04; // un poco mas que la guia: la placa nunca queda cortada
  const x0 = Math.max(0, guide.insetX - margin);
  const y0 = Math.max(0, guide.insetY - margin);
  const x1 = Math.min(1, 1 - guide.insetX + margin);
  const y1 = Math.min(1, 1 - guide.insetY + margin);
  return { x: offX + visW * x0, y: offY + visH * y0, w: visW * (x1 - x0), h: visH * (y1 - y0) };
}

let liveFrame = 0;

/**
 * Lee la placa del fotograma actual de un `<video>` en vivo (cámara).
 *
 * Devuelve null mientras el video aún no tiene un fotograma listo, para que el
 * bucle de escaneo pueda reintentar sin tratarlo como error. El worker de
 * Tesseract es un singleton: quien la llame debe evitar solapar llamadas
 * (una lectura en vuelo a la vez).
 *
 * Con `guide` solo se lee la zona del marco (la placa va ahi): descarta los
 * rotulos de fondo (PARQUEADERO, SOAT...) y reduce el trabajo por fotograma.
 * Los fotogramas alternan la variante binarizada y la de grises: como el
 * escaner repite la lectura cada ~0,7 s, cubre los casos de ambas sin duplicar
 * el costo de cada fotograma.
 */
export async function readPlateFromLiveFrame(
  video: HTMLVideoElement,
  guide?: LiveGuide,
): Promise<PlateMatch | null> {
  if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) return null;
  liveFrame += 1;
  return recognizeCanvas(
    prepareCanvas(video, {
      region: guide ? guideRegion(video, guide) : undefined,
      binarize: liveFrame % 2 === 1,
      maxSide: 800,
    }),
  );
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