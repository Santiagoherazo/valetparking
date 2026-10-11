<script setup lang="ts">
/**
 * Operacion en vivo.
 *
 * Todo lo que un supervisor mira sin clicar nada: ocupacion, ordenes abiertas,
 * entregas pendientes, vehiculos con overstay y asignaciones atascadas.
 */

import { computed } from 'vue';
import { storeToRefs } from 'pinia';
import type { EChartsOption } from 'echarts';
import EChart from '@/components/EChart.vue';
import KpiCard from '@/components/KpiCard.vue';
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
</script>

<template>
  <section class="stack">
    <!-- 1) KPIs cabecera -->
    <Card :level="1" title="Operación en vivo" icon="activity" hint="Estado operativo en tiempo real">
      <div class="grid kpi-grid">
        <KpiCard
          v-for="item in live"
          :key="item.id"
          :definition="item.definition!"
          :value="item.value"
          :unit="item.unit"
          compact
        />
      </div>
    </Card>

    <!-- 2) Estado de operación -->
    <Card :level="2" title="Estado de operación" icon="gauge" hint="Ocupación y pipeline">
      <div class="grid grid-2">
        <Card title="Ocupación por tipo de espacio" :hint="store.activeBranch?.name ?? 'Ambas sedes'" icon="parking">
          <EChart :option="occupancyOption" height="220px" />
        </Card>

        <Card title="Pipeline de entrega" :hint="openOperations.length + ' vehículos dentro'" icon="arrow-right-left">
          <EChart :option="pipelineOption" height="220px" />
        </Card>
      </div>
    </Card>

    <!-- 3) Detalle -->
    <section :level="2" class="detail">
      <Card title="Vehículos dentro del parqueadero" :hint="openOperations.length + ' en sitio · ordenado por permanencia'" icon="car" flush>
        <EmptyState
          v-if="openOperations.length === 0"
          title="No hay operaciones abiertas"
          hint="No hay vehículos en el parqueadero en este momento"
          icon="parking"
          tone="neutral"
          compact
        />
        <div v-else class="table-wrap scroll-y" style="--scroll-h: 340px">
          <table class="table--dense">
            <thead>
              <tr>
                <th>Placa</th>
                <th>Vehículo</th>
                <th>Sede</th>
                <th>Espacio</th>
                <th>Estado</th>
                <th>Ingreso</th>
                <th class="num">Permanencia</th>
                <th class="num">Esperando entrega</th>
                <th>Ticket</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="entry in openOperations" :key="entry.op.id" :class="{ 'row--action': entry.op.status === 'EXIT_REQUESTED' || entry.op.status === 'READY_FOR_DELIVERY' || entry.waitingSinceExitRequest !== null }">
                <td class="mono plate">{{ entry.plate }}</td>
                <td>{{ entry.brand }}</td>
                <td>{{ entry.branch?.code ?? '—' }}</td>
                <td class="mono">{{ entry.space?.code ?? '—' }}</td>
                <td><StatusBadge :status="entry.op.status" /></td>
                <td>{{ time(entry.op.entryAt) }}</td>
                <td class="num mono">{{ duration(entry.stayMinutes) }}</td>
                <td class="num mono">
                  <span :class="{ overdue: (entry.waitingSinceExitRequest ?? 0) > 20 }">
                    {{ entry.waitingSinceExitRequest === null ? '—' : duration(entry.waitingSinceExitRequest) }}
                  </span>
                </td>
                <td class="mono">{{ entry.op.ticketCode }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </Card>

      <Card title="Órdenes abiertas" :hint="count(openOrders.length) + ' sin cerrar'" icon="receipt" flush>
        <EmptyState
          v-if="openOrders.length === 0"
          title="No hay órdenes abiertas"
          hint="Todas las órdenes están cerradas"
          icon="check"
          tone="neutral"
          compact
        />
        <div v-else class="table-wrap scroll-y" style="--scroll-h: 320px">
          <table class="table--dense">
            <thead>
              <tr>
                <th>Número</th>
                <th>Cliente</th>
                <th>Sede</th>
                <th>Estado</th>
                <th>Origen</th>
                <th class="num">Total</th>
                <th>Creada</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="order in openOrders" :key="order.id" :class="{ 'row--action': order.status === 'IN_PROGRESS' }">
                <td class="mono">{{ order.orderNumber }}</td>
                <td>{{ customerName(order.userId) }}</td>
                <td>{{ dataset.branches.find((b) => b.id === order.branchId)?.code ?? '—' }}</td>
                <td><StatusBadge :status="order.status" /></td>
                <td>{{ order.source.toLowerCase() }}</td>
                <td class="num mono">{{ count(order.total) }}</td>
                <td :title="dateTime(order.createdAt)">{{ relative(order.createdAt, now) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </Card>
    </section>
  </section>
</template>

<style scoped>
.stack {
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
}

.detail {
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
}

.overdue {
  color: var(--bad);
  font-weight: 600;
}

.table--dense tbody tr {
  height: 32px;
}

.table--dense td,
.table--dense th {
  padding: 0.4rem 0.55rem;
  font-size: 0.75rem;
}

.plate {
  font-weight: 600;
}

.row--action {
  background: linear-gradient(to right, var(--accent-soft), transparent 70%);
  box-shadow: inset 2px 0 0 var(--accent);
}
</style>