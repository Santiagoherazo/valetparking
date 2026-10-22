/**
 * Motor de KPIs: implementa los 112 indicadores del documento en el navegador.
 *
 * Cada funcion replica la formula de la seccion 4. El comentario sobre cada
 * bloque indica el KPI y la formula tal como aparece en el PDF.
 *
 * Convencion de unidades:
 *   CURRENCY  pesos            MINUTES / HOURS  duraciones
 *   PERCENT   0-100            COUNT / RATIO  conteos y razones
 *   SCORE     1-5 (o 0-10 NPS)
 */

import {
  KPI_CATALOG,
  REQUIRED_PHOTO_TYPES,
  type KpiDefinition,
} from '@valetparking/shared';
import {
  avg,
  countWhere,
  daysBetween,
  median,
  pct,
  percentile,
  round1,
  round2,
  safeDiv,
  sum,
  type KpiContext,
} from './kpi-context';
import { ACTIVE_OPERATION_STATUSES, type DemoDataset, type DemoPayment } from '@/data/types';

export type KpiUnit = 'CURRENCY' | 'PERCENT' | 'COUNT' | 'MINUTES' | 'HOURS' | 'RATIO' | 'SCORE';

export interface KpiResult {
  value: number | null;
  unit: KpiUnit;
}

/** Un grupo de un KPI de desglose: valor escalar por dimensión. */
export interface KpiBreakdownEntry {
  /** Etiqueta de la dimensión (nombre de servicio, canal, hora, zona...). */
  label: string;
  value: number;
  unit: KpiUnit;
}

type KpiFn = (ctx: KpiContext) => KpiResult;
type BreakdownFn = (ctx: KpiContext) => KpiBreakdownEntry[];

const currency = (value: number | null): KpiResult => ({ value, unit: 'CURRENCY' });
const count = (value: number | null): KpiResult => ({ value, unit: 'COUNT' });
const percent = (value: number | null): KpiResult => ({ value, unit: 'PERCENT' });
const minutes = (value: number | null): KpiResult => ({ value, unit: 'MINUTES' });
const hours = (value: number | null): KpiResult => ({ value, unit: 'HOURS' });
const ratio = (value: number | null): KpiResult => ({ value, unit: 'RATIO' });
const score = (value: number | null): KpiResult => ({ value, unit: 'SCORE' });

/**
 * Pagos efectivamente cobrados: aprobados mas reembolsados.
 *
 * Un pago que se reembolso estuvo APPROVED en su momento, asi que excluirlo de
 * el ingreso bruto haria que F01 (bruto) y F02 (neto) dieran el mismo numero y
 * el reembolso nunca se notaria.
 */
function settledPayments(ctx: KpiContext) {
  return ctx.payments.filter((p) => p.status === 'APPROVED' || p.status === 'REFUNDED');
}

/** Importe neto de un pago: lo cobrado menos lo devuelto. */
function netAmount(payment: DemoPayment): number {
  return round2(payment.amount - payment.refundedAmount);
}

/** Total neto cobrado por una orden. */
function orderPaidAmount(ctx: KpiContext, orderId: string): number {
  return round2(
    sum(
      (ctx.index.paymentsByOrderId.get(orderId) ?? []).filter(
        (p) => p.status === 'APPROVED' || p.status === 'REFUNDED',
      ),
      netAmount,
    ),
  );
}

/** Histograma por dia local dentro del rango. */
function ordersPerDay(ctx: KpiContext): Map<string, number> {
  const out = new Map<string, number>();
  for (const order of ctx.orders) {
    const day = order.createdAt.slice(0, 10);
    out.set(day, (out.get(day) ?? 0) + 1);
  }
  return out;
}

