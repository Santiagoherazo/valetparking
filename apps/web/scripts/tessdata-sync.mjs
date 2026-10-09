/**
 * Sincroniza los assets de Tesseract (worker + core WASM + lenguaje) en
 * `public/tessdata/`. Se invoca desde el raiz del workspace web:
 *
 *   npm run tessdata:sync -w @valetparking/web
 *
 * La CSP del despliegue es estricta (`script-src 'self'`, `worker-src 'self'
 * blob:`), asi que Tesseract NO puede cargar su worker/core desde jsDelivr: se
 * sirven desde el propio origen y se empaquetan dentro del APK (Capacitor).
 */
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const dest = join(root, '..', 'public', 'tessdata');
mkdirSync(dest, { recursive: true });

// El workspace hoistea las dependencias en la raiz del monorepo (tres niveles
// arriba desde scripts/); el mismo paquete puede quedar instalado en el propio
// workspace al trabajar con un checkout aislado, asi que se buscan ambos.
const coreVariant = (name) => [
  join(root, '..', 'node_modules', 'tesseract.js-core', name),
  join(root, '..', '..', '..', 'node_modules', 'tesseract.js-core', name),
].find((p) => existsSync(p));

// El worker de tesseract.js (dist/worker.min.js) puede estar hoisted en la
// raiz o instalado dentro del workspace.
const worker = [
  join(root, '..', 'node_modules', 'tesseract.js', 'dist', 'worker.min.js'),
  join(root, '..', '..', '..', 'node_modules', 'tesseract.js', 'dist', 'worker.min.js'),
].find((p) => existsSync(p));

// Solo cores LSTM: la app siempre crea el worker con OEM.LSTM_ONLY, asi que el
// worker pedira `tesseract-core-{simd,relaxedsimd,lstm}-lstm.wasm.js`, segun
// las capacidades WASM del dispositivo.
const files = [];
if (worker) files.push(worker);
for (const name of [
  'tesseract-core-lstm.wasm.js',
  'tesseract-core-lstm.wasm',
  'tesseract-core-simd-lstm.wasm.js',
  'tesseract-core-simd-lstm.wasm',
  'tesseract-core-relaxedsimd-lstm.wasm.js',
  'tesseract-core-relaxedsimd-lstm.wasm',
]) {
  const p = coreVariant(name);
  if (p) files.push(p);
}

// eng.traineddata.gz se descarga aparte (no viene en el paquete npm).
if (!existsSync(join(dest, 'eng.traineddata.gz'))) {
  console.warn('FALTA eng.traineddata.gz en public/tessdata/. Descargalo de');
  console.warn('  https://tessdata.projectnaptha.com/4.0.0/eng.traineddata.gz');
}

for (const src of files) {
  const target = join(dest, src.split('/').pop());
  copyFileSync(src, target);
  console.log(`OK ${target.split('/').pop()}`);
}