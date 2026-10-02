/**
 * Validacion del dataset y del motor de KPIs.
 *
 * Ejecutar con: npm run validate:data
 * No forma parte del bundle de la SPA.
 */

import { generateDataset } from '../src/data/generate';
import { buildIndex, createContext, type DateRange } from '../src/lib/kpi-context';
import { computeKpis } from '../src/lib/kpi-engine';
import { KPI_CATALOG } from '@valetparking/shared';

let failures = 0;

function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures += 1;
  const mark = ok ? 'ok  ' : 'FAIL';
  console.log(`  [${mark}] ${label}${detail ? ` -> ${detail}` : ''}`);
}

function section(title: string): void {
  console.log(`\n${title}`);
}

/* -------------------------------------------------------------------------- */

console.log('Generando dataset...');
const startedAt = Date.now();
const dataset = generateDataset(20260901);
const elapsedMs = Date.now() - startedAt;

section('Colecciones');
const collections = Object.entries(dataset).filter(
  (entry): entry is [string, unknown[]] => Array.isArray(entry[1]),
);
for (const [name, rows] of collections) {
  console.log(`  ${name.padEnd(22)} ${String(rows.length).padStart(6)}`);
}
console.log(`\n  generado en ${elapsedMs} ms`);

section('Determinismo');
const again = generateDataset(20260901);
check(
  'misma semilla produce el mismo numero de ordenes',
  again.orders.length === dataset.orders.length,
  `${dataset.orders.length} vs ${again.orders.length}`,
);
check(
  'misma semilla produce ids identicos',
  JSON.stringify(again.orders.map((o) => o.id)) === JSON.stringify(dataset.orders.map((o) => o.id)),
);
const otherSeed = generateDataset(777);
check(
  'otra semilla cambia el contenido',
  JSON.stringify(otherSeed.orders.map((o) => o.total)) !== JSON.stringify(dataset.orders.map((o) => o.total)),
);

section('Integridad de ordenes');
const badTotals = dataset.orders.filter(
  (o) => Math.abs(o.total - (o.subtotal - o.discount + o.tax)) > 0.011,
);
check('total = subtotal - discount + tax', badTotals.length === 0, `${badTotals.length} inconsistentes`);

const badItems = dataset.orders.filter((o) =>
  Math.abs(
    o.items.reduce((acc, i) => acc + i.subtotal, 0) - o.subtotal,
  ) > 0.011,
);
check('subtotal = suma de items', badItems.length === 0, `${badItems.length} inconsistentes`);

const badDiscount = dataset.orders.filter((o) => o.discount < 0 || o.discount > o.subtotal);
check('descuento dentro de rango', badDiscount.length === 0, `${badDiscount.length} fuera de rango`);

const badTimes = dataset.orders.filter(
  (o) => o.completedAt && o.completedAt < o.createdAt,
);
check('completedAt posterior a createdAt', badTimes.length === 0, `${badTimes.length} invalidos`);

section('Integridad de parqueo');
const orderIds = new Set(dataset.orders.map((o) => o.id));
const orphanOps = dataset.parkingOperations.filter((op) => !orderIds.has(op.orderId));
check('operaciones sin orden', orphanOps.length === 0, `${orphanOps.length} huerfanas`);

const badOps = dataset.parkingOperations.filter(
  (op) => op.exitAt && op.entryAt && new Date(op.exitAt) < new Date(op.entryAt),
);
check('exitAt posterior a entryAt', badOps.length === 0, `${badOps.length} invalidas`);

const badChain = dataset.parkingOperations.filter(
  (op) =>
    (op.parkedAt && op.entryAt && new Date(op.parkedAt) < new Date(op.entryAt)) ||
    (op.exitAt && op.parkedAt && new Date(op.exitAt) < new Date(op.parkedAt)),
);
check('cadena entry < parked < exit', badChain.length === 0, `${badChain.length} rotas`);

const activeBySpace = new Map<string, number>();
for (const op of dataset.parkingOperations) {
  if (!ACTIVE(op.status) || !op.parkingSpaceId) continue;
  activeBySpace.set(op.parkingSpaceId, (activeBySpace.get(op.parkingSpaceId) ?? 0) + 1);
}
const spaceIds = new Set(dataset.spaces.map((s) => s.id));
const missingSpace = [...activeBySpace.keys()].filter((id) => !spaceIds.has(id));
check('operaciones activas en espacios existentes', missingSpace.length === 0, `${missingSpace.length} huerfanas`);
const doubleBooked = [...activeBySpace.entries()].filter(([, n]) => n > 1);
check('ningun espacio con dos operaciones activas', doubleBooked.length === 0, `${doubleBooked.length} doble ocupacion`);

