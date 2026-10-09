/**
 * Indices y contexto de evaluacion para el motor de KPIs.
 *
 * El dataset de la demo vive en memoria. Para no recorrer 4.000 ordenes 112
 * veces, se precalculan los mapas de busqueda y los subsets por sede una sola
 * vez por combinacion de filtros.
 */

import type { DemoDataset, DemoOrder, DemoParkingOperation } from '@/data/types';
import { ACTIVE_OPERATION_STATUSES } from '@/data/types';

export interface DateRange {
  /** ISO inclusive. */
  from: string;
  /** ISO exclusive. */
  to: string;
}

export interface DatasetIndex {
  orderById: Map<string, DemoOrder>;
  vehicleById: Map<string, DemoDataset['vehicles'][number]>;
  serviceById: Map<string, DemoDataset['services'][number]>;
  userById: Map<string, DemoDataset['users'][number]>;
  branchById: Map<string, DemoDataset['branches'][number]>;
  spaceById: Map<string, DemoDataset['spaces'][number]>;
  couponById: Map<string, DemoDataset['coupons'][number]>;
  operationsByOrderId: Map<string, DemoParkingOperation[]>;
  assignmentsByOrderId: Map<string, DemoDataset['assignments']>;
  inspectionsByOrderId: Map<string, DemoDataset['inspections']>;
  paymentsByOrderId: Map<string, DemoDataset['payments']>;
  ratingsByOrderId: Map<string, DemoDataset['ratings']>;
  claimsByOrderId: Map<string, DemoDataset['damageClaims']>;
  ordersByCustomer: Map<string, DemoOrder[]>;
}

function pushInto<T>(map: Map<string, T[]>, key: string, value: T): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

export function buildIndex(dataset: DemoDataset): DatasetIndex {
  const index: DatasetIndex = {
    orderById: new Map(dataset.orders.map((o) => [o.id, o])),
    vehicleById: new Map(dataset.vehicles.map((v) => [v.id, v])),
    serviceById: new Map(dataset.services.map((s) => [s.id, s])),
    userById: new Map(dataset.users.map((u) => [u.id, u])),
    branchById: new Map(dataset.branches.map((b) => [b.id, b])),
    spaceById: new Map(dataset.spaces.map((s) => [s.id, s])),
    couponById: new Map(dataset.coupons.map((c) => [c.id, c])),
    operationsByOrderId: new Map(),
    assignmentsByOrderId: new Map(),
    inspectionsByOrderId: new Map(),
    paymentsByOrderId: new Map(),
    ratingsByOrderId: new Map(),
    claimsByOrderId: new Map(),
    ordersByCustomer: new Map(),
  };

  for (const op of dataset.parkingOperations) pushInto(index.operationsByOrderId, op.orderId, op);
  for (const a of dataset.assignments) pushInto(index.assignmentsByOrderId, a.orderId, a);
  for (const i of dataset.inspections) pushInto(index.inspectionsByOrderId, i.orderId, i);
  for (const p of dataset.payments) pushInto(index.paymentsByOrderId, p.orderId, p);
  for (const r of dataset.ratings) pushInto(index.ratingsByOrderId, r.orderId, r);
  for (const c of dataset.damageClaims) pushInto(index.claimsByOrderId, c.orderId, c);
  for (const o of dataset.orders) pushInto(index.ordersByCustomer, o.userId, o);

  return index;
}

export interface KpiContext {
  dataset: DemoDataset;
  index: DatasetIndex;
  branchId: string | null;
  range: DateRange;
  previousRange: DateRange;
  /** Ordenes del rango actual ya filtradas por sede. */
  orders: DemoOrder[];
  /** Ordenes del rango anterior, misma sede. Para deltas. */
  previousOrders: DemoOrder[];
  /**
   * Pagos con `paid_at` dentro del rango, filtrados por la sede de su orden.
   *
   * Los indicadores financieros se anclan en el momento del cobro (base
   * monetaria); los operacionales, en `orders.created_at`. Mezclarlos en un
   * unico "periodo" daria cifras que no cuadran con el tablero.
   */
  payments: DemoDataset['payments'];
  previousPayments: DemoDataset['payments'];
  /** Operaciones de parqueo ligadas a las ordenes del rango actual. */
  operations: DemoParkingOperation[];
  /** Asignaciones ligadas a las ordenes del rango actual. */
  assignments: DemoDataset['assignments'];
  /** Espacios de la sede seleccionada (o todos si branchId es null). */
  spaces: DemoDataset['spaces'];
  /** true si la sede esta seleccionada: algunos KPIs solo tienen sentido por sede. */
  scoped: boolean;
}

export function inRange(isoTimestamp: string | null, range: DateRange): boolean {
  if (!isoTimestamp) return false;
  return isoTimestamp >= range.from && isoTimestamp < range.to;
}