export const COMPUTE: Record<string, KpiFn> = {
  /* ------------------------- A. Financieros (21) ------------------------- */
  // F01: SUM(payments.amount) WHERE status = 'APPROVED'
  F01: (ctx) => currency(round2(sum(settledPayments(ctx), (p) => p.amount))),
  // F02: Ingresos brutos - reembolsos
  F02: (ctx) =>
    currency(
      round2(
        sum(settledPayments(ctx), (p) => p.amount) - sum(settledPayments(ctx), (p) => p.refundedAmount),
      ),
    ),
  // F03: SUM(order_items.subtotal) GROUP BY service
  F03: (ctx) =>
    currency(
      round2(
        sum(
          ctx.orders.flatMap((o) => o.items),
          (i) => (i.status === 'CANCELLED' ? 0 : i.subtotal),
        ),
      ),
    ),
  // F04: Ingreso de cada servicio / ingreso total (%).
  // El escalar es la cuota del servicio dominante; el desglose (abajo) da el resto.
  F04: (ctx) => {
    const groups = breakdownRevenueByService(ctx);
    const total = sum(groups, (g) => g.value);
    const top = groups.length ? Math.max(...groups.map((g) => g.value)) : 0;
    return percent(pct(top, total));
  },
  // F05: SUM(orders.total) / COUNT(orders COMPLETED)
  F05: (ctx) => {
    const completed = ctx.orders.filter((o) => o.status === 'COMPLETED');
    return currency(round2(safeDiv(sum(completed, (o) => o.total), completed.length) ?? 0));
  },
  // F06: SUM(payments.amount) agrupado por franja de paid_at
  F06: (ctx) => currency(round2(sum(settledPayments(ctx), (p) => p.amount))),
  // F07: (Ingreso mes - ingreso mes anterior) / ingreso mes anterior
  F07: (ctx) => {
    const current = sum(settledPayments(ctx), (p) => p.amount);
    const previous = sum(
      ctx.previousPayments.filter((p) => p.status === 'APPROVED' || p.status === 'REFUNDED'),
      (p) => p.amount,
    );
    return percent(pct(current - previous, previous));
  },
  // F08: SUM(orders.discount)
  F08: (ctx) => currency(round2(sum(ctx.orders, (o) => o.discount))),
  // F09: SUM(discount) / SUM(subtotal) (%)
  F09: (ctx) => percent(pct(sum(ctx.orders, (o) => o.discount), sum(ctx.orders, (o) => o.subtotal))),
  // F10: Ordenes con cupon / ordenes totales
  F10: (ctx) => {
    const withCoupon = countWhere(ctx.orders, (o) => o.couponId !== null);
    return percent(pct(withCoupon, ctx.orders.length));
  },
  // F11: SUM(amount) GROUP BY method
  F11: (ctx) => currency(round2(sum(settledPayments(ctx), (p) => p.amount))),
  // F12: Pagos cobrados / total de intentos (%)
  F12: (ctx) => percent(pct(settledPayments(ctx).length, ctx.payments.length)),
  // F13: Pagos REJECTED / total de intentos (%)
  F13: (ctx) => percent(pct(countWhere(ctx.payments, (p) => p.status === 'REJECTED'), ctx.payments.length)),
  // F14: SUM(refunded_amount); reembolsos / ingresos brutos
  F14: (ctx) => {
    const gross = sum(settledPayments(ctx), (p) => p.amount);
    const refunds = sum(settledPayments(ctx), (p) => p.refundedAmount);
    return percent(pct(refunds, gross));
  },
  // F15: SUM(total) de ordenes COMPLETED cuyo cobro neto no cubre el total
  F15: (ctx) => {
    const unpaid = ctx.orders.filter(
      (o) => o.status === 'COMPLETED' && orderPaidAmount(ctx, o.id) < o.total - 0.01,
    );
    return currency(round2(sum(unpaid, (o) => o.total)));
  },
  // F16: AVG(paid_at - orders.completed_at) del cobro que salda la orden
  F16: (ctx) => {
    const gaps: number[] = [];
    for (const order of ctx.orders) {
      const completedAt = order.completedAt;
      if (order.status !== 'COMPLETED' || !completedAt) continue;
      // Solo el cobro de cierre: los anticipos quedan fuera porque F16
      // mide la friccion de cobro posterior a la entrega.
      const settlement = (ctx.index.paymentsByOrderId.get(order.id) ?? []).find(
        (p) =>
          (p.status === 'APPROVED' || p.status === 'REFUNDED') && p.paidAt && p.paidAt >= completedAt,
      );
      if (!settlement?.paidAt) continue;
      gaps.push((new Date(settlement.paidAt).getTime() - new Date(completedAt).getTime()) / 60000);
    }
    return minutes(avg(gaps));
  },
  // F17: Ingresos de parqueo / numero de espacios (por dia)
  F17: (ctx) => {
    const parkingRevenue = sum(
      ctx.orders.flatMap((o) => o.items),
      (i) => {
        if (i.status === 'CANCELLED') return 0;
        return ctx.index.serviceById.get(i.serviceId)?.serviceType === 'PARKING' ? i.subtotal : 0;
      },
    );
    const days = Math.max(1, ordersPerDay(ctx).size);
    const capacity = ctx.spaces.length || 1;
    return currency(round2(parkingRevenue / days / capacity));
  },
  // F18: Ingresos / clientes activos del periodo
  F18: (ctx) => {
    const activeCustomers = new Set(
      ctx.orders.filter((o) => o.status !== 'CANCELLED').map((o) => o.userId),
    ).size;
    const revenue = sum(settledPayments(ctx), (p) => p.amount);
    return currency(round2(safeDiv(revenue, activeCustomers) ?? 0));
  },
  // F19: SUM(amount) GROUP BY branch
  F19: (ctx) => currency(round2(sum(settledPayments(ctx), (p) => p.amount))),
  // F20: SUM(subtotal) GROUP BY vehicle_type
  F20: (ctx) => currency(round2(sum(ctx.orders, (o) => o.subtotal))),
  // F21: SUM(orders.tax)
  F21: (ctx) => currency(round2(sum(ctx.orders, (o) => o.tax))),

  /* --------------------------- B. Ordenes (14) --------------------------- */
  // O01: COUNT(orders)
  O01: (ctx) => count(ctx.orders.length),
  // O02: COUNT(orders WHERE status = 'COMPLETED')
  O02: (ctx) => count(countWhere(ctx.orders, (o) => o.status === 'COMPLETED')),
  // O03: COUNT(status IN PENDING, IN_PROGRESS) en tiempo real
  O03: (ctx) => count(countWhere(ctx.orders, (o) => o.status === 'PENDING' || o.status === 'IN_PROGRESS')),
  // O04: CANCELLED / creadas (%)
  O04: (ctx) => percent(pct(countWhere(ctx.orders, (o) => o.status === 'CANCELLED'), ctx.orders.length)),
  // O05: COUNT GROUP BY cancel_reason.
  // El escalar es la fracción de cancelaciones con un motivo registrado.
  O05: (ctx) => {
    const cancelled = countWhere(ctx.orders, (o) => o.status === 'CANCELLED');
    const withReason = countWhere(ctx.orders, (o) => o.cancelReason !== null);
    return percent(pct(withReason, cancelled));
  },
  // O06: AVG(completed_at - created_at)
  O06: (ctx) => {
    const durations = ctx.orders
      .filter((o) => o.status === 'COMPLETED' && o.completedAt)
      .map((o) => (new Date(o.completedAt as string).getTime() - new Date(o.createdAt).getTime()) / 60000);
    return minutes(avg(durations));
  },
  // O07: AVG(created_at -> primera vez en IN_PROGRESS)
  //
  // El registro solo guarda transiciones (el insert de la orden no emite un
  // evento PENDING), asi que el "inicio" es orders.created_at y no un evento.
  O07: (ctx) => {
    const byOrder = new Map<string, typeof ctx.dataset.orderStatusHistory>();
    for (const event of ctx.dataset.orderStatusHistory) {
      if (!ctx.orders.some((o) => o.id === event.orderId)) continue;
      const list = byOrder.get(event.orderId);
      if (list) list.push(event);
      else byOrder.set(event.orderId, [event]);
    }
    const waits: number[] = [];
    for (const order of ctx.orders) {
      const started = (byOrder.get(order.id) ?? []).find((e) => e.toStatus === 'IN_PROGRESS');
      if (!started) continue;
      waits.push((new Date(started.changedAt).getTime() - new Date(order.createdAt).getTime()) / 60000);
    }
    return minutes(avg(waits));
  },
  // O08: COUNT(order_items) / COUNT(orders)
  O08: (ctx) => {
    const items = sum(ctx.orders, (o) => o.items.length);
    return ratio(round2(safeDiv(items, ctx.orders.length) ?? 0));
  },
  // O09: Ordenes con 2 o mas servicios / ordenes totales (%)
  O09: (ctx) => percent(pct(countWhere(ctx.orders, (o) => o.items.length >= 2), ctx.orders.length)),
  // O10: COUNT GROUP BY hora de created_at
  O10: (ctx) => count(ctx.orders.length),
  // O11: COUNT GROUP BY dia de la semana
  O11: (ctx) => count(ctx.orders.length),
  // O12: COUNT GROUP BY source
  O12: (ctx) => count(ctx.orders.length),
  // O13: COUNT(order_items) GROUP BY service (Top N)
  O13: (ctx) => count(sum(ctx.orders, (o) => o.items.length)),
  // O14: order_items CANCELLED / total por servicio
  O14: (ctx) => {
    const items = ctx.orders.flatMap((o) => o.items);
    return percent(pct(countWhere(items, (i) => i.status === 'CANCELLED'), items.length));
  },

  /* -------------------- C. Ocupacion y parqueo (16) ---------------------- */
  // P01: OCCUPIED / total de espacios no en MAINTENANCE (%)
  P01: (ctx) => {
    const operational = ctx.spaces.filter((s) => s.status !== 'MAINTENANCE');
    const occupied = countWhere(operational, (s) => s.status === 'OCCUPIED');
    return percent(pct(occupied, operational.length));
  },
  // P02: AVG de ocupacion muestreada por hora
  P02: (ctx) => avgPctOccupancy(ctx),
  // P03: MAX de vehiculos simultaneos
  P03: (ctx) => count(peakConcurrency(ctx)),
  // P04: OCCUPIED / total GROUP BY zone, floor
  P04: (ctx) => {
    const operational = ctx.spaces.filter((s) => s.status !== 'MAINTENANCE');
    return percent(pct(countWhere(operational, (s) => s.status === 'OCCUPIED'), operational.length));
  },
  // P05: COUNT(status = 'AVAILABLE')
  P05: (ctx) => count(countWhere(ctx.spaces, (s) => s.status === 'AVAILABLE')),
  // P06: COUNT(MAINTENANCE) / total (%)
  P06: (ctx) => percent(pct(countWhere(ctx.spaces, (s) => s.status === 'MAINTENANCE'), ctx.spaces.length)),
  // P07: COUNT(RESERVED) / total (%)
  P07: (ctx) => percent(pct(countWhere(ctx.spaces, (s) => s.status === 'RESERVED'), ctx.spaces.length)),
  // P08: Operaciones de parqueo / espacios, por dia
  P08: (ctx) => {
    const days = Math.max(1, new Set(ctx.operations.map((o) => o.entryAt?.slice(0, 10))).size);
    return ratio(round2((safeDiv(ctx.operations.length, days) ?? 0) / Math.max(1, ctx.spaces.length)));
  },
  // P09: AVG(exit_at - entry_at)
  P09: (ctx) => hours(avg(ctx.operations.filter((o) => o.exitAt).map((o) => stayHours(o.entryAt, o.exitAt)))),
  // P10: P50 y P90 de (exit_at - entry_at)
  P10: (ctx) =>
    hours(
      round2(
        ((percentile(ctx.operations.filter((o) => o.exitAt).map((o) => stayHours(o.entryAt, o.exitAt)), 0.5) ?? 0) +
          (percentile(ctx.operations.filter((o) => o.exitAt).map((o) => stayHours(o.entryAt, o.exitAt)), 0.9) ?? 0)) /
          2,
      ),
    ),
  // P11: COUNT entry_at y exit_at por hora
  P11: (ctx) => count(ctx.operations.filter((o) => o.entryAt).length),
  // P12: Horas ocupadas VIP / horas disponibles VIP
  P12: (ctx) => {
    const vipIds = new Set(ctx.spaces.filter((s) => s.spaceType === 'VIP').map((s) => s.id));
    if (vipIds.size === 0) return percent(null);
    const occupiedHours = sum(
      ctx.operations.filter((o) => o.parkingSpaceId && vipIds.has(o.parkingSpaceId) && o.exitAt),
      (o) => stayHours(o.entryAt, o.exitAt),
    );
    const days = Math.max(1, new Set(ctx.operations.map((o) => o.entryAt?.slice(0, 10))).size);
    const availableHours = vipIds.size * days * 24;
    return percent(pct(round2(occupiedHours), availableHours));
  },
  // P13: Horas AVAILABLE por espacio
  P13: (ctx) => {
    const days = Math.max(1, new Set(ctx.operations.map((o) => o.entryAt?.slice(0, 10))).size);
    const openHours = days * 20; // 06:00 - 02:00
    const busyHours = sum(
      ctx.operations.map((o) => (o.exitAt ? stayHours(o.entryAt, o.exitAt) : 0)),
      (v) => v,
    );
    const capacity = ctx.spaces.length * openHours;
    return hours(round2(safeDiv(capacity - busyHours, ctx.spaces.length) ?? 0));
  },
  // P14: COUNT(operaciones) GROUP BY parking_space
  P14: (ctx) => {
    const usage = new Map<string, number>();
    for (const op of ctx.operations) {
      if (op.parkingSpaceId) usage.set(op.parkingSpaceId, (usage.get(op.parkingSpaceId) ?? 0) + 1);
    }
    const values = [...usage.values()];
    return count(values.length ? Math.max(...values) : 0);
  },
  // P15: COUNT(exit_at IS NULL AND entry_at < now - N horas)
  P15: (ctx) => {
    const cutoff = Date.now() - 24 * 3600000;
    return count(
      countWhere(
        ctx.operations,
        (o) => o.exitAt === null && o.entryAt !== null && new Date(o.entryAt).getTime() < cutoff,
      ),
    );
  },
  // P16: Operaciones GROUP BY space_type
  P16: (ctx) => {
    const byType = new Map<string, number>();
    for (const op of ctx.operations) {
      const space = op.parkingSpaceId ? ctx.index.spaceById.get(op.parkingSpaceId) : undefined;
      if (!space) continue;
      byType.set(space.spaceType, (byType.get(space.spaceType) ?? 0) + 1);
    }
    return count(byType.size);
  },

  /* ------------------------ D. Valet y entrega (8) ------------------------ */
  // V01: AVG(parked_at - entry_at)
  V01: (ctx) => minutes(avg(ctx.operations.filter((o) => o.parkedAt).map((o) => minutesDiff(o.entryAt, o.parkedAt)))),
  // V02: AVG(delivered - exit_requested_at)
  V02: (ctx) => minutes(avg(ctx.operations.filter((o) => o.exitRequestedAt && o.exitAt).map((o) => minutesDiff(o.exitRequestedAt, o.exitAt)))),
  // V03: AVG(ready_at - exit_requested_at)
  V03: (ctx) => minutes(avg(ctx.operations.filter((o) => o.readyAt && o.exitRequestedAt).map((o) => minutesDiff(o.exitRequestedAt, o.readyAt)))),
  // V04: Entregas dentro del tiempo objetivo / total (%)
  V04: (ctx) => {
    const slaMinutes = 15;
    const delivered = ctx.operations.filter((o) => o.exitRequestedAt && o.exitAt);
    const onTime = countWhere(
      delivered,
      (o) => (minutesDiff(o.exitRequestedAt, o.exitAt) ?? Infinity) <= slaMinutes,
    );
    return percent(pct(onTime, delivered.length));
  },
  // V05: COUNT(DELIVERED) por hora
  V05: (ctx) => count(countWhere(ctx.operations, (o) => o.status === 'DELIVERED' || o.status === 'COMPLETED')),
  // V06: CANCELLED / total (%)
  V06: (ctx) => percent(pct(countWhere(ctx.operations, (o) => o.status === 'CANCELLED'), ctx.operations.length)),
  // V07: COUNT GROUP BY status en tiempo real
  V07: (ctx) => count(ctx.operations.length),
  // V08: MAX(EXIT_REQUESTED a la vez)
  V08: (ctx) => count(peakConcurrency(ctx)),

  /* ---------------------------- E. Personal (13) -------------------------- */
  // S01: COUNT(assignments COMPLETED) GROUP BY staff_id
  S01: (ctx) => {
    const completed = ctx.assignments.filter((a) => a.status === 'COMPLETED');
    return count(new Set(completed.map((a) => a.staffId)).size);
  },
  // S02: AVG(accepted_at - assigned_at)
  S02: (ctx) => minutes(avg(ctx.assignments.filter((a) => a.acceptedAt).map((a) => minutesDiff(a.assignedAt, a.acceptedAt)))),
  // S03: AVG(started_at - accepted_at)
  S03: (ctx) => minutes(avg(ctx.assignments.filter((a) => a.startedAt).map((a) => minutesDiff(a.acceptedAt, a.startedAt)))),
  // S04: AVG(finished_at - started_at)
  S04: (ctx) => minutes(avg(ctx.assignments.filter((a) => a.finishedAt).map((a) => minutesDiff(a.startedAt, a.finishedAt)))),
  // S05: ACCEPTED / ASSIGNED (%)
  S05: (ctx) => {
    const reachedAssigned = ctx.assignments.filter((a) => a.acceptedAt !== null || a.rejectReason !== null);
    return percent(pct(countWhere(reachedAssigned, (a) => a.acceptedAt !== null), reachedAssigned.length));
  },
  // S06: CANCELLED / ASSIGNED (%)
  S06: (ctx) => percent(pct(countWhere(ctx.assignments, (a) => a.status === 'CANCELLED'), ctx.assignments.length)),
  // S07: Servicios completados / horas trabajadas
  S07: (ctx) => {
    const completed = ctx.assignments.filter((a) => a.status === 'COMPLETED' && a.finishedAt && a.startedAt);
    const workedHours = sum(completed, (a) => (minutesDiff(a.startedAt, a.finishedAt) ?? 0) / 60);
    return ratio(round2(safeDiv(completed.length, workedHours) ?? 0));
  },
  // S08: COUNT(ASSIGNED, ACCEPTED, IN_PROGRESS) por empleado
  S08: (ctx) => count(countWhere(ctx.assignments, (a) => a.status === 'ASSIGNED' || a.status === 'ACCEPTED' || a.status === 'IN_PROGRESS')),
  // S09: SUM(order_items.subtotal) de sus asignaciones
  S09: (ctx) =>
    currency(
      round2(
        sum(
          ctx.orders.flatMap((o) => o.items),
          (item) => {
            const order = ctx.index.orderById.get(item.orderId);
            return order && order.status === 'COMPLETED' ? item.subtotal : 0;
          },
        ),
      ),
    ),
  // S10: AVG(ratings.score) GROUP BY staff_id
  S10: (ctx) => score(avg(ratingsOf(ctx).map((r) => r.score))),
  // S11: Reclamos asociados / servicios completados
  S11: (ctx) => {
    const completedAssignments = countWhere(ctx.assignments, (a) => a.status === 'COMPLETED');
    return percent(pct(claimsOf(ctx).length, completedAssignments));
  },
  // S12: AVG(assigned_at - order_items.created_at)
  S12: (ctx) => {
    const gaps: number[] = [];
    for (const assignment of ctx.assignments) {
      if (!assignment.assignedAt) continue;
      const order = ctx.index.orderById.get(assignment.orderId);
      if (!order) continue;
      gaps.push((new Date(assignment.assignedAt).getTime() - new Date(order.createdAt).getTime()) / 60000);
    }
    return minutes(avg(gaps));
  },
  // S13: Score compuesto: velocidad, calificacion, volumen
  S13: (ctx) => {
    const ratings = ratingsOf(ctx);
    if (ratings.length === 0) return score(null);
    const meanScore = avg(ratings.map((r) => r.score)) ?? 0;
    const topScore = Math.max(...ratings.map((r) => r.score), 5);
    return score(round2((meanScore / topScore) * 5));
  },

  /* --------------------- F. Clientes y vehiculos (15) -------------------- */
  // C01: COUNT(customers) con created_at en el periodo
  C01: (ctx) =>
    count(
      countWhere(
        ctx.dataset.customers,
        (c) => c.createdAt >= ctx.range.from && c.createdAt < ctx.range.to,
      ),
    ),
  // C02: Clientes con al menos 1 orden en 30 dias
  C02: (ctx) => count(new Set(ctx.orders.filter((o) => o.status !== 'CANCELLED').map((o) => o.userId)).size),
  // C03: Clientes con 2 o mas ordenes / clientes con alguna orden (%)
  C03: (ctx) => {
    const counts = new Map<string, number>();
    for (const order of ctx.orders) {
      if (order.status === 'CANCELLED') continue;
      counts.set(order.userId, (counts.get(order.userId) ?? 0) + 1);
    }
    const recurring = countWhere([...counts.values()], (n) => n >= 2);
    return percent(pct(recurring, counts.size));
  },
  // C04: Ordenes por cliente activo
  C04: (ctx) => {
    const active = new Set(ctx.orders.map((o) => o.userId)).size || 1;
    return ratio(round2(ctx.orders.length / active));
  },
  // C05: Retencion de clientes activos: % de los activos en el periodo anterior
  //      que vuelven a pedir en el actual
  C05: (ctx) => {
    const previousActive = new Set(
      ctx.previousOrders.filter((o) => o.status !== 'CANCELLED').map((o) => o.userId),
    );
    const currentActive = new Set(
      ctx.orders.filter((o) => o.status !== 'CANCELLED').map((o) => o.userId),
    );
    const retained = [...previousActive].filter((id) => currentActive.has(id)).length;
    return percent(pct(retained, previousActive.size));
  },
  // C06: Churn: activos antes y sin ordenes en este periodo
  C06: (ctx) => {
    const previousActive = new Set(
      ctx.previousOrders.filter((o) => o.status !== 'CANCELLED').map((o) => o.userId),
    );
    const currentActive = new Set(
      ctx.orders.filter((o) => o.status !== 'CANCELLED').map((o) => o.userId),
    );
    const churned = [...previousActive].filter((id) => !currentActive.has(id)).length;
    return percent(pct(churned, previousActive.size));
  },
  // C07: SUM(total) historico por cliente
  C07: (ctx) => {
    const totals = new Map<string, number>();
    for (const order of ctx.orders) {
      if (order.status !== 'COMPLETED') continue;
      totals.set(order.userId, (totals.get(order.userId) ?? 0) + order.total);
    }
    return currency(round2(median([...totals.values()]) ?? 0));
  },
  // C08: AVG(dias entre ordenes consecutivas)
  C08: (ctx) => {
    const byCustomer = new Map<string, string[]>();
    for (const order of ctx.orders) {
      const list = byCustomer.get(order.userId);
      if (list) list.push(order.createdAt);
      else byCustomer.set(order.userId, [order.createdAt]);
    }
    const gaps: number[] = [];
    for (const [, dates] of byCustomer) {
      dates.sort();
      for (let i = 1; i < dates.length; i += 1) {
        gaps.push(daysBetween(dates[i - 1] as string, dates[i] as string));
      }
    }
    return hours(round2((avg(gaps) ?? 0) * 24));
  },
  // C09: Clientes con mayor gasto (Pareto 80/20)
  C09: (ctx) => {
    const totals = new Map<string, number>();
    for (const order of ctx.orders) {
      if (order.status !== 'COMPLETED') continue;
      totals.set(order.userId, (totals.get(order.userId) ?? 0) + order.total);
    }
    const sorted = [...totals.entries()].sort((a, b) => b[1] - a[1]);
    const total = sorted.reduce((a, [, v]) => a + v, 0);
    let acc = 0;
    let count80 = 0;
    for (const [, value] of sorted) {
      acc += value;
      count80 += 1;
      if (acc >= total * 0.8) break;
    }
    return count(count80);
  },
  // C10: COUNT(vehicles) / clientes
  C10: (ctx) => {
    const customers = new Set(ctx.orders.map((o) => o.userId)).size || 1;
    return ratio(round2(ctx.dataset.vehicles.length / customers));
  },
  // C11: COUNT GROUP BY vehicle_type
  C11: (ctx) => count(new Set(ctx.dataset.vehicles.map((v) => v.vehicleType)).size),
  // C12: COUNT GROUP BY brand, model
  C12: (ctx) => count(new Set(ctx.dataset.vehicles.map((v) => `${v.brand} ${v.model}`)).size),
  // C13: Registrados sin ninguna orden (%)
  C13: (ctx) => {
    const withOrders = new Set(ctx.orders.map((o) => o.userId));
    const clients = ctx.dataset.customers;
    return percent(pct(clients.length - withOrders.size, clients.length));
  },
  // C14: Nuevo / ocasional / frecuente / VIP
  C14: (ctx) => {
    const totals = new Map<string, number>();
    const counts = new Map<string, number>();
    for (const order of ctx.orders) {
      if (order.status !== 'COMPLETED') continue;
      totals.set(order.userId, (totals.get(order.userId) ?? 0) + order.total);
      counts.set(order.userId, (counts.get(order.userId) ?? 0) + 1);
    }
    const allTotals = [...totals.values()];
    const vipThreshold = percentile(allTotals, 0.9) ?? 0;
    let vip = 0;
    let frequent = 0;
    let occasional = 0;
    let nuevo = 0;
    for (const [id, total] of totals) {
      const n = counts.get(id) ?? 0;
      if (total >= vipThreshold && n >= 3) vip += 1;
      else if (n >= 3) frequent += 1;
      else if (n >= 2) occasional += 1;
      else nuevo += 1;
    }
    return count(vip + frequent + occasional + nuevo);
  },
  // C15: AVG(year actual - vehicles.year)
  C15: (ctx) => {
    const currentYear = new Date().getFullYear();
    return ratio(round2(avg(ctx.dataset.vehicles.map((v) => currentYear - v.year)) ?? 0));
  },

  /* --------------------- G. Inspecciones y danos (12) --------------------- */
  // I01: Ordenes con inspeccion ENTRY y EXIT / ordenes completadas (%)
  I01: (ctx) => {
    const completed = ctx.orders.filter((o) => o.status === 'COMPLETED');
    const covered = countWhere(completed, (o) => {
      const list = ctx.index.inspectionsByOrderId.get(o.id) ?? [];
      return list.some((i) => i.inspectionType === 'ENTRY') && list.some((i) => i.inspectionType === 'EXIT');
    });
    return percent(pct(covered, completed.length));
  },
  // I02: Inspecciones con 6 o mas photo_type distintos / total (%)
  I02: (ctx) => {
    const inspections = ctx.dataset.inspections.filter((i) => ctx.orders.some((o) => o.id === i.orderId));
    const complete = countWhere(inspections, (i) => {
      const types = new Set(i.photos.map((p) => p.photoType));
      return REQUIRED_PHOTO_TYPES.every((r) => types.has(r));
    });
    return percent(pct(complete, inspections.length));
  },
  // I03: COUNT(photos) / COUNT(inspections)
  I03: (ctx) => {
    const inspections = ctx.dataset.inspections.filter((i) => ctx.orders.some((o) => o.id === i.orderId));
    const photos = sum(inspections, (i) => i.photos.length);
    return ratio(round2(safeDiv(photos, inspections.length) ?? 0));
  },
  // I04: Inspecciones con has_damage / total (%)
  I04: (ctx) => {
    const inspections = ctx.dataset.inspections.filter((i) => ctx.orders.some((o) => o.id === i.orderId));
    return percent(pct(countWhere(inspections, (i) => i.hasDamage), inspections.length));
  },
  // I05: Ordenes con EXIT.has_damage y ENTRY sin dano / ordenes
  I05: (ctx) => {
    const withBoth = countWhere(ctx.orders, (o) => {
      const list = ctx.index.inspectionsByOrderId.get(o.id) ?? [];
      const entry = list.find((i) => i.inspectionType === 'ENTRY');
      const exit = list.find((i) => i.inspectionType === 'EXIT');
      return Boolean(entry && exit && !entry.hasDamage && exit.hasDamage);
    });
    return percent(pct(withBoth, ctx.orders.length));
  },
  // I06: COUNT(damage_claims) / ordenes * 1000
  I06: (ctx) =>
    ratio(round2((safeDiv(claimsOf(ctx).length, ctx.orders.length) ?? 0) * 1000)),
  // I07: SUM(damage_claims.paid_cost)
  I07: (ctx) => currency(round2(sum(claimsOf(ctx), (c) => c.paidCost ?? 0))),
  // I08: AVG(resolved_at - opened_at)
  I08: (ctx) => {
    const gaps = claimsOf(ctx)
      .filter((c) => c.resolvedAt)
      .map((c) => (new Date(c.resolvedAt as string).getTime() - new Date(c.openedAt).getTime()) / 86400000);
    return hours(round2((avg(gaps) ?? 0) * 24));
  },
  // I09: ENTRY.fuel_level - EXIT.fuel_level
  I09: (ctx) => {
    const deltas: number[] = [];
    for (const order of ctx.orders) {
      const list = ctx.index.inspectionsByOrderId.get(order.id) ?? [];
      const entry = list.find((i) => i.inspectionType === 'ENTRY');
      const exit = list.find((i) => i.inspectionType === 'EXIT');
      if (entry?.fuelLevel != null && exit?.fuelLevel != null) deltas.push(entry.fuelLevel - exit.fuelLevel);
    }
    return percent(round2(avg(deltas) ?? 0));
  },
  // I10: EXIT.mileage - ENTRY.mileage
  I10: (ctx) => {
    const deltas: number[] = [];
    for (const order of ctx.orders) {
      const list = ctx.index.inspectionsByOrderId.get(order.id) ?? [];
      const entry = list.find((i) => i.inspectionType === 'ENTRY');
      const exit = list.find((i) => i.inspectionType === 'EXIT');
      if (entry?.mileage != null && exit?.mileage != null) deltas.push(exit.mileage - entry.mileage);
    }
    return ratio(round2(avg(deltas) ?? 0));
  },
  // I11: Inspecciones firmadas / total (%)
  I11: (ctx) => {
    const inspections = ctx.dataset.inspections.filter((i) => ctx.orders.some((o) => o.id === i.orderId));
    return percent(pct(countWhere(inspections, (i) => i.customerSigned), inspections.length));
  },
  // I12: COUNT GROUP BY inspected_by
  I12: (ctx) => {
    const inspectors = new Set(
      ctx.dataset.inspections.filter((i) => ctx.orders.some((o) => o.id === i.orderId)).map((i) => i.inspectedBy),
    );
    inspectors.delete(null);
    return count(inspectors.size);
  },

  /* -------------------------- H. Satisfaccion (5) ------------------------- */
  // Q01: AVG(score) o % de calificaciones 4 y 5
  Q01: (ctx) => score(avg(ratingsOf(ctx).map((r) => r.score))),
  // Q02: NPS sobre la escala de 1-5 que recoge la app (el 0-10 no se captura):
  //      promotores (4-5) menos detractores (1-2), calificaciones del periodo.
  Q02: (ctx) => {
    const inRange = ratingsOf(ctx);
    if (inRange.length === 0) return percent(null);
    const promoters = countWhere(inRange, (r) => r.score >= 4);
    const detractors = countWhere(inRange, (r) => r.score <= 2);
    return percent(round1(((promoters - detractors) / inRange.length) * 100));
  },
  // Q03: Ordenes con calificacion / ordenes completadas (%)
  Q03: (ctx) => {
    const completed = ctx.orders.filter((o) => o.status === 'COMPLETED');
    const rated = countWhere(completed, (o) => (ctx.index.ratingsByOrderId.get(o.id) ?? []).length > 0);
    return percent(pct(rated, completed.length));
  },
  // Q04: AVG(score) GROUP BY service
  Q04: (ctx) => {
    const completed = ctx.orders.filter((o) => o.status === 'COMPLETED' && (ctx.index.ratingsByOrderId.get(o.id) ?? []).length > 0);
    return score(avg(completed.map((o) => (ctx.index.ratingsByOrderId.get(o.id) as { score: number }[])[0]?.score)));
  },
  // Q05: AVG(score) GROUP BY branch
  Q05: (ctx) => {
    const rated = ctx.orders.filter((o) => (ctx.index.ratingsByOrderId.get(o.id) ?? []).length > 0);
    return score(avg(rated.map((o) => (ctx.index.ratingsByOrderId.get(o.id) as { score: number }[])[0]?.score)));
  },

  /* ------------------- I. Calidad de datos y control (8) ------------------ */
  // D01: COUNT(COMPLETED sin cobro neto suficiente)
  D01: (ctx) =>
    count(
      countWhere(
        ctx.orders,
        (o) => o.status === 'COMPLETED' && orderPaidAmount(ctx, o.id) < o.total - 0.01,
      ),
    ),
  // D02: COUNT inconsistentes (pago cobrado sobre orden no completada)
  D02: (ctx) => {
    const paidOrderIds = new Set(settledPayments(ctx).map((p) => p.orderId));
    return count(
      countWhere(
        ctx.dataset.orders.filter((o) => paidOrderIds.has(o.id)),
        (o) => o.status !== 'COMPLETED',
      ),
    );
  },
  // D03: Ordenes completadas sin inspeccion de salida
  D03: (ctx) =>
    count(
      countWhere(ctx.orders, (o) => {
        if (o.status !== 'COMPLETED') return false;
        return !(ctx.index.inspectionsByOrderId.get(o.id) ?? []).some((i) => i.inspectionType === 'EXIT');
      }),
    ),
  // D04: Espacios con estado inconsistente
  D04: (ctx) => {
    const activeBySpace = new Map<string, number>();
    for (const op of ctx.dataset.parkingOperations) {
      if (!ACTIVE_OPERATION_STATUSES.includes(op.status) || !op.parkingSpaceId) continue;
      const order = ctx.index.orderById.get(op.orderId);
      if (!order || !inOrderScope(ctx, order.branchId)) continue;
      activeBySpace.set(op.parkingSpaceId, (activeBySpace.get(op.parkingSpaceId) ?? 0) + 1);
    }
    let inconsistent = 0;
    for (const space of ctx.spaces) {
      const activeCount = activeBySpace.get(space.id) ?? 0;
      if (space.status === 'OCCUPIED' && activeCount === 0) inconsistent += 1;
      if (space.status === 'AVAILABLE' && activeCount > 0) inconsistent += 1;
    }
    return count(inconsistent);
  },
  // D05: Ordenes donde total != subtotal - discount + tax
  D05: (ctx) =>
    count(
      countWhere(
        ctx.orders,
        (o) => Math.abs(round2(o.total - (o.subtotal - o.discount + o.tax))) > 0.01,
      ),
    ),
  // D06: Placas fuera de formato
  D06: (ctx) => count(countWhere(ctx.dataset.vehicles, (v) => !/^[A-Z0-9]{5,10}$/.test(v.plate))),
  // D07: Usuarios sin documento, email o telefono (%)
  D07: (ctx) => {
    const users = ctx.dataset.users;
    const incomplete = countWhere(
      users,
      (u) => !u.documentNumber || !u.email || !u.phone,
    );
    return percent(pct(incomplete, users.length));
  },
  // D08: Asignaciones atascadas en IN_PROGRESS sin finished_at
  D08: (ctx) => {
    const cutoff = Date.now() - 8 * 3600000;
    return count(
      countWhere(
        ctx.dataset.assignments,
        (a) => a.status === 'IN_PROGRESS' && a.startedAt !== null && new Date(a.startedAt).getTime() < cutoff,
      ),
    );
  },
};