const liveOps = dataset.parkingOperations.filter((op) => ACTIVE(op.status));
const freeSpaces = dataset.spaces.filter((s) => s.status === 'AVAILABLE').length;
console.log(`  operaciones vivas: ${liveOps.length}, espacios libres: ${freeSpaces}/${dataset.spaces.length}`);

section('Integridad de inspecciones');
const badInspections = dataset.inspections.filter((i) => !orderIds.has(i.orderId));
check('inspecciones sin orden', badInspections.length === 0, `${badInspections.length} huerfanas`);
const emptyPhotos = dataset.inspections.filter((i) => i.photos.length === 0);
check('toda inspeccion tiene fotos', emptyPhotos.length === 0, `${emptyPhotos.length} sin fotos`);
const missingAt = dataset.inspections.filter((i) => i.photos.some((p) => !p.photoUrl));
check('todas las fotos tienen url', missingAt.length === 0, `${missingAt.length} incompletas`);
const mileageBackwards = dataset.inspections.filter(
  (i) => i.mileage != null && i.mileage < 1000,
);
check('kilometraje plausible', mileageBackwards.length === 0, `${mileageBackwards.length} sospechosos`);

section('Integridad de pagos');
const badPayments = dataset.payments.filter((p) => !orderIds.has(p.orderId));
check('pagos sin orden', badPayments.length === 0, `${badPayments.length} huerfanos`);
const badRefunds = dataset.payments.filter((p) => p.refundedAmount > p.amount + 0.01);
check('reembolso <= importe', badRefunds.length === 0, `${badRefunds.length} fuera de rango`);
const refundedStatuses = new Set(
  dataset.payments.filter((p) => p.refundedAmount > 0).map((p) => p.status),
);
const badRefundStatus = [...refundedStatuses].filter((s) => s !== 'APPROVED' && s !== 'REFUNDED');
check('reembolso solo en APPROVED o REFUNDED', badRefundStatus.length === 0, badRefundStatus.join(', '));
const fullButApproved = dataset.payments.filter(
  (p) => p.status === 'APPROVED' && p.refundedAmount >= p.amount - 0.01,
);
check('reembolso total implica status REFUNDED', fullButApproved.length === 0, `${fullButApproved.length} mal marcados`);
const refundedButPartial = dataset.payments.filter(
  (p) => p.status === 'REFUNDED' && p.refundedAmount < p.amount - 0.01,
);
check('status REFUNDED implica reembolso total', refundedButPartial.length === 0, `${refundedButPartial.length} inconsistentes`);

// Un pago partido debe cubrir el total de la orden: si no, D01 marcaria como
// "impaga" una orden que si se cobro.
const netByOrder = new Map<string, number>();
for (const payment of dataset.payments) {
  if (payment.status !== 'APPROVED' && payment.status !== 'REFUNDED') continue;
  netByOrder.set(
    payment.orderId,
    (netByOrder.get(payment.orderId) ?? 0) + payment.amount - payment.refundedAmount,
  );
}
const overpaid = dataset.orders.filter(
  (o) => (netByOrder.get(o.id) ?? 0) > o.total + 0.01,
);
check('nada por encima del total de la orden', overpaid.length === 0, `${overpaid.length} sobrecargadas`);
const multiPayment = [...netByOrder.entries()].filter(([, net]) => net > 0);
console.log(`  ordenes con cobro neto: ${multiPayment.length}`);
const splitOrders = dataset.orders.filter(
  (o) => dataset.payments.filter((p) => p.orderId === o.id && p.status !== 'REJECTED').length > 1,
);
console.log(`  ordenes con pago partido: ${splitOrders.length}`);

const noPaymentInFuture = dataset.payments.filter((p) => p.paidAt && p.paidAt > new Date().toISOString());
check('ningun cobro en el futuro', noPaymentInFuture.length === 0, `${noPaymentInFuture.length> 0}`);

section('Integridad de calificaciones');
const badScores = dataset.ratings.filter((r) => r.score < 1 || r.score > 5);
check('score en 1..5', badScores.length === 0, `${badScores.length} fuera de rango`);
const badNps = dataset.ratings.filter((r) => r.nps < 0 || r.nps > 10);
check('nps en 0..10', badNps.length === 0, `${badNps.length} fuera de rango`);

section('Coherencia de catalogos');
check('catalogo de KPIs completo', KPI_CATALOG.length === 112, `${KPI_CATALOG.length} KPIs`);
const branchCodes = new Set(dataset.branches.map((b) => b.code));
check('dos sedes con codigo unico', branchCodes.size === dataset.branches.length, `${branchCodes.size} de ${dataset.branches.length}`);
const staffCount = dataset.users.filter((u) => u.role === 'VALET' || u.role === 'SUPERVISOR').length;
console.log(`  personal operativo: ${staffCount}, clientes: ${dataset.users.filter((u) => u.role === 'CLIENT').length}`);
const serviceCodes = new Set(dataset.services.map((s) => s.code));
check('codigos de servicio unicos', serviceCodes.size === dataset.services.length, `${serviceCodes.size} de ${dataset.services.length}`);