export function isActiveOperation(op: DemoParkingOperation): boolean {
  return ACTIVE_OPERATION_STATUSES.includes(op.status);
}

function filterOrders(dataset: DemoDataset, branchId: string | null, range: DateRange): DemoOrder[] {
  return dataset.orders.filter((o) => {
    if (branchId && o.branchId !== branchId) return false;
    return inRange(o.createdAt, range);
  });
}

export function createContext(
  dataset: DemoDataset,
  index: DatasetIndex,
  branchId: string | null,
  range: DateRange,
): KpiContext {
  const spanMs = new Date(range.to).getTime() - new Date(range.from).getTime();
  const previousRange: DateRange = {
    from: new Date(new Date(range.from).getTime() - spanMs).toISOString(),
    to: range.from,
  };

  const orders = filterOrders(dataset, branchId, range);
  const previousOrders = filterOrders(dataset, branchId, previousRange);
  const orderIds = new Set(orders.map((o) => o.id));

  const operations = dataset.parkingOperations.filter((op) => orderIds.has(op.orderId));
  const assignments = dataset.assignments.filter((a) => orderIds.has(a.orderId));

  const filterPayments = (r: DateRange): DemoDataset['payments'] => {
    const out: DemoDataset['payments'] = [];
    for (const payment of dataset.payments) {
      if (!inRange(payment.paidAt, r)) continue;
      const order = index.orderById.get(payment.orderId);
      if (!order) continue;
      if (branchId && order.branchId !== branchId) continue;
      out.push(payment);
    }
    return out;
  };

  const spaces = branchId ? dataset.spaces.filter((s) => s.branchId === branchId) : dataset.spaces;

  return {
    dataset,
    index,
    branchId,
    range,
    previousRange,
    orders,
    previousOrders,
    payments: filterPayments(range),
    previousPayments: filterPayments(previousRange),
    operations,
    assignments,
    spaces,
    scoped: branchId !== null,
  };
}

/* -------------------------------------------------------------------------- */
/* Utilidades de agregacion                                                   */
/* -------------------------------------------------------------------------- */

export function sum<T>(items: readonly T[], pick: (item: T) => number): number {
  let acc = 0;
  for (const item of items) acc += pick(item);
  return acc;
}

export function countWhere<T>(items: readonly T[], predicate: (item: T) => boolean): number {
  let acc = 0;
  for (const item of items) if (predicate(item)) acc += 1;
  return acc;
}

export function safeDiv(numerator: number, denominator: number): number | null {
  if (!denominator) return null;
  return numerator / denominator;
}

export function pct(numerator: number, denominator: number): number | null {
  const ratio = safeDiv(numerator, denominator);
  return ratio === null ? null : round1(ratio * 100);
}

export function round1(value: number): number {
  return Math.round((value + Number.EPSILON) * 10) / 10;
}

export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/** Promedio de un selector numerico, ignorando null/undefined/NaN. */
export function avg(values: readonly (number | null | undefined)[]): number | null {
  const valid = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (valid.length === 0) return null;
  return round2(valid.reduce((a, b) => a + b, 0) / valid.length);
}

export function median(values: readonly number[]): number | null {
  const valid = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (valid.length === 0) return null;
  const mid = Math.floor(valid.length / 2);
  return round2(
    valid.length % 2 === 0
      ? (((valid[mid - 1] as number) + (valid[mid] as number)) / 2)
      : (valid[mid] as number),
  );
}

export function percentile(values: readonly number[], p: number): number | null {
  const valid = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (valid.length === 0) return null;
  const idx = (valid.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return round2(valid[lo] as number);
  return round2((valid[lo] as number) + ((valid[hi] as number) - (valid[lo] as number)) * (idx - lo));
}

/** Minutos entre dos instants ISO. */
export function minutesBetween(fromIso: string | null, toIso: string | null): number | null {
  if (!fromIso || !toIso) return null;
  const diff = new Date(toIso).getTime() - new Date(fromIso).getTime();
  if (!Number.isFinite(diff)) return null;
  return Math.round(diff / 60000);
}

export function daysBetween(fromIso: string, toIso: string): number {
  return (new Date(toIso).getTime() - new Date(fromIso).getTime()) / 86400000;
}

export const HOUR_MS = 3600000;
export const DAY_MS = 86400000;

/** Trunca una fecha al inicio de su dia en hora local. */
export function startOfDay(d: Date): Date {
  const copy = new Date(d);
  copy.setHours(0, 0, 0, 0);
  return copy;
}

export function startOfMonth(d: Date): Date {
  const copy = new Date(d);
  copy.setHours(0, 0, 0, 0);
  copy.setDate(1);
  return copy;
}

export function addMonths(d: Date, months: number): Date {
  const copy = new Date(d);
  copy.setMonth(copy.getMonth() + months);
  return copy;
}
