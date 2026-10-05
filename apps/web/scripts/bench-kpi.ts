/**
 * Cuanto cuesta recalcular el catalogo de KPIs en cada refresco.
 *
 * Ejecutar con: npm run bench:kpi
 * No forma parte del bundle de la SPA.
 *
 * `reload()` recalcula los KPIs en cada tick del polling, tambien para los roles
 * que no miran KPIs (KEY, BANCO, VALET). Con 60 dias de historial eso es trabajo
 * en el movil cada minuto. Este script mide si compensa hacerlo perezoso.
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
import { computeKpis } from '../src/lib/kpi-engine';

const dataset = generateDataset();
const index = buildIndex(dataset);

const counts = {
  ordenes: dataset.orders.length,
  items: dataset.orders.reduce((n, o) => n + o.items.length, 0),
  historial: dataset.orderStatusHistory.length,
  pagos: dataset.payments.length,
  parqueo: dataset.parkingOperations.length,
  inspecciones: dataset.inspections.length,
  asignaciones: dataset.assignments.length,
};
console.log('Dataset generado');
for (const [k, v] of Object.entries(counts)) console.log(`  ${k.padEnd(12)} ${v}`);

function time(label: string, runs: number, fn: () => void): number {
  // Calentamiento: la primera vuelta paga JIT y no se mide.
  fn();
  const t0 = performance.now();
  for (let i = 0; i < runs; i += 1) fn();
  const ms = (performance.now() - t0) / runs;
  console.log(`  ${label.padEnd(26)} ${ms.toFixed(1)} ms`);
  return ms;
}

console.log('\nCoste por refresco del polling (un dataset, un refresh):');
const buildMs = time('buildIndex', 20, () => void buildIndex(dataset));
const kpiMs = time('computeKpis', 20, () => {
  void computeKpis(createContext(dataset, index, null, { from: '2026-01-01', to: '2026-12-31' }));
});

console.log('\nCoste real de un tick del polling por rol:');
// El catalogo es un `computed`: solo se paga si una vista lo lee. KEY, BANCO y
// VALET no tienen ninguna pantalla de KPIs, asi que antes pagaban esto en cada
// tick sin motivo.
for (const [rol, veKpis] of [['KEY', false], ['BANCO', false], ['VALET', false], ['ADMIN (dashboard)', true]] as [string, boolean][]) {
  const total = veKpis ? buildMs + kpiMs : buildMs;
  console.log(
    `  ${rol.padEnd(18)} ${total.toFixed(1).padStart(6)} ms/tick` +
      (veKpis ? '   (abre el dashboard)' : '   (no mira KPIs: no calcula nada)'),
  );
}
console.log('\n  nota: el catalogo completo con un ano de rango es el peor caso.');
