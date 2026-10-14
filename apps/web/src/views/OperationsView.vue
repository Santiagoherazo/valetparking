<script setup lang="ts">
/**
 * Operacion en vivo.
 *
 * Todo lo que un supervisor mira sin clicar nada: ocupacion, ordenes abiertas,
 * entregas pendientes, vehiculos con overstay y asignaciones atascadas.
 */

import { computed, ref } from 'vue';
import { storeToRefs } from 'pinia';
import type { EChartsOption } from 'echarts';
import EChart from '@/components/EChart.vue';
import StatTile from '@/components/ui/StatTile.vue';
import StatRail from '@/components/ui/StatRail.vue';
import PlateTag from '@/components/PlateTag.vue';
import StatusBadge from '@/components/StatusBadge.vue';
import Card from '@/components/ui/Card.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import { useDataStore } from '@/stores/data';
import { useNow } from '@/composables/useNow';
import { barOption, pieOption } from '@/lib/chart-theme';
import { ACTIVE_OPERATION_STATUSES } from '@/data/types';
import {
  count,
  dateTime,
  duration,
  relative,
  time,
} from '@/lib/format';

const LIVE = [
  { id: 'P01', higherIsBetter: true },
  { id: 'P05', higherIsBetter: true },
  { id: 'O03', higherIsBetter: true },
  { id: 'V08', higherIsBetter: false },
  { id: 'P15', higherIsBetter: false },
  { id: 'D08', higherIsBetter: false },
];

const store = useDataStore();
const { dataset, branchId, kpis } = storeToRefs(store);

const now = useNow();

const live = computed(() =>
  LIVE.map((item) => {
    const found = kpis.value[item.id];
    return {
      ...item,
      definition: found?.definition,
      value: found?.value ?? null,
      unit: found?.unit ?? 'COUNT',
    };
  }).filter((item) => item.definition !== undefined),
);

/** Operaciones abiertas en este instante, de la sede seleccionada. */
const openOperations = computed(() =>
  dataset.value.parkingOperations
    .filter((op) => ACTIVE_OPERATION_STATUSES.includes(op.status))
    .filter((op) => {
      if (!branchId.value) return true;
      const order = dataset.value.orders.find((o) => o.id === op.orderId);
      return order?.branchId === branchId.value;
    })
    .map((op) => {
      const order = dataset.value.orders.find((o) => o.id === op.orderId);
      const vehicle = dataset.value.vehicles.find((v) => v.id === op.vehicleId);
      const space = op.parkingSpaceId
        ? dataset.value.spaces.find((s) => s.id === op.parkingSpaceId)
        : undefined;
      const branch = order
        ? dataset.value.branches.find((b) => b.id === order.branchId)
        : undefined;
      return {
        op,
        order,
        vehicle,
        space,
        branch,
        plate: vehicle?.plate ?? '—',
        brand: vehicle ? `${vehicle.brand} ${vehicle.model}` : '—',
        stayMinutes: op.entryAt ? (now.value.getTime() - new Date(op.entryAt).getTime()) / 60000 : null,
        waitingSinceExitRequest: op.exitRequestedAt
          ? (now.value.getTime() - new Date(op.exitRequestedAt).getTime()) / 60000
          : null,
      };
    })
    .sort((a, b) => (b.stayMinutes ?? 0) - (a.stayMinutes ?? 0)),
);

const occupancyOption = computed<EChartsOption>(() => {
  const byType = new Map<string, { total: number; occupied: number }>();
  for (const space of dataset.value.spaces) {
    if (branchId.value && space.branchId !== branchId.value) continue;
    const entry = byType.get(space.spaceType) ?? { total: 0, occupied: 0 };
    entry.total += 1;
    if (space.status === 'OCCUPIED') entry.occupied += 1;
    byType.set(space.spaceType, entry);
  }
  return barOption(
    [...byType.keys()].sort(),
    [
      { name: 'Libres', data: [...byType.values()].map((v) => v.total - v.occupied) },
      { name: 'Ocupados', data: [...byType.values()].map((v) => v.occupied) },
    ],
  );
});