/* -------------------------------------------------------------------------- */
/* Desgloses (KPIs "GROUP BY")                                                */
/* -------------------------------------------------------------------------- */

/** Redondea y ordena de mayor a menor, descartando grupos vacíos. */
function tidy(entries: KpiBreakdownEntry[]): KpiBreakdownEntry[] {
  return entries
    .map((e) => ({ ...e, value: round2(e.value) }))
    .filter((e) => e.value !== 0)
    .sort((a, b) => b.value - a.value);
}

/** Nombre legible de un usuario del dataset, con el id como respaldo. */
function staffName(ctx: KpiContext, id: string): string {
  const user = ctx.index.userById.get(id);
  if (!user) return id;
  return `${user.name} ${user.lastName}`.trim();
}

/** Ingreso por servicio, sumando `order_items.subtotal` no cancelados. */
function breakdownRevenueByService(ctx: KpiContext): KpiBreakdownEntry[] {
  const totals = new Map<string, number>();
  for (const order of ctx.orders) {
    for (const item of order.items) {
      if (item.status === 'CANCELLED') continue;
      totals.set(item.serviceId, (totals.get(item.serviceId) ?? 0) + item.subtotal);
    }
  }
  return tidy(
    [...totals.entries()].map(([serviceId, value]) => ({
      label: ctx.index.serviceById.get(serviceId)?.name ?? serviceId,
      value,
      unit: 'CURRENCY' as KpiUnit,
    })),
  );
}

