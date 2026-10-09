<script setup lang="ts">
/**
 * Resumen ejecutivo.
 *
 * Es la vista de entrada: ocho indicadores de cabecera con su variacion contra
 * el periodo anterior y cuatro graficas que explican de donde sale el numero.
 */

import { computed } from 'vue';
import { storeToRefs } from 'pinia';
import type { EChartsOption } from 'echarts';
import EChart from '@/components/EChart.vue';
import KpiCard from '@/components/KpiCard.vue';
import Card from '@/components/ui/Card.vue';
import StatTile from '@/components/ui/StatTile.vue';
import { useDataStore } from '@/stores/data';
import { barOption, lineOption, pieOption } from '@/lib/chart-theme';
import { count, dayKey, dayLabel, moneyCompact as compact } from '@/lib/format';

/**
 * Indicadores de cabecera y si subir es bueno.
 *
 * El ultimo campo importa: sin el, un aumento en la tasa de cancelacion se
 * pintaria en verde cuando es una mala noticia.
 */
const HEADLINE = [
  { id: 'F02', higherIsBetter: true, label: 'Ingreso neto' },
  { id: 'O01', higherIsBetter: true, label: 'Ordenes' },
  { id: 'F05', higherIsBetter: true, label: 'Ticket promedio' },
  { id: 'P02', higherIsBetter: true, label: 'Ocupacion media' },
  { id: 'C02', higherIsBetter: true, label: 'Clientes activos' },
  { id: 'Q02', higherIsBetter: true, label: 'NPS' },
  { id: 'O04', higherIsBetter: false, label: 'Cancelacion' },
  { id: 'I07', higherIsBetter: false, label: 'Costo de daños' },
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
</script>

<template>
  <section class="stack">
    <!-- 1) KPIs cabecera -->
    <Card :level="1" title="Resumen ejecutivo" icon="dashboard" hint="Cómo va el negocio">
      <div class="stat-tiles">
        <StatTile
          v-for="item in headline.slice(0, 5)"
          :key="item.id"
          :label="item.label"
          :value="item.value === null ? 'n/d' : count(item.value)"
          :hint="item.deltaPct === null ? 'sin comparación' : (item.deltaPct > 0 ? '+' : '') + item.deltaPct + '% vs período anterior'"
          :tone="item.deltaPct === null ? 'neutral' : (item.higherIsBetter ? (item.deltaPct >= 0 ? 'good' : 'bad') : (item.deltaPct <= 0 ? 'good' : 'bad'))"
        />
      </div>
    </Card>

    <div class="grid kpi-grid">
      <KpiCard
        v-for="item in headline"
        :key="item.id"
        :definition="item.definition!"
        :value="item.value"
        :unit="item.unit"
        :previous="item.previous"
        :delta-pct="item.deltaPct"
        :higher-is-better="item.higherIsBetter"
      />
    </div>

    <!-- 2) Estado de operación -->
    <Card :level="2" title="Estado de operación" icon="activity" hint="Estado actual del negocio">
      <div class="grid grid-2">
        <Card title="Ingreso neto por día" hint="Cobrado menos reembolsos" icon="dollar">
          <EChart :option="revenueOption" height="240px" />
        </Card>

        <Card title="Órdenes por día" hint="Creadas en el período" icon="receipt">
          <EChart :option="ordersByDayOption" height="240px" />
        </Card>

        <Card title="Estado de las órdenes" :hint="count(statusBreakdown.reduce((a, b) => a + b.value, 0)) + ' en total'" icon="circle-alert">
          <EChart :option="statusOption" height="240px" />
        </Card>

        <Card title="Llegadas por hora" hint="Picos de mañana y tarde" icon="clock">
          <EChart :option="hourOption" height="240px" />
        </Card>
      </div>
    </Card>

    <!-- 3) Detalle -->
    <Card :level="2" title="Detalle" icon="trending-up" hint="Descomposicion para analisis">
      <div class="grid grid-2">
        <Card title="Ingreso por servicio" :hint="store.rangeLabel" icon="circle-dollar">
          <EChart :option="serviceOption" height="240px" />
        </Card>

        <Card title="Órdenes por día de la semana" :hint="store.rangeLabel" icon="calendar">
          <EChart :option="weekdayOption" height="240px" />
        </Card>
      </div>
    </Card>
  </section>
</template>

<style scoped>
.stack {
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
}

.stat-tiles {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 0.85rem;
}
</style>