/* ---------------------------- Motor de KPIs ------------------------------- */

const now = new Date();
const range: DateRange = {
  from: new Date(now.getTime() - 30 * 86400000).toISOString(),
  to: now.toISOString(),
};

section('Motor de KPIs (30 dias, todas las sedes)');
const index = buildIndex(dataset);
const ctx = createContext(dataset, index, null, range);

console.log(`  ordenes en rango: ${ctx.orders.length}`);
console.log(`  pagos en rango:   ${ctx.payments.length}`);
console.log(`  operaciones:      ${ctx.operations.length}`);

let kpis;
try {
  kpis = computeKpis(ctx);
  check('computeKpis no lanza', true);
} catch (error) {
  check('computeKpis no lanza', false, error instanceof Error ? error.message : String(error));
  kpis = {};
}

const computed = Object.values(kpis);
const nulls = computed.filter((k) => k.value === null);
check('todos los KPIs devuelven valor', nulls.length === 0, `${nulls.length} nulos: ${nulls.map((k) => k.definition.id).join(', ')}`);
const nonFinite = computed.filter((k) => k.value !== null && !Number.isFinite(k.value));
check('ningun KPI es NaN o Infinity', nonFinite.length === 0, `${nonFinite.length} invalidos: ${nonFinite.map((k) => k.definition.id).join(', ')}`);
const negatives = computed.filter((k) => k.value !== null && k.value < 0 && k.definition.unit !== 'PERCENT');
check('sin valores negativos en unidades no porcentuales', negatives.length === 0, `${negatives.map((k) => k.definition.id).join(', ')}`);
check('cobertura del catalogo', computed.length === 112, `${computed.length} de 112`);

section('Muestra de indicadores clave');
const showcase = ['F01', 'F02', 'F05', 'O01', 'O02', 'O03', 'O04', 'P01', 'P03', 'P09', 'V04', 'S05', 'C03', 'C06', 'I04', 'Q01', 'Q02', 'D01', 'D04'];
for (const id of showcase) {
  const kpi = kpis[id];
  if (!kpi) continue;
  const delta = kpi.deltaPct === null ? '' : `  (${kpi.deltaPct > 0 ? '+' : ''}${kpi.deltaPct}% vs periodo anterior)`;
  console.log(
    `  ${id.padEnd(5)} ${kpi.definition.name.padEnd(34)} ${format(kpi.value, kpi.unit).padStart(14)}${delta}`,
  );
}

section('KPIs por sede');
for (const branch of dataset.branches) {
  const branchCtx = createContext(dataset, index, branch.id, range);
  const branchKpis = computeKpis(branchCtx);
  const revenue = branchKpis.F01?.value;
  const orders = branchKpis.O01?.value;
  console.log(
    `  ${branch.code.padEnd(6)} ordenes: ${String(orders ?? 0).padStart(4)}   ingresos: $${format(revenue, 'CURRENCY').padStart(12)}   ocupacion: ${format(branchKpis.P01?.value, 'PERCENT')}%`,
  );
}

section('Coherencia entre sedes');
const branchCtxA = createContext(dataset, index, dataset.branches[0]!.id, range);
const branchCtxB = createContext(dataset, index, dataset.branches[1]!.id, range);
const kpiA = computeKpis(branchCtxA);
const kpiB = computeKpis(branchCtxB);
const sumOrders = (kpiA.O01?.value ?? 0) + (kpiB.O01?.value ?? 0);
check(
  'ordenes por sede suman el total global',
  Math.abs(sumOrders - (kpis.O01?.value ?? 0)) < 1,
  `${sumOrders} vs ${kpis.O01?.value}`,
);

section('Resultado');
if (failures === 0) {
  console.log('  Todas las verificaciones pasaron.\n');
} else {
  console.log(`  ${failures} verificacion(es) fallaron.\n`);
  process.exitCode = 1;
}

function format(value: number | null | undefined, unit: string): string {
  if (value === null || value === undefined) return 'n/d';
  if (unit === 'CURRENCY') return new Intl.NumberFormat('es-MX', { maximumFractionDigits: 0 }).format(value);
  if (unit === 'PERCENT') return `${value}`;
  return `${value}`;
}

function ACTIVE(status: string): boolean {
  return ['RECEIVED', 'PARKED', 'EXIT_REQUESTED', 'READY_FOR_DELIVERY'].includes(status);
}