export const COMPUTE_BREAKDOWN: Record<string, BreakdownFn> = {
  // F03: SUM(order_items.subtotal) GROUP BY service
  F03: (ctx) => breakdownRevenueByService(ctx),
  // F04: cuota de cada servicio sobre el ingreso total (%)
  F04: (ctx) => {
    const groups = breakdownRevenueByService(ctx);
    const total = sum(groups, (g) => g.value);
    return tidy(
      groups.map((g) => ({ label: g.label, value: pct(g.value, total) ?? 0, unit: 'PERCENT' as KpiUnit })),
    );
  },
  // F06: SUM(payments.amount) por día de paid_at
  F06: (ctx) => {
    const byDay = new Map<string, number>();
    for (const payment of settledPayments(ctx)) {
      if (!payment.paidAt) continue;
      const day = payment.paidAt.slice(0, 10);
      byDay.set(day, (byDay.get(day) ?? 0) + payment.amount);
    }
    return tidy(
      [...byDay.entries()].map(([day, value]) => ({ label: day, value, unit: 'CURRENCY' as KpiUnit })),
    ).sort((a, b) => a.label.localeCompare(b.label));
  },
  // F11: SUM(amount) GROUP BY method
  F11: (ctx) => {
    const totals = new Map<string, number>();
    for (const payment of settledPayments(ctx)) {
      totals.set(payment.method, (totals.get(payment.method) ?? 0) + payment.amount);
    }
    return tidy(
      [...totals.entries()].map(([method, value]) => ({ label: method, value, unit: 'CURRENCY' as KpiUnit })),
    );
  },
  // F19: SUM(amount) GROUP BY branch
  F19: (ctx) => {
    const totals = new Map<string, number>();
    for (const payment of settledPayments(ctx)) {
      const order = ctx.index.orderById.get(payment.orderId);
      const code = order ? ctx.index.branchById.get(order.branchId)?.code : undefined;
      if (!code) continue;
      totals.set(code, (totals.get(code) ?? 0) + payment.amount);
    }
    return tidy(
      [...totals.entries()].map(([label, value]) => ({ label, value, unit: 'CURRENCY' as KpiUnit })),
    );
  },
  // F20: SUM(subtotal) GROUP BY vehicle_type
  F20: (ctx) => {
    const totals = new Map<string, number>();
    for (const order of ctx.orders) {
      const vehicle = ctx.index.vehicleById.get(order.vehicleId);
      const type = vehicle?.vehicleType ?? 'OTRO';
      for (const item of order.items) {
        if (item.status === 'CANCELLED') continue;
        totals.set(type, (totals.get(type) ?? 0) + item.subtotal);
      }
    }
    return tidy(
      [...totals.entries()].map(([label, value]) => ({ label, value, unit: 'CURRENCY' as KpiUnit })),
    );
  },
  // O05: COUNT GROUP BY cancel_reason
  O05: (ctx) => {
    const totals = new Map<string, number>();
    for (const order of ctx.orders) {
      if (order.status !== 'CANCELLED') continue;
      const reason = order.cancelReason ?? 'sin motivo';
      totals.set(reason, (totals.get(reason) ?? 0) + 1);
    }
    return tidy(
      [...totals.entries()].map(([label, value]) => ({ label, value, unit: 'COUNT' as KpiUnit })),
    );
  },
  // O10: COUNT GROUP BY hora de created_at
  O10: (ctx) => {
    const buckets = new Array<number>(24).fill(0);
    for (const order of ctx.orders) {
      const hour = new Date(order.createdAt).getHours();
      buckets[hour] = (buckets[hour] ?? 0) + 1;
    }
    return buckets
      .map((value, hour) => ({ label: `${String(hour).padStart(2, '0')}h`, value, unit: 'COUNT' as KpiUnit }))
      .filter((e) => e.value > 0);
  },
  // O11: COUNT GROUP BY día de la semana
  O11: (ctx) => {
    const names = ['dom', 'lun', 'mar', 'mie', 'jue', 'vie', 'sab'];
    const buckets = new Array<number>(7).fill(0);
    for (const order of ctx.orders) {
      const day = new Date(order.createdAt).getDay();
      buckets[day] = (buckets[day] ?? 0) + 1;
    }
    return buckets.map((value, day) => ({ label: names[day] ?? String(day), value, unit: 'COUNT' as KpiUnit }));
  },
  // O12: COUNT GROUP BY source
  O12: (ctx) => {
    const totals = new Map<string, number>();
    for (const order of ctx.orders) {
      totals.set(order.source, (totals.get(order.source) ?? 0) + 1);
    }
    return tidy(
      [...totals.entries()].map(([label, value]) => ({ label, value, unit: 'COUNT' as KpiUnit })),
    );
  },
  // O13: COUNT(order_items) GROUP BY service (Top N)
  O13: (ctx) => {
    const totals = new Map<string, number>();
    for (const order of ctx.orders) {
      for (const item of order.items) {
        if (item.status === 'CANCELLED') continue;
        const name = ctx.index.serviceById.get(item.serviceId)?.name ?? item.serviceId;
        totals.set(name, (totals.get(name) ?? 0) + item.quantity);
      }
    }
    return tidy(
      [...totals.entries()].map(([label, value]) => ({ label, value, unit: 'COUNT' as KpiUnit })),
    );
  },
  // P04: OCCUPIED / total GROUP BY zone
  P04: (ctx) => {
    const operational = ctx.spaces.filter((s) => s.status !== 'MAINTENANCE');
    const byZone = new Map<string, { total: number; occupied: number }>();
    for (const space of operational) {
      const entry = byZone.get(space.zone) ?? { total: 0, occupied: 0 };
      entry.total += 1;
      if (space.status === 'OCCUPIED') entry.occupied += 1;
      byZone.set(space.zone, entry);
    }
    return tidy(
      [...byZone.entries()].map(([label, e]) => ({
        label,
        value: pct(e.occupied, e.total) ?? 0,
        unit: 'PERCENT' as KpiUnit,
      })),
    );
  },
  // P11: COUNT entry_at y exit_at por hora
  P11: (ctx) => {
    const entries = new Array<number>(24).fill(0);
    const exits = new Array<number>(24).fill(0);
    for (const op of ctx.operations) {
      if (op.entryAt) {
        const h = new Date(op.entryAt).getHours();
        entries[h] = (entries[h] ?? 0) + 1;
      }
      if (op.exitAt) {
        const h = new Date(op.exitAt).getHours();
        exits[h] = (exits[h] ?? 0) + 1;
      }
    }
    const out: KpiBreakdownEntry[] = [];
    for (let h = 0; h < 24; h += 1) {
      if ((entries[h] ?? 0) > 0) out.push({ label: `${String(h).padStart(2, '0')}h entrada`, value: entries[h] ?? 0, unit: 'COUNT' });
      if ((exits[h] ?? 0) > 0) out.push({ label: `${String(h).padStart(2, '0')}h salida`, value: exits[h] ?? 0, unit: 'COUNT' });
    }
    return out;
  },
  // P14: COUNT(operaciones) GROUP BY parking_space
  P14: (ctx) => {
    const totals = new Map<string, number>();
    for (const op of ctx.operations) {
      if (!op.parkingSpaceId) continue;
      const code = ctx.index.spaceById.get(op.parkingSpaceId)?.code ?? op.parkingSpaceId;
      totals.set(code, (totals.get(code) ?? 0) + 1);
    }
    return tidy(
      [...totals.entries()].map(([label, value]) => ({ label, value, unit: 'COUNT' as KpiUnit })),
    );
  },
  // P16: Operaciones GROUP BY space_type
  P16: (ctx) => {
    const totals = new Map<string, number>();
    for (const op of ctx.operations) {
      const type = op.parkingSpaceId
        ? ctx.index.spaceById.get(op.parkingSpaceId)?.spaceType
        : undefined;
      if (!type) continue;
      totals.set(type, (totals.get(type) ?? 0) + 1);
    }
    return tidy(
      [...totals.entries()].map(([label, value]) => ({ label, value, unit: 'COUNT' as KpiUnit })),
    );
  },
  // V05: COUNT(DELIVERED) por hora
  V05: (ctx) => {
    const buckets = new Array<number>(24).fill(0);
    for (const op of ctx.operations) {
      if (op.status !== 'DELIVERED' && op.status !== 'COMPLETED') continue;
      if (!op.exitAt) continue;
      const h = new Date(op.exitAt).getHours();
      buckets[h] = (buckets[h] ?? 0) + 1;
    }
    return buckets
      .map((value, hour) => ({ label: `${String(hour).padStart(2, '0')}h`, value, unit: 'COUNT' as KpiUnit }))
      .filter((e) => e.value > 0);
  },
  // V07: COUNT GROUP BY status en tiempo real
  V07: (ctx) => {
    const totals = new Map<string, number>();
    for (const op of ctx.operations) {
      if (!ACTIVE_OPERATION_STATUSES.includes(op.status) && op.status !== 'DELIVERED') continue;
      totals.set(op.status, (totals.get(op.status) ?? 0) + 1);
    }
    return tidy(
      [...totals.entries()].map(([label, value]) => ({
        label: label.replace(/_/g, ' ').toLowerCase(),
        value,
        unit: 'COUNT' as KpiUnit,
      })),
    );
  },
  // S01: COUNT(assignments COMPLETED) GROUP BY staff_id
  S01: (ctx) => {
    const totals = new Map<string, number>();
    for (const a of ctx.assignments) {
      if (a.status !== 'COMPLETED') continue;
      totals.set(a.staffId, (totals.get(a.staffId) ?? 0) + 1);
    }
    return tidy(
      [...totals.entries()].map(([staffId, value]) => ({
        label: staffName(ctx, staffId),
        value,
        unit: 'COUNT' as KpiUnit,
      })),
    );
  },
  // S08: carga actual por empleado
  S08: (ctx) => {
    const totals = new Map<string, number>();
    for (const a of ctx.assignments) {
      if (a.status !== 'ASSIGNED' && a.status !== 'ACCEPTED' && a.status !== 'IN_PROGRESS') continue;
      totals.set(a.staffId, (totals.get(a.staffId) ?? 0) + 1);
    }
    return tidy(
      [...totals.entries()].map(([staffId, value]) => ({
        label: staffName(ctx, staffId),
        value,
        unit: 'COUNT' as KpiUnit,
      })),
    );
  },
  // C11: COUNT GROUP BY vehicle_type
  C11: (ctx) => {
    const totals = new Map<string, number>();
    for (const v of ctx.dataset.vehicles) {
      totals.set(v.vehicleType, (totals.get(v.vehicleType) ?? 0) + 1);
    }
    return tidy(
      [...totals.entries()].map(([label, value]) => ({ label, value, unit: 'COUNT' as KpiUnit })),
    );
  },
  // C12: COUNT GROUP BY brand, model
  C12: (ctx) => {
    const totals = new Map<string, number>();
    for (const v of ctx.dataset.vehicles) {
      const key = `${v.brand} ${v.model}`;
      totals.set(key, (totals.get(key) ?? 0) + 1);
    }
    return tidy(
      [...totals.entries()].map(([label, value]) => ({ label, value, unit: 'COUNT' as KpiUnit })),
    );
  },
  // I12: COUNT GROUP BY inspected_by
  I12: (ctx) => {
    const totals = new Map<string, number>();
    for (const insp of ctx.dataset.inspections) {
      if (!ctx.orders.some((o) => o.id === insp.orderId)) continue;
      if (!insp.inspectedBy) continue;
      totals.set(insp.inspectedBy, (totals.get(insp.inspectedBy) ?? 0) + 1);
    }
    return tidy(
      [...totals.entries()].map(([staffId, value]) => ({
        label: staffName(ctx, staffId),
        value,
        unit: 'COUNT' as KpiUnit,
      })),
    );
  },
  // Q04: AVG(score) GROUP BY service
  Q04: (ctx) => {
    const byService = new Map<string, number[]>();
    for (const order of ctx.orders) {
      const ratings = ctx.index.ratingsByOrderId.get(order.id) ?? [];
      for (const rating of ratings) {
        for (const item of order.items) {
          const name = ctx.index.serviceById.get(item.serviceId)?.name ?? item.serviceId;
          const list = byService.get(name) ?? [];
          list.push(rating.score);
          byService.set(name, list);
        }
      }
    }
    return tidy(
      [...byService.entries()].map(([label, scores]) => ({
        label,
        value: avg(scores) ?? 0,
        unit: 'SCORE' as KpiUnit,
      })),
    ).sort((a, b) => b.value - a.value);
  },
  // Q05: AVG(score) GROUP BY branch
  Q05: (ctx) => {
    const byBranch = new Map<string, number[]>();
    for (const order of ctx.orders) {
      const ratings = ctx.index.ratingsByOrderId.get(order.id) ?? [];
      if (ratings.length === 0) continue;
      const code = ctx.index.branchById.get(order.branchId)?.code ?? order.branchId;
      const list = byBranch.get(code) ?? [];
      for (const rating of ratings) list.push(rating.score);
      byBranch.set(code, list);
    }
    return tidy(
      [...byBranch.entries()].map(([label, scores]) => ({
        label,
        value: avg(scores) ?? 0,
        unit: 'SCORE' as KpiUnit,
      })),
    );
  },
};