const pipelineOption = computed<EChartsOption>(() => {
  const counts = new Map<string, number>();
  for (const entry of openOperations.value) {
    counts.set(entry.op.status, (counts.get(entry.op.status) ?? 0) + 1);
  }
  const order = ['RECEIVED', 'PARKED', 'EXIT_REQUESTED', 'READY_FOR_DELIVERY'];
  return pieOption(
    order
      .filter((s) => counts.has(s))
      .map((s) => ({ name: s.replace(/_/g, ' ').toLowerCase(), value: counts.get(s) ?? 0 })),
  );
});

/** Ordenes que todavia no se completaron. */
const openOrders = computed(() =>
  dataset.value.orders
    .filter((o) => o.status === 'PENDING' || o.status === 'IN_PROGRESS')
    .filter((o) => !branchId.value || o.branchId === branchId.value)
    .slice(0, 60),
);

const customerName = (userId: string): string => {
  const customer = dataset.value.customers.find((c) => c.id === userId);
  return customer ? `${customer.name} ${customer.lastName}` : '—';
};

/* ------------------------ Hero de ocupacion en vivo ------------------------ */

const occupancy = computed(() => {
  const spaces = dataset.value.spaces.filter((s) => !branchId.value || s.branchId === branchId.value);
  const occupied = spaces.filter((s) => s.status === 'OCCUPIED').length;
  return {
    total: spaces.length,
    occupied,
    pct: spaces.length ? Math.round((occupied / spaces.length) * 100) : 0,
  };
});

function liveValue(value: number | null, unit: string): string {
  if (value === null) return 'n/d';
  if (unit === 'CURRENCY') return `$${count(value)}`;
  if (unit === 'PERCENT') return `${value}%`;
  if (unit === 'MINUTES') return `${count(value)} min`;
  if (unit === 'HOURS') return `${value} h`;
  return count(value);
}

const TABS = [
  { id: 'occupancy', label: 'Ocupación' },
  { id: 'pipeline', label: 'Pipeline' },
] as const;
type TabId = (typeof TABS)[number]['id'];
const tab = ref<TabId>('occupancy');

const needsAction = (entry: (typeof openOperations.value)[number]): boolean =>
  entry.op.status === 'EXIT_REQUESTED' ||
  entry.op.status === 'READY_FOR_DELIVERY' ||
  entry.waitingSinceExitRequest !== null;
</script>

