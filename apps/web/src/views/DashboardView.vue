<script setup lang="ts">
/**
 * Resumen ejecutivo.
 *
 * Es la vista de entrada: ocho indicadores de cabecera con su variacion contra
 * el periodo anterior y cuatro graficas que explican de donde sale el numero.
 */

import { computed, ref } from 'vue';
import { storeToRefs } from 'pinia';
import type { EChartsOption } from 'echarts';
import EChart from '@/components/EChart.vue';
import { RouterLink } from 'vue-router';
import Icon from '@/components/Icon.vue';
import type { IconName } from '@/components/Icon.vue';
import Card from '@/components/ui/Card.vue';
import StatTile from '@/components/ui/StatTile.vue';
import StatRail from '@/components/ui/StatRail.vue';
import { useDataStore } from '@/stores/data';
import { barOption, lineOption, pieOption } from '@/lib/chart-theme';
import { ACTIVE_OPERATION_STATUSES } from '@/data/types';
import { count, dayKey, dayLabel, decimal, duration, moneyCompact as compact, percent } from '@/lib/format';

/**
 * Indicadores de cabecera y si subir es bueno.
 *
 * El ultimo campo importa: sin el, un aumento en la tasa de cancelacion se
 * pintaria en verde cuando es una mala noticia.
 */
const HEADLINE = [
  { id: 'F02', higherIsBetter: true, label: 'Ingreso neto' },
  { id: 'F07', higherIsBetter: true, label: 'Crecimiento MoM' },
  { id: 'O01', higherIsBetter: true, label: 'Ordenes' },
  { id: 'P02', higherIsBetter: true, label: 'Ocupacion media' },
  { id: 'C02', higherIsBetter: true, label: 'Clientes activos' },
  { id: 'Q02', higherIsBetter: true, label: 'NPS' },
];

/**
 * Bloques del resumen.
 *
 * Cada bloque agrupa los indicadores por la pregunta que responde: que pasa
 * ahora en el parqueadero, cuanto se movio hoy, cuanto entro de dinero y que
 * riesgo hay abierto. Se listan solo KPIs visibles (sin duplicados archivados).
 */
interface SummaryBlock {
  key: string;
  title: string;
  icon: IconName;
  hint: string;
  items: { id: string; higherIsBetter: boolean }[];
}

const BLOCKS: SummaryBlock[] = [
  {
    key: 'live',
    title: 'Operación ahora',
    icon: 'activity',
    hint: 'Estado del parqueadero en este instante',
    items: [
      { id: 'O03', higherIsBetter: true },
      { id: 'P01', higherIsBetter: true },
      { id: 'P15', higherIsBetter: false },
      { id: 'D08', higherIsBetter: false },
    ],
  },
  {
    key: 'flow',
    title: 'Flujo del período',
    icon: 'arrow-right-left',
    hint: 'Volumen y tiempos de la operación',
    items: [
      { id: 'O02', higherIsBetter: true },
      { id: 'O04', higherIsBetter: false },
      { id: 'V04', higherIsBetter: true },
      { id: 'V01', higherIsBetter: false },
    ],
  },
  {
    key: 'money',
    title: 'Dinero',
    icon: 'dollar',
    hint: 'Cobros, cartera y calidad del pago',
    items: [
      { id: 'F02', higherIsBetter: true },
      { id: 'F05', higherIsBetter: true },
      { id: 'F15', higherIsBetter: false },
      { id: 'F13', higherIsBetter: false },
    ],
  },
  {
    key: 'quality',
    title: 'Calidad y riesgo',
    icon: 'shield',
    hint: 'Siniestros, satisfacción y control',
    items: [
      { id: 'I04', higherIsBetter: false },
      { id: 'I07', higherIsBetter: false },
      { id: 'Q01', higherIsBetter: true },
      { id: 'D04', higherIsBetter: false },
    ],
  },
];

const store = useDataStore();
const { dataset, range, kpis, branchId } = storeToRefs(store);

const headline = computed(() =>
  HEADLINE.map((item) => {
    const computed_ = kpis.value[item.id];
    return {
      ...item,
      definition: computed_?.definition,
      value: computed_?.value ?? null,
      unit: computed_?.unit ?? 'COUNT',
      previous: computed_?.previous ?? null,
      deltaPct: computed_?.deltaPct ?? null,
    };
  }).filter((item) => item.definition !== undefined),
);