/* -------------------------------------------------------------------------- */
/* Ayudas de los KPIs que necesitan muestreo temporal                         */
/* -------------------------------------------------------------------------- */

function inOrderScope(ctx: KpiContext, branchId: string): boolean {
  return !ctx.branchId || branchId === ctx.branchId;
}

/** Calificaciones ligadas a las ordenes del rango/sede seleccionados. */
function ratingsOf(ctx: KpiContext): DemoDataset['ratings'] {
  return ctx.dataset.ratings.filter((r) => ctx.orders.some((o) => o.id === r.orderId));
}

/** Reclamos ligados a las ordenes del rango/sede seleccionados. */
function claimsOf(ctx: KpiContext): DemoDataset['damageClaims'] {
  return ctx.dataset.damageClaims.filter((c) => ctx.orders.some((o) => o.id === c.orderId));
}

function minutesDiff(fromIso: string | null, toIso: string | null): number | null {
  if (!fromIso || !toIso) return null;
  return Math.round((new Date(toIso).getTime() - new Date(fromIso).getTime()) / 60000);
}

function stayHours(entryIso: string | null, exitIso: string | null): number {
  const minutes = minutesDiff(entryIso, exitIso);
  return minutes === null ? 0 : minutes / 60;
}

/** Maximo de operaciones de parqueo simultaneas dentro del rango. */
function peakConcurrency(ctx: KpiContext): number {
  const events: Array<{ at: number; delta: number }> = [];
  for (const op of ctx.operations) {
    if (!op.entryAt) continue;
    const exit = op.exitAt ?? Date.now();
    events.push({ at: new Date(op.entryAt).getTime(), delta: 1 });
    events.push({ at: new Date(exit).getTime(), delta: -1 });
  }
  events.sort((a, b) => a.at - b.at || a.delta - b.delta);

  let current = 0;
  let peak = 0;
  for (const event of events) {
    current += event.delta;
    if (current > peak) peak = current;
  }
  return peak;
}