<template>
  <section class="stack">
    <Card :level="1" tone="ink" title="Ocupación en vivo" icon="activity" :hint="store.activeBranch?.name ?? 'Ambas sedes'">
      <p class="hero__value">{{ occupancy.pct }}<span class="hero__unit">%</span></p>
      <div class="hero__bar" role="img" :aria-label="`${occupancy.pct}% de ocupación`">
        <span class="hero__fill" :style="{ width: occupancy.pct + '%' }" />
      </div>
      <p class="hero__sub">{{ count(occupancy.occupied) }} de {{ count(occupancy.total) }} espacios ocupados · {{ openOperations.length }} vehículos dentro</p>
    </Card>

    <StatRail>
      <StatTile
        v-for="item in live"
        :key="item.id"
        :label="item.definition!.name"
        :value="liveValue(item.value, item.unit)"
      />
    </StatRail>

    <!-- Listas en vivo como tarjetas de tarea -->
    <section class="block" aria-labelledby="veh-title">
      <h2 id="veh-title" class="block__title">
        Vehículos dentro <span class="pill">{{ openOperations.length }}</span>
      </h2>
      <EmptyState
        v-if="openOperations.length === 0"
        title="No hay operaciones abiertas"
        hint="No hay vehículos en el parqueadero en este momento"
        icon="parking"
        tone="neutral"
        compact
      />
      <ul v-else class="tasks">
        <li v-for="entry in openOperations.slice(0, 40)" :key="entry.op.id" class="task" :class="{ 'task--action': needsAction(entry) }">
          <div class="task__top">
            <PlateTag :plate="entry.plate" size="sm" />
            <StatusBadge :status="entry.op.status" />
          </div>
          <p class="task__title">{{ entry.brand }}</p>
          <p class="task__meta">
            <span>{{ entry.branch?.code ?? '—' }} · <span class="mono">{{ entry.space?.code ?? '—' }}</span></span>
            <span>Ingreso {{ time(entry.op.entryAt) }}</span>
            <span class="mono">{{ duration(entry.stayMinutes) }}</span>
          </p>
          <p v-if="entry.waitingSinceExitRequest !== null" class="task__wait" :class="{ overdue: entry.waitingSinceExitRequest > 20 }">
            Esperando entrega {{ duration(entry.waitingSinceExitRequest) }}
          </p>
        </li>
      </ul>
    </section>

    <section class="block" aria-labelledby="ord-title">
      <h2 id="ord-title" class="block__title">
        Órdenes abiertas <span class="pill">{{ count(openOrders.length) }}</span>
      </h2>
      <EmptyState
        v-if="openOrders.length === 0"
        title="No hay órdenes abiertas"
        hint="Todas las órdenes están cerradas"
        icon="check"
        tone="neutral"
        compact
      />
      <ul v-else class="tasks">
        <li v-for="order in openOrders.slice(0, 30)" :key="order.id" class="task" :class="{ 'task--action': order.status === 'IN_PROGRESS' }">
          <div class="task__top">
            <span class="mono task__num">{{ order.orderNumber }}</span>
            <StatusBadge :status="order.status" />
          </div>
          <p class="task__title">{{ customerName(order.userId) }}</p>
          <p class="task__meta">
            <span>{{ dataset.branches.find((b) => b.id === order.branchId)?.code ?? '—' }} · {{ order.source.toLowerCase() }}</span>
            <span class="mono">${{ count(order.total) }}</span>
            <span :title="dateTime(order.createdAt)">{{ relative(order.createdAt, now) }}</span>
          </p>
        </li>
      </ul>
    </section>

    <!-- Graficas -->
    <Card title="Estado de operación" icon="gauge" :hint="store.activeBranch?.name ?? 'Ambas sedes'">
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
      <div v-if="tab === 'occupancy'">
        <p class="chart-title">Ocupación por tipo de espacio</p>
        <EChart :option="occupancyOption" height="240px" />
      </div>
      <div v-else>
        <p class="chart-title">Pipeline de entrega · {{ openOperations.length }} vehículos dentro</p>
        <EChart :option="pipelineOption" height="240px" />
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
  font-size: clamp(2.6rem, 14vw, 3.6rem);
  font-weight: 800;
  letter-spacing: -0.03em;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  color: var(--on-ink);
}

.hero__unit {
  font-size: 0.5em;
  margin-left: 0.1em;
  color: var(--on-ink-muted);
}

.hero__bar {
  height: 10px;
  border-radius: var(--radius-pill);
  background: var(--ink-2);
  overflow: hidden;
}

.hero__fill {
  display: block;
  height: 100%;
  border-radius: var(--radius-pill);
  background: var(--accent);
}

.hero__sub {
  font-size: 0.78rem;
  color: var(--on-ink-muted);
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
  gap: 0.5rem;
  font-size: 1rem;
  font-weight: 700;
  padding: 0 0.2rem;
}

.pill {
  padding: 0.1rem 0.6rem;
  border-radius: var(--radius-pill);
  background: var(--surface-3);
  color: var(--text-2);
  font-size: 0.75rem;
  font-weight: 800;
}

.tasks {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}

.task {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  padding: 0.9rem 1rem;
  border-radius: var(--radius-lg);
  background: var(--surface);
  box-shadow: var(--shadow-soft);
  min-width: 0;
}

:global(:root[data-theme='dark']) .task {
  border: 1px solid var(--border);
}

.task--action {
  box-shadow: var(--shadow-soft), inset 4px 0 0 var(--accent);
}

.task__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.6rem;
}

.task__num {
  font-weight: 800;
  font-size: 0.9rem;
}

.task__title {
  font-size: 0.95rem;
  font-weight: 700;
  overflow-wrap: anywhere;
}

.task__meta {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem 0.8rem;
  font-size: 0.76rem;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}

.task__wait {
  font-size: 0.78rem;
  font-weight: 700;
  color: var(--text-2);
}

.overdue {
  color: var(--bad);
  font-weight: 700;
}

.seg {
  display: flex;
  gap: 0.25rem;
  padding: 0.25rem;
  border-radius: var(--radius-pill);
  background: var(--surface-3);
}

.seg__btn {
  flex: 1;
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
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.chart-title {
  font-size: 0.78rem;
  font-weight: 700;
  color: var(--muted);
  margin-bottom: 0.4rem;
}

@media (min-width: 760px) {
  .tasks {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