/** Bloques del resumen con sus indicadores ya resueltos. */
const blocks = computed(() =>
  BLOCKS.map((block) => ({
    ...block,
    items: block.items
      .map((item) => {
        const computed_ = kpis.value[item.id];
        return {
          ...item,
          label: computed_?.definition.name ?? item.id,
          definition: computed_?.definition,
          value: computed_?.value ?? null,
          unit: computed_?.unit ?? 'COUNT',
          deltaPct: computed_?.deltaPct ?? null,
        };
      })
      .filter((item) => item.definition !== undefined),
  })).filter((block) => block.items.length > 0),
);

/* --------------------- Ingreso y ordenes por dia --------------------- */

const dailySeries = computed(() => {
  const revenue = new Map<string, number>();
  const orders = new Map<string, number>();

  const orderIds = new Set(
    dataset.value.orders
      .filter((o) => o.createdAt >= range.value.from && o.createdAt < range.value.to)
      .filter((o) => !branchId.value || o.branchId === branchId.value)
      .map((o) => o.id),
  );

  for (const order of dataset.value.orders) {
    if (!orderIds.has(order.id)) continue;
    const day = dayKey(order.createdAt);
    orders.set(day, (orders.get(day) ?? 0) + 1);
  }

  for (const payment of dataset.value.payments) {
    if (payment.status !== 'APPROVED' && payment.status !== 'REFUNDED') continue;
    if (!payment.paidAt || payment.paidAt < range.value.from || payment.paidAt >= range.value.to) continue;
    const order = dataset.value.orders.find((o) => o.id === payment.orderId);
    if (!order) continue;
    if (branchId.value && order.branchId !== branchId.value) continue;
    const day = dayKey(payment.paidAt);
    revenue.set(day, (revenue.get(day) ?? 0) + payment.amount - payment.refundedAmount);
  }

  const days = [...new Set([...orders.keys(), ...revenue.keys()])].sort();
  return {
    labels: days.map(dayLabel),
    revenue: days.map((d) => Math.round(revenue.get(d) ?? 0)),
    orders: days.map((d) => orders.get(d) ?? 0),
  };
});

const revenueOption = computed<EChartsOption>(
  () =>
    lineOption(
      dailySeries.value.labels,
      [{ name: 'Ingreso neto', data: dailySeries.value.revenue }],
      compact,
    ),
);

const ordersByDayOption = computed<EChartsOption>(() =>
  barOption(
    dailySeries.value.labels,
    [{ name: 'Ordenes', data: dailySeries.value.orders }],
  ),
);

/* ------------------------- Reparto por hora ------------------------- */

const hourOption = computed<EChartsOption>(() => {
  const buckets = new Array<number>(24).fill(0);
  for (const order of dataset.value.orders) {
    if (order.createdAt < range.value.from || order.createdAt >= range.value.to) continue;
    if (branchId.value && order.branchId !== branchId.value) continue;
    buckets[new Date(order.createdAt).getHours()] = (buckets[new Date(order.createdAt).getHours()] ?? 0) + 1;
  }
  return barOption(
    buckets.map((_, h) => `${String(h).padStart(2, '0')}h`),
    [{ name: 'Ordenes', data: buckets }],
  );
});

/* ------------------------- Semana y servicios ------------------------- */

const weekdayOption = computed<EChartsOption>(() => {
  const order = ['dom', 'lun', 'mar', 'mie', 'jue', 'vie', 'sab'];
  const buckets = new Array<number>(7).fill(0);
  for (const item of dataset.value.orders) {
    if (item.createdAt < range.value.from || item.createdAt >= range.value.to) continue;
    if (branchId.value && item.branchId !== branchId.value) continue;
    buckets[new Date(item.createdAt).getDay()] = (buckets[new Date(item.createdAt).getDay()] ?? 0) + 1;
  }
  return barOption(
    order.map((d) => d),
    [{ name: 'Ordenes', data: buckets }],
  );
});