/** Ocupacion promedio por franjas de 1 hora dentro del rango. */
function avgPctOccupancy(ctx: KpiContext): KpiResult {
  const operational = ctx.spaces.filter((s) => s.status !== 'MAINTENANCE');
  if (operational.length === 0) return percent(null);

  const from = new Date(ctx.range.from).getTime();
  const to = new Date(ctx.range.to).getTime();
  if (to <= from) return percent(null);

  const step = 3600000;
  const start = ctx.range.from.length === 10 ? new Date(`${ctx.range.from}T06:00:00`).getTime() : from;
  const t0 = Math.max(start, from);

  // Cuantas franjas de una hora caben entre `t0` y `to`.
  const buckets = Math.max(0, Math.ceil((to - t0) / step));
  if (buckets === 0) return percent(null);

  // Antes esto recorria franjas x operaciones y reparseaba `entryAt`/`exitAt` en
  // cada vuelta: para un rango de un año son ~24 millones de comparaciones y
  // ~49 millones de parses de fecha, y tardaba 9 segundos. Ahora cada operacion
  // se parsea una vez y se acumula por franjas, igual que hace `peakConcurrency`.
  const diff = new Int32Array(buckets + 1);
  const now = Date.now();

  for (const op of ctx.operations) {
    if (!op.entryAt) continue;
    const entry = new Date(op.entryAt).getTime();
    const exit = op.exitAt ? new Date(op.exitAt).getTime() : now;

    // La operacion ocupa las franjas `i` que cumplen
    // `entry < t_i + step` y `exit > t_i`, es decir un tramo contiguo:
    //   i > (entry - t0) / step - 1   y   i < (exit - t0) / step
    let iMin = Math.floor((entry - t0) / step);
    let iMax = Math.ceil((exit - t0) / step) - 1;
    if (iMin < 0) iMin = 0;
    if (iMax > buckets - 1) iMax = buckets - 1;
    if (iMin > iMax) continue;

    // Los indices ya estan acotados al rango, asi que el `?? 0` solo satisface
    // `noUncheckedIndexedAccess`: un Int32Array siempre viene en cero.
    diff[iMin] = (diff[iMin] ?? 0) + 1;
    diff[iMax + 1] = (diff[iMax + 1] ?? 0) - 1;
  }

  let occupied = 0;
  let acc = 0;
  for (let i = 0; i < buckets; i += 1) {
    occupied += diff[i] ?? 0;
    acc += Math.min(100, (occupied / operational.length) * 100);
  }
  return percent(buckets > 0 ? round1(acc / buckets) : null);
}

