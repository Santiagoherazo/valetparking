/**
 * Validacion de la subida de evidencia en paralelo.
 *
 * Ejecutar con: npm run validate:media
 * No forma parte del bundle de la SPA.
 *
 * `uploadParallel` es codigo que corre en la red del movil y decide cuanto
 * pesa lo que sube el usuario, asi que conviene fijar por contrato: el limite
 * de concurrencia, que el orden de salida no se mezcle y que un fallo no deje
 * subidas a medias sin avisar.
 */

import.meta.env = {
  VITE_SUPABASE_URL: 'https://validacion.invalido',
  VITE_SUPABASE_ANON_KEY: 'validacion',
  VITE_DEMO_MODE: 'false',
  DEV: false,
  PROD: true,
} as unknown as ImportMetaEnv;

import { uploadParallel } from '../src/lib/media';

let failures = 0;
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures += 1;
  console.log(`  [${ok ? 'ok  ' : 'FAIL'}] ${label}${detail ? ` -> ${detail}` : ''}`);
}

const tick = () => new Promise((r) => setTimeout(r, 1));

/* --------------------- 1. respeta el limite de --------------------- */

console.log('\n1. Nunca hay mas de `limit` subidas a la vez');
for (const limit of [1, 3, 5]) {
  let live = 0;
  let peak = 0;
  await uploadParallel(Array.from({ length: 12 }, (_, i) => i), limit, async () => {
    live += 1;
    peak = Math.max(peak, live);
    await tick();
    live -= 1;
    return null;
  });
  check(`limit=${limit}: pico en ${peak}`, peak === Math.min(limit, 12), `pico=${peak}`);
}

/* ------------------- 2. conserva el orden de entrada ----------------- */

console.log('\n2. El resultado sigue el orden de los archivos, no el de llegada');
const shuffled = await uploadParallel([40, 10, 30, 20, 50], 3, async (ms) => {
  await new Promise((r) => setTimeout(r, ms));
  return ms;
});
check('orden preservado', JSON.stringify(shuffled) === '[40,10,30,20,50]', JSON.stringify(shuffled));

/* ------------------ 3. no pierde ni duplica archivos ----------------- */

console.log('\n3. Cada archivo se sube exactamente una vez');
for (const total of [0, 1, 7, 16]) {
  const files = Array.from({ length: total }, (_, i) => `f${i}`);
  const seen: string[] = [];
  const out = await uploadParallel(files, 3, async (f) => {
    seen.push(f);
    return f.toUpperCase();
  });
  check(`${total} archivos`, out.length === total && new Set(seen).size === total, `vistos=${seen.length}`);
}

/* ---------------------- 4. un fallo se propaga ----------------------- */

console.log('\n4. Un fallo se propaga (no se avisa "guardado" en falso)');
let uploaded = 0;
const boom = new Error('sin conexion a mitad');
let caught: unknown = null;
try {
  await uploadParallel(['a', 'b', 'c', 'd', 'e', 'f'], 3, async (f) => {
    uploaded += 1;
    if (f === 'c') throw boom;
    await tick();
    return f;
  });
} catch (error) {
  caught = error;
}
check('el error sube a la vista', caught === boom, caught instanceof Error ? caught.message : 'sin error');

/* --------------------------- resumen -------------------------------- */

if (failures > 0) {
  console.log(`\n${failures} comprobaciones fallaron`);
  process.exit(1);
}
console.log('\ntodas las comprobaciones pasaron');
