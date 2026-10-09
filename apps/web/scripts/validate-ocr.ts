/**
 * Prueba el pipeline de OCR de placa en Node:
 *   1. Carga el modelo real (worker + core + eng.traineddata de public/tessdata)
 *      y reconoce una imagen sintetica: si el OCR corre, el pipeline responde.
 *   2. Comprueba normalizePlate() con salidas realistas de Tesseract (la parte
 *      propia del codigo, de la que depende el prellenado de placa).
 *
 *   npm run validate:ocr -w @valetparking/web
 */
import { deflateSync } from 'node:zlib';
import { rm, mkdir } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { createWorker, OEM, PSM } from 'tesseract.js';
import { normalizePlate } from '../src/lib/plate-ocr';

/* ------------------------------------------------------------------ */
/* Minimo PNG (8-bit grayscale) para no depender de libs de imagen     */
/* ------------------------------------------------------------------ */
const crcTable = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Uint8Array): Buffer {
  const t = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, crc]);
}
function pngGray(width: number, height: number, px: Uint8Array): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // grayscale
  const raw = Buffer.alloc(height * (width + 1));
  for (let y = 0; y < height; y += 1) {
    raw[y * (width + 1)] = 0; // filter none
    Buffer.from(px.buffer, px.byteOffset + y * width, width).copy(raw, y * (width + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', new Uint8Array()),
  ]);
}

/* ------------------------------------------------------------------ */
/* Placa sintetica "ABC123" con una fuente de bloques 5x7               */
/* ------------------------------------------------------------------ */
const FONT: Record<string, string[]> = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01111', '10000', '10000', '10000', '10000', '10000', '01111'],
  '1': ['01100', '00100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['11110', '00001', '00001', '01110', '10000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
};

function drawPlate(word: string, scale = 12): Buffer {
  const cell = 7;
  const pad = 28;
  const h = cell * scale + pad * 2;
  const w = word.length * 6 * scale + (word.length - 1) * scale * 2 + pad * 2;
  const px = new Uint8Array(w * h).fill(255);
  word.split('').forEach((ch, ci) => {
    const glyph = FONT[ch];
    if (!glyph) throw new Error(`sin glifo para ${ch}`);
    const ox = pad + ci * (6 * scale + scale * 2);
    glyph.forEach((row, r) => {
      for (let s = 0; s < scale; s += 1) {
        for (let c = 0; c < 5; c += 1) {
          if (row[c] === '1') {
            const y = pad + r * scale + s;
            for (let g = 0; g < scale; g += 1) px[y * w + ox + c * scale + g] = 0;
          }
        }
      }
    });
  });
  return pngGray(w, h, px);
}

const run = async (): Promise<void> => {
  // 1. El modelo carga y reconoce (independientemente de la coincidencia del
  //    texto sintetico, la parte de carga WASM + lenguaje ya queda probada).
  const dir = join(tmpdir(), 'valetparking-ocr');
  await mkdir(dir, { recursive: true });
  const imagePath = join(dir, 'plate.png');
  writeFileSync(imagePath, drawPlate('ABC123'));

  const tess = join(process.cwd(), '..', '..', 'node_modules', 'tesseract.js-core');
  const worker = await createWorker('eng', OEM.LSTM_ONLY, {
    workerPath: join(
      process.cwd(),
      '..',
      '..',
      'node_modules',
      'tesseract.js',
      'src',
      'worker-script',
      'node',
      'index.js',
    ),
    corePath: tess,
    langPath: join(process.cwd(), 'public', 'tessdata'),
    logger: (m) => {
      if (m.status === 'recognizing text' && m.progress === 1) console.log('  OCR reconocio (una pasada)');
    },
  });
  await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
  const { data } = await worker.recognize(imagePath, {}, { text: true });
  await worker.terminate();
  // El worker de node cachea el modelo en el cwd (eng.traineddata): se limpia
  // para no ensuciar el repo.
  try {
    await rm(join(process.cwd(), 'eng.traineddata'));
  } catch {
    // no existe: nada que limpiar
  }
  const text = ((data.text as string) ?? '').replace(/\s+/g, ' ').trim();
  console.log(`texto OCR: "${text}"`);
  assert.ok(text.length > 0, 'el pipeline de OCR no respondio con texto');

  // 2. normalizePlate con las piezas que Tesseract tipicamente produce.
  const fixtures: Array<[string, string | null]> = [
    ['ABC123', 'ABC-123'],
    ['ABC-123', 'ABC-123'],
    ['ABC 123', 'ABC-123'],
    ['ABC.123', 'ABC-123'],
    ['ABC·123', 'ABC-123'],
    ['ABC12A', 'ABC-12A'],
    ['GBC-12D', 'GBC-12D'],
    ['placa del carro ABC123', 'ABC-123'],
    ['TOLl abc · 123', 'ABC-123'],
    ['ABC-1234', null],
    ['sin placa visible', null],
    ['ABCD-123', null],
  ];
  for (const [input, expected] of fixtures) {
    assert.equal(normalizePlate(input), expected, `normalizePlate("${input}")`);
  }
  console.log(`validate:ocr OK (${fixtures.length} casos de normalizacion)`);
};

run().then().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});