/* -------------------------------------------------------------------------- */
/* API publica                                                                */
/* -------------------------------------------------------------------------- */

export interface ComputedKpi {
  definition: KpiDefinition;
  value: number | null;
  unit: KpiUnit;
  /** Valor del periodo anterior comparable, cuando se puede calcular. */
  previous: number | null;
  /** Variacion porcentual contra el periodo anterior. */
  deltaPct: number | null;
  /**
   * Serie agrupada por dimensión de los KPIs de desglose. `null` para los
   * indicadores escalares.
   */
  breakdown: KpiBreakdownEntry[] | null;
}

const PREVIOUS_COMPARABLE = new Set([
  'F01', 'F02', 'F03', 'F05', 'F06', 'F08', 'O01', 'O02', 'O04', 'O09', 'P09', 'S04', 'C02', 'I01', 'I04', 'Q03',
]);

export function computeKpis(ctx: KpiContext): Record<string, ComputedKpi> {
  const prevOrderIds = new Set(ctx.previousOrders.map((o) => o.id));
  const previousCtx: KpiContext = {
    ...ctx,
    orders: ctx.previousOrders,
    previousOrders: ctx.orders,
    payments: ctx.previousPayments,
    previousPayments: ctx.payments,
    range: ctx.previousRange,
    previousRange: ctx.range,
    // P09/S04 y las series S comparan operaciones/asignaciones del periodo
    // anterior: se reencuadran a las ordenes previas, no se reusan las actuales.
    operations: ctx.dataset.parkingOperations.filter((op) => prevOrderIds.has(op.orderId)),
    assignments: ctx.dataset.assignments.filter((a) => prevOrderIds.has(a.orderId)),
  };

  const out: Record<string, ComputedKpi> = {};
  for (const definition of KPI_CATALOG) {
    const fn = COMPUTE[definition.id];
    if (!fn) {
      out[definition.id] = {
        definition,
        value: null,
        unit: 'COUNT',
        previous: null,
        deltaPct: null,
        breakdown: null,
      };
      continue;
    }

    const result = fn(ctx);
    let previous: number | null = null;
    let deltaPct: number | null = null;

    if (PREVIOUS_COMPARABLE.has(definition.id)) {
      try {
        const previousResult = fn(previousCtx);
        previous = previousResult.value;
        if (result.value !== null && previous !== null && previous !== 0) {
          deltaPct = round1(((result.value - previous) / Math.abs(previous)) * 100);
        }
      } catch {
        previous = null;
      }
    }

    const breakdownFn = COMPUTE_BREAKDOWN[definition.id];
    out[definition.id] = {
      definition,
      value: result.value,
      unit: result.unit,
      previous,
      deltaPct,
      breakdown: breakdownFn ? breakdownFn(ctx) : null,
    };
  }
  return out;
}

export function getKpiFn(id: string): KpiFn | undefined {
  return COMPUTE[id];
}
