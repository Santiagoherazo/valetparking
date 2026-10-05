/**
 * P02 (Ocupacion promedio) debe dar el mismo numero que la version anterior.
 *
 * Ejecutar con: npm run validate:kpi
 * No forma parte del bundle de la SPA.
 *
 * El calculo se reescribio de "franjas x operaciones" a un barrido con diferencias
 * porque tardaba 9 segundos con un año de rango. Reescribir un KPI sin comprobar
 * que sigue dando lo mismo es cambiar un numero de negocio en silencio, asi que
 * aqui se corre el algoritmo viejo, tal cual estaba, contra el nuevo y se exige
 * igualdad en todos los rangos.
 */

import.meta.env = {
  VITE_SUPABASE_URL: 'https://validacion.invalido',
  VITE_SUPABASE_ANON_KEY: 'validacion',
  VITE_DEMO_MODE: 'false',
  DEV: false,
  PROD: true,
} as unknown as ImportMetaEnv;

import { generateDataset } from '../src/data/generate';
import { buildIndex, createContext } from '../src/lib/kpi-context';
import { COMPUTE } from '../src/lib/kpi-engine';
import type { KpiContext, KpiResult } from '../src/lib/kpi-engine';

let failures = 0;
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures += 1;
  console.log(`  [${ok ? 'ok  ' : 'FAIL'}] ${label}${detail ? ` -> ${detail}` : ''}`);
}

const avg = (xs: number[]): number | null =>
  xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
const round1 = (n: number): number => Math.round(n * 10) / 10;

/**
 * El algoritmo original, copiado tal cual estaba antes del cambio.
 *
 * `ctx.operations` y `ctx.spaces` son los mismos objetos que usa el nuevo, asi
 * que la comparacion es justa.
 */
function avgPctOccupancyOriginal(ctx: KpiContext): KpiResult {
  const operational = ctx.spaces.filter((s) => s.status !== 'MAINTENANCE');
  if (operational.length === 0) return { value: null, unit: 'PERCENT' };

  const from = new Date(ctx.range.from).getTime();
  const to = new Date(ctx.range.to).getTime();
  if (to <= from) return { value: null, unit: 'PERCENT' };

  const step = 3600000;
  const start =
    ctx.range.from.length === 10 ? new Date(`${ctx.range.from}T06:00:00`).getTime() : from;

  const occupancies: number[] = [];
  for (let t = Math.max(start, from); t < to; t += step) {
    const tEnd = t + step;
    let occupied = 0;
    for (const op of ctx.operations) {
      if (!op.entryAt) continue;
      const entry = new Date(op.entryAt).getTime();
      const exit = op.exitAt ? new Date(op.exitAt).getTime() : Date.now();
      if (entry < tEnd && exit > t) occupied += 1;
    }
    occupancies.push(Math.min(100, (occupied / operational.length) * 100));
  }
  return {
    value: occupancies.length ? round1(avg(occupancies) ?? 0) : null,
    unit: 'PERCENT',
  };
}

const dataset = generateDataset();
const index = buildIndex(dataset);
const p02 = COMPUTE.P02 as unknown as (c: KpiContext) => KpiResult;

/* ------------------- 1. igualdad con el algoritmo anterior -------------- */

console.log('\n1. El valor no cambia respecto al algoritmo anterior');
const ranges: [string, string, string][] = [
  ['un dia', '2026-09-15', '2026-09-16'],
  ['una semana', '2026-09-09', '2026-09-16'],
  ['un mes', '2026-08-17', '2026-09-16'],
  ['tres meses', '2026-06-18', '2026-09-16'],
  ['un año', '2026-01-01', '2026-12-31'],
];

for (const [label, from, to] of ranges) {
  const ctx = createContext(dataset, index, null, { from, to });
  const before = avgPctOccupancyOriginal(ctx);
  const after = p02(ctx);
  check(
    `${label} (${from}..${to})`,
    before.value === after.value,
    `antes=${before.value} ahora=${after.value}`,
  );
}

/* ---------------- 2. casos limite que suelen romper estos calculos -------- */

console.log('\n2. Casos limite');
const edge: [string, string, string][] = [
  ['rango de una hora', '2026-09-15T08:00:00', '2026-09-15T09:00:00'],
  ['rango invertida', '2026-09-16', '2026-09-15'],
  ['rango vacio', '2026-09-15', '2026-09-15'],
  ['un minuto', '2026-09-15T08:00:00', '2026-09-15T08:01:00'],
];
for (const [label, from, to] of edge) {
  const ctx = createContext(dataset, index, null, { from, to });
  const before = avgPctOccupancyOriginal(ctx);
  const after = p02(ctx);
  check(label, before.value === after.value, `antes=${before.value} ahora=${after.value}`);
}

/* ----------------------- 3. el coste real ----------------------------- */

console.log('\n3. Coste del calculo');
for (const [label, from, to] of [ranges[2], ranges[4]] as [string, string, string][]) {
  const ctx = createContext(dataset, index, null, { from, to });
  avgPctOccupancyOriginal(ctx); // calentamiento
  const t0 = performance.now();
  avgPctOccupancyOriginal(ctx);
  const oldMs = performance.now() - t0;

  p02(ctx);
  const t1 = performance.now();
  p02(ctx);
  const newMs = performance.now() - t1;

  console.log(
    `  ${label.padEnd(10)} antes ${oldMs.toFixed(0).padStart(6)} ms   ahora ${newMs.toFixed(1).padStart(6)} ms` +
      `   (${oldMs > 0 ? (oldMs / Math.max(newMs, 0.001)).toFixed(0) : '?'}x)`,
  );
  check(`${label}: el nuevo es mas rapido`, newMs <= oldMs, `${oldMs.toFixed(0)} -> ${newMs.toFixed(1)} ms`);
}

if (failures > 0) {
  console.log(`\n${failures} comprobaciones fallaron`);
  process.exit(1);
}
console.log('\ntodas las comprobaciones pasaron');
