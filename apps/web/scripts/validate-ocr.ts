/**
 * Prueba el pipeline de OCR de placa en Node:
 *   1. Carga el modelo real (worker + core + eng.traineddata de public/tessdata)
 *      y reconoce una imagen real de placa ("ABC123"): verifica que el OCR lee
 *      la placa y que `normalizePlate()` la canoniza. Cubre la configuracion de
 *      la que depende el prellenado (`tessedit_pageseg_mode` + `user_defined_dpi`).
 *   2. Comprueba `normalizePlate()` con salidas realistas de Tesseract.
 *
 *   npm run validate:ocr -w @valetparking/web
 */
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { createWorker, OEM, PSM } from 'tesseract.js';
import { normalizePlate } from '../src/lib/plate-ocr';

const run = async (): Promise<void> => {
  // 1. El modelo carga y lee la placa. El fixture es una placa real renderizada
  //    con una fuente del sistema (no un dibujo de bloques, que el LSTM
  //    confunde): asi el test detecta regresiones reales de OCR.
  const imagePath = join(process.cwd(), 'scripts', 'fixtures', 'plate-abc123.png');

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
  // Mismos parametros que `src/lib/plate-ocr.ts` (incluida la lista de caracteres):
  // probar con otros daria un OK que no refleja lo que corre en produccion.
  await worker.setParameters({
    tessedit_pageseg_mode: PSM.SPARSE_TEXT,
    user_defined_dpi: '300',
    tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
  });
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
  assert.equal(normalizePlate(text), 'ABC-123', 'el OCR no leyo la placa ABC123');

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
    // Confusiones de OCR corregidas por posicion (casos reales medidos).
    ['COLOMBIA KEMO18 BOGOTADC', 'KEM-018'], // O por 0 en la zona de digitos
    ['DHV9OT', 'DHV-90T'], // O por 0, placa de moto (ultima letra)
    ['ZK0975', 'ZKO-975'], // 0 por O en la zona de letras
    ['BGZA23', 'BGZ-423'], // A por 4
    ['ABC-12O', 'ABC-120'], // ultima posicion ambigua: se prefiere digito
    ['BWC89K', 'BWC-89K'], // moto con letra no confundible
    ['ABC 12 3', 'ABC-123'], // palabras sueltas contiguas
    // No deben inventarse placas con otras palabras del encuadre.
    ['BOGOTA', null],
    ['BOGOTADC SOAT2026', null],
    ['PARQUEADERO COLOMBIA', null],
    ['SOAT 2026', null],
    ['ABC1234', null],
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