const serviceOption = computed<EChartsOption>(() => {
  const totals = new Map<string, number>();
  for (const order of dataset.value.orders) {
    if (order.createdAt < range.value.from || order.createdAt >= range.value.to) continue;
    if (branchId.value && order.branchId !== branchId.value) continue;
    for (const item of order.items) {
      if (item.status === 'CANCELLED') continue;
      totals.set(item.serviceId, (totals.get(item.serviceId) ?? 0) + item.subtotal);
    }
  }
  const pairs = [...totals.entries()]
    .map(([serviceId, value]) => ({
      name: dataset.value.services.find((s) => s.id === serviceId)?.name ?? serviceId,
      value: Math.round(value),
    }))
    .sort((a, b) => b.value - a.value);
  return pieOption(pairs);
});

/* --------------------------- Resumen deKPIs --------------------------- */

const statusBreakdown = computed(() => {
  const counts = new Map<string, number>();
  for (const order of dataset.value.orders) {
    if (order.createdAt < range.value.from || order.createdAt >= range.value.to) continue;
    if (branchId.value && order.branchId !== branchId.value) continue;
    counts.set(order.status, (counts.get(order.status) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([name, value]) => ({ name: name.toLowerCase(), value }))
    .sort((a, b) => b.value - a.value);
});

const statusOption = computed<EChartsOption>(() => pieOption(statusBreakdown.value));

/* ------------------------ Hero y accesos rapidos ------------------------ */

const revenue = computed(() => headline.value.find((h) => h.id === 'F02'));
const revenueDelta = computed(() => revenue.value?.deltaPct ?? null);

const orderBranch = (orderId: string): string | undefined =>
  dataset.value.orders.find((o) => o.id === orderId)?.branchId;

const counts = computed(() => {
  const inBranch = (b: string | undefined) => !branchId.value || b === branchId.value;
  const orders = dataset.value.orders.filter(
    (o) => (o.status === 'PENDING' || o.status === 'IN_PROGRESS') && inBranch(o.branchId),
  ).length;
  const parked = dataset.value.parkingOperations.filter(
    (op) => ACTIVE_OPERATION_STATUSES.includes(op.status) && inBranch(orderBranch(op.orderId)),
  ).length;
  const payments = dataset.value.payments.filter(
    (p) => p.status === 'PENDING' && inBranch(orderBranch(p.orderId)),
  ).length;
  const assignments = dataset.value.assignments.filter(
    (a) => a.status !== 'COMPLETED' && a.status !== 'CANCELLED',
  ).length;
  const freeSpaces = dataset.value.spaces.filter(
    (s) => inBranch(s.branchId) && s.status !== 'OCCUPIED',
  ).length;
  return { orders, parked, payments, assignments, freeSpaces };
});

interface QuickLink {
  to: string;
  label: string;
  icon: IconName;
  count: number | null;
}

const quickLinks = computed<QuickLink[]>(() => [
  { to: '/operar/ordenes', label: 'Órdenes', icon: 'receipt', count: counts.value.orders },
  { to: '/operar/parqueo', label: 'Parqueo', icon: 'car', count: counts.value.parked },
  { to: '/operar/pagos', label: 'Pagos', icon: 'credit-card', count: counts.value.payments },
  { to: '/operar/inspecciones', label: 'Inspecciones', icon: 'clipboard-check', count: null },
  { to: '/operar/asignaciones', label: 'Asignaciones', icon: 'users', count: counts.value.assignments },
  { to: '/espacios', label: 'Espacios', icon: 'parking', count: counts.value.freeSpaces },
  { to: '/kpis', label: 'KPIs', icon: 'gauge', count: null },
  { to: '/admin', label: 'Administración', icon: 'settings', count: null },
]);

const TABS = [
  { id: 'revenue', label: 'Ingresos' },
  { id: 'orders', label: 'Órdenes' },
  { id: 'hours', label: 'Horas' },
  { id: 'services', label: 'Servicios' },
] as const;
type TabId = (typeof TABS)[number]['id'];
const tab = ref<TabId>('revenue');

const tone = (item: (typeof HEADLINE)[number] & { deltaPct: number | null }, idx: number) =>
  idx === 0
    ? 'ink'
    : item.deltaPct === null
      ? 'neutral'
      : item.higherIsBetter
        ? item.deltaPct >= 0 ? 'good' : 'bad'
        : item.deltaPct <= 0 ? 'good' : 'bad';

/** Formatea el valor de un indicador de bloque según su unidad. */
function formatBlockValue(value: number, unit: string): string {
  switch (unit) {
    case 'CURRENCY':
      return compact(value);
    case 'PERCENT':
      return percent(value);
    case 'MINUTES':
      return duration(value);
    case 'HOURS':
      return `${value} h`;
    case 'SCORE':
      return `${decimal(value, 2)} / 5`;
    case 'RATIO':
      return decimal(value, 2);
    default:
      return count(value);
  }
}

/** Color del tile según si el indicador mejora o empeora contra el periodo anterior. */
function blockTone(
  item: { deltaPct: number | null; higherIsBetter: boolean },
): 'neutral' | 'good' | 'bad' {
  if (item.deltaPct === null) return 'neutral';
  const improving = item.higherIsBetter ? item.deltaPct >= 0 : item.deltaPct <= 0;
  return improving ? 'good' : 'bad';
}
</script>

<template>
  <section class="stack">
    <!-- Hero -->
    <Card :level="1" tone="ink" title="Ingreso neto" icon="dollar" :hint="store.rangeLabel" class="hero">
      <p class="hero__value">{{ revenue?.value == null ? 'n/d' : compact(revenue.value) }}</p>
      <p v-if="revenueDelta !== null" class="hero__delta" :class="revenueDelta >= 0 ? 'hero__delta--up' : 'hero__delta--down'">
        <Icon name="trending-up" :size="14" />
        {{ revenueDelta > 0 ? '+' : '' }}{{ revenueDelta }}% vs período anterior
      </p>
      <p v-else class="hero__delta">Sin comparación con el período anterior</p>
    </Card>

    <!-- Accesos rapidos -->
    <section class="block" aria-labelledby="qa-title">
      <h2 id="qa-title" class="block__title">Accesos rápidos</h2>
      <div class="quick">
        <RouterLink v-for="q in quickLinks" :key="q.to" :to="q.to" class="tile">
          <span class="tile__icon"><Icon :name="q.icon" :size="20" /></span>
          <span class="tile__label">{{ q.label }}</span>
          <span v-if="q.count !== null" class="tile__count">{{ count(q.count) }}</span>
        </RouterLink>
      </div>
    </section>

    <!-- Resumen -->
    <section class="block" aria-labelledby="rs-title">
      <h2 id="rs-title" class="block__title">Resumen</h2>
      <StatRail>
        <StatTile
          v-for="(item, idx) in headline"
          :key="item.id"
          :label="item.label"
          :value="item.value === null ? 'n/d' : count(item.value)"
          :hint="item.deltaPct === null ? 'sin comparación' : (item.deltaPct > 0 ? '+' : '') + item.deltaPct + '% vs período anterior'"
          :tone="tone(item, idx)"
        />
      </StatRail>
      <RouterLink to="/kpis" class="more">
        Ver todos los KPIs
        <Icon name="chevron-right" :size="16" />
      </RouterLink>
    </section>

    <!-- Bloques temáticos del tablero -->
    <section
      v-for="block in blocks"
      :key="block.key"
      class="block"
      :aria-labelledby="`blk-${block.key}`"
    >
      <h2 :id="`blk-${block.key}`" class="block__title">
        <Icon :name="block.icon" :size="16" />
        {{ block.title }}
      </h2>
      <p class="block__hint">{{ block.hint }}</p>
      <StatRail>
        <StatTile
          v-for="item in block.items"
          :key="item.id"
          :label="item.label"
          :value="item.value === null ? 'n/d' : formatBlockValue(item.value, item.unit)"
          :hint="item.deltaPct === null ? 'sin comparación' : (item.deltaPct > 0 ? '+' : '') + item.deltaPct + '% vs período anterior'"
          :tone="blockTone(item)"
        />
      </StatRail>
    </section>

    <!-- Graficas -->
    <Card title="Tendencias" icon="activity" :hint="store.rangeLabel">
      <div class="seg" role="tablist" aria-label="Gráficas">
        <button
          v-for="t in TABS"
          :key="t.id"
          type="button"
          role="tab"
          class="seg__btn"
          :class="{ 'seg__btn--on': tab === t.id }"
          :aria-selected="tab === t.id"
          @click="tab = t.id"
        >{{ t.label }}</button>
      </div>

      <div v-if="tab === 'revenue'">
        <p class="chart-title">Ingreso neto por día</p>
        <EChart :option="revenueOption" height="260px" />
      </div>
      <div v-else-if="tab === 'orders'" class="chart-pair">
        <div>
          <p class="chart-title">Órdenes por día</p>
          <EChart :option="ordersByDayOption" height="240px" />
        </div>
        <div>
          <p class="chart-title">Estado de las órdenes · {{ count(statusBreakdown.reduce((a, b) => a + b.value, 0)) }} en total</p>
          <EChart :option="statusOption" height="240px" />
        </div>
      </div>
      <div v-else-if="tab === 'hours'" class="chart-pair">
        <div>
          <p class="chart-title">Llegadas por hora</p>
          <EChart :option="hourOption" height="240px" />
        </div>
        <div>
          <p class="chart-title">Órdenes por día de la semana</p>
          <EChart :option="weekdayOption" height="240px" />
        </div>
      </div>
      <div v-else>
        <p class="chart-title">Ingreso por servicio</p>
        <EChart :option="serviceOption" height="260px" />
      </div>
    </Card>
  </section>
</template>

<style scoped>
.stack {
  display: flex;
  flex-direction: column;
  gap: 1.1rem;
  min-width: 0;
}

.hero__value {
  font-size: clamp(2.2rem, 11vw, 3rem);
  font-weight: 800;
  letter-spacing: -0.03em;
  line-height: 1.05;
  font-variant-numeric: tabular-nums;
  color: var(--on-ink);
}

.hero__delta {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  align-self: flex-start;
  padding: 0.3rem 0.75rem;
  border-radius: var(--radius-pill);
  background: #fff;
  color: #55607a;
  font-size: 0.76rem;
  font-weight: 700;
}

.hero__delta--up {
  color: #0b7a54;
}

.hero__delta--down {
  color: #c42030;
}

.block {
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
  min-width: 0;
}

.block__title {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  font-size: 1rem;
  font-weight: 700;
  padding: 0 0.2rem;
}

.block__hint {
  font-size: 0.76rem;
  color: var(--muted);
  padding: 0 0.2rem;
  margin-top: -0.35rem;
}

.quick {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.65rem;
}

.tile {
  position: relative;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 0.7rem;
  min-height: 7rem;
  padding: 0.95rem;
  border-radius: var(--radius-lg);
  background: var(--surface);
  box-shadow: var(--shadow-soft);
  color: var(--text);
  text-decoration: none;
  transition: transform 0.15s ease;
}

.tile:active {
  transform: scale(0.97);
}

.tile:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}

:global(:root[data-theme='dark']) .tile {
  border: 1px solid var(--border);
}

.tile__icon {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  border-radius: var(--radius-pill);
  background: var(--accent-soft);
  color: var(--accent-text);
}

.tile__label {
  font-size: 0.9rem;
  font-weight: 700;
  line-height: 1.2;
}

.tile__count {
  position: absolute;
  top: 0.85rem;
  right: 0.85rem;
  min-width: 1.7rem;
  padding: 0.15rem 0.55rem;
  border-radius: var(--radius-pill);
  background: var(--surface-3);
  color: var(--text-2);
  font-size: 0.78rem;
  font-weight: 800;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.more {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.3rem;
  align-self: stretch;
  min-height: var(--tap);
  border-radius: var(--radius-pill);
  background: var(--surface);
  box-shadow: var(--shadow-soft);
  color: var(--accent-text);
  font-size: 0.86rem;
  font-weight: 700;
  text-decoration: none;
}

.more:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}

/* Pestanas en pildora segmentada. */
.seg {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(6.4rem, 1fr));
  gap: 0.25rem;
  padding: 0.25rem;
  border-radius: var(--radius-lg);
  background: var(--surface-3);
  overflow: visible;
}

.seg::-webkit-scrollbar {
  display: none;
}

.seg__btn {
  flex: 1 0 auto;
  min-height: var(--tap);
  padding: 0 1rem;
  border: 0;
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text-2);
  font: inherit;
  font-size: 0.82rem;
  font-weight: 700;
  cursor: pointer;
}

.seg__btn--on {
  background: var(--accent);
  color: var(--on-accent);
}

.seg__btn:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}

.chart-title {
  font-size: 0.78rem;
  font-weight: 700;
  color: var(--muted);
  margin-bottom: 0.4rem;
}

.chart-pair {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 1rem;
}

@media (min-width: 760px) {
  .quick {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }

  .chart-pair {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
