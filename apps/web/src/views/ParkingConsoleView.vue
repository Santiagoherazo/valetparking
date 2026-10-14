<script setup lang="ts">
/**
 * Consola de parqueo: registra la operacion de un item PARKING y avanza sus
 * estados (RECEIVED -> ... -> COMPLETED). El espacio se sincroniza por trigger.
 */

import { computed, reactive, ref } from 'vue';
import { storeToRefs } from 'pinia';
import type { ParkingOperationStatus } from '@valetparking/shared';
import Icon from '@/components/Icon.vue';
import PlateTag from '@/components/PlateTag.vue';
import StatusBadge from '@/components/StatusBadge.vue';
import UiButton from '@/components/ui/Button.vue';
import Card from '@/components/ui/Card.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import StatTile from '@/components/ui/StatTile.vue';
import StatRail from '@/components/ui/StatRail.vue';
import BottomSheet from '@/components/ui/BottomSheet.vue';
import CarTop from '@/components/CarTop.vue';
import { useDataStore } from '@/stores/data';
import { useOpsAction } from '@/composables/useOpsAction';
import { createParkingOperation, setParkingOperationStatus } from '@/core/operations';
import { dateTime } from '@/lib/format';
import { required } from '@/lib/validation';

const store = useDataStore();
const { dataset } = storeToRefs(store);
const { busy, error, notice, invalidKeys, validate, reject, run, clear } = useOpsAction();

const live = store.live;

const NEXT_STATUS: Partial<Record<ParkingOperationStatus, ParkingOperationStatus>> = {
  RECEIVED: 'PARKED',
  PARKED: 'EXIT_REQUESTED',
  EXIT_REQUESTED: 'READY_FOR_DELIVERY',
  READY_FOR_DELIVERY: 'DELIVERED',
  DELIVERED: 'COMPLETED',
};

const NEXT_LABEL: Partial<Record<ParkingOperationStatus, string>> = {
  RECEIVED: 'Estacionar',
  PARKED: 'Solicitar salida',
  EXIT_REQUESTED: 'Listo',
  READY_FOR_DELIVERY: 'Entregar',
  DELIVERED: 'Completar',
};

const activeOperations = computed(() =>
  [...dataset.value.parkingOperations].sort((a, b) =>
    (b.entryAt ?? '').localeCompare(a.entryAt ?? ''),
  ),
);

const showForm = ref(false);
const query = ref('');
const statusFilter = ref<'ALL' | 'PARKED' | 'EXIT_REQUESTED' | 'READY_FOR_DELIVERY'>('ALL');
const statusPills = [
  { value: 'ALL', label: 'Todos' },
  { value: 'PARKED', label: 'En patio' },
  { value: 'EXIT_REQUESTED', label: 'Salida pedida' },
  { value: 'READY_FOR_DELIVERY', label: 'Para entregar' },
] as const;

const opLimit = ref(25);
const filteredOperations = computed(() => {
  const q = query.value.trim().toLowerCase();
  return activeOperations.value.filter((op) => {
    if (statusFilter.value !== 'ALL' && op.status !== statusFilter.value) return false;
    if (!q) return true;
    const plate = dataset.value.vehicles.find((v) => v.id === op.vehicleId)?.plate ?? '';
    const num = dataset.value.orders.find((o) => o.id === op.orderId)?.orderNumber ?? '';
    return `${plate} ${num} ${op.ticketCode ?? ''}`.toLowerCase().includes(q);
  });
});
const visibleOperations = computed(() => filteredOperations.value.slice(0, opLimit.value));

const availableSpaces = computed(() =>
  dataset.value.spaces.filter((s) => s.status === 'AVAILABLE'),
);

const serviceOf = (id: string) => dataset.value.services.find((s) => s.id === id);
const vehicleOf = (id: string) => dataset.value.vehicles.find((v) => v.id === id);
const spaceOf = (id: string | null) => (id ? dataset.value.spaces.find((s) => s.id === id) : undefined);
const orderOf = (orderId: string) => dataset.value.orders.find((o) => o.id === orderId);

/** Items de servicio PARKING sin operacion registrada. */
const parkableItems = computed(() => {
  const used = new Set(dataset.value.parkingOperations.map((o) => o.orderItemId));
  const rows: {
    itemId: string;
    orderId: string;
    orderNumber: string;
    vehicleId: string;
    plate: string;
  }[] = [];
  for (const order of dataset.value.orders) {
    if (order.status === 'CANCELLED' || order.status === 'COMPLETED') continue;
    for (const item of order.items) {
      const service = serviceOf(item.serviceId);
      if (service?.serviceType !== 'PARKING' || used.has(item.id)) continue;
      rows.push({
        itemId: item.id,
        orderId: order.id,
        orderNumber: order.orderNumber,
        vehicleId: order.vehicleId,
        plate: vehicleOf(order.vehicleId)?.plate ?? '—',
      });
    }
  }
  return rows;
});

const form = reactive({
  orderItemId: '',
  parkingSpaceId: '',
  ticketCode: '',
});

async function submit(): Promise<void> {
  if (!validate([required('orderItemId', 'Item de orden', form.orderItemId)])) return;

  // El item estaba elegido pero ya no es aparcable (otro lo servo antes). El
  // antiguo `if (!target) return;` silencioso lo dejaba pasar sin avisar.
  const target = parkableItems.value.find((p) => p.itemId === form.orderItemId);
  if (target === undefined) {
    reject('Ese ítem de orden ya no está disponible.', 'orderItemId');
    return;
  }
  const created = await run(
    () =>
      createParkingOperation({
        orderItemId: target.itemId,
        vehicleId: target.vehicleId,
        parkingSpaceId: form.parkingSpaceId || null,
        ticketCode: form.ticketCode || null,
      }),
    'Parqueo registrado',
  );
  if (created) {
    showForm.value = false;
    form.orderItemId = '';
    form.parkingSpaceId = '';
    form.ticketCode = '';
  }
}

async function advance(id: string, current: ParkingOperationStatus): Promise<void> {
  const next = NEXT_STATUS[current];
  if (!next) return;
  await run(() => setParkingOperationStatus(id, next), `Parqueo: ${next}`);
}
</script>

<template>
  <section class="stack">
    <Card tone="ink" :level="1" icon="warehouse" title="Consola de parqueo" hint="Entrada al patio, permanencia y salida.">
      <template #actions>
        <UiButton variant="ghost" size="sm" icon="x" @click="clear">Limpiar mensajes</UiButton>
      </template>
      <div class="hero">
        <p class="hero__num">{{ activeOperations.filter((op) => op.status === 'PARKED').length }}</p>
        <p class="hero__label">vehículos en patio</p>
      </div>
      <StatRail>
        <StatTile
          label="Por estacionar"
          :value="parkableItems.length"
          icon="circle-parking"
          :tone="parkableItems.length ? 'warn' : 'neutral'"
        />
        <StatTile
          label="Salidas solicitadas"
          :value="activeOperations.filter((op) => op.status === 'EXIT_REQUESTED').length"
          icon="bell"
          tone="warn"
        />
        <StatTile
          label="Listas para entregar"
          :value="activeOperations.filter((op) => op.status === 'READY_FOR_DELIVERY').length"
          icon="send"
          tone="good"
        />
        <StatTile label="Espacios libres" :value="availableSpaces.length" icon="warehouse" />
      </StatRail>
    </Card>

    <p v-if="!live" class="banner banner--info">
      <Icon name="info" :size="14" />
      Las acciones operativas requieren el modo live (Supabase configurado).
    </p>
    <p v-if="error" class="banner banner--error" role="alert">
      <Icon name="circle-alert" :size="14" />
      {{ error }}
    </p>
    <p v-else-if="notice" class="banner banner--ok" role="status">
      <Icon name="circle-check" :size="14" />
      {{ notice }}
    </p>

    <div class="filters">
      <input v-model="query" class="input filters__search" type="search" placeholder="Buscar placa, ticket u orden…" aria-label="Buscar operaciones" />
      <div class="pills" role="group" aria-label="Filtrar por estado">
        <button
          v-for="p in statusPills"
          :key="p.value"
          type="button"
          class="pill"
          :class="{ 'pill--on': statusFilter === p.value }"
          @click="statusFilter = p.value"
        >
          {{ p.label }}
        </button>
      </div>
    </div>

    <div class="list">
      <p class="list__count">{{ filteredOperations.length }} de {{ activeOperations.length }} tickets</p>
      <ul v-if="filteredOperations.length" class="op-list">
        <li v-for="op in visibleOperations" :key="op.id" class="op">
          <div class="op__top">
            <div class="op__ident">
              <p class="op__ticket">{{ op.ticketCode ?? '—' }}</p>
              <p class="op__meta">
                <PlateTag size="md" :plate="vehicleOf(op.vehicleId)?.plate ?? '—'" /> · orden
                <span class="mono">{{ orderOf(op.orderId)?.orderNumber ?? '—' }}</span>
              </p>
            </div>
            <div class="job__side">
              <CarTop class="job__car" />
              <StatusBadge :status="op.status" />
            </div>
          </div>

          <dl class="facts">
            <div class="facts__item">
              <dt class="facts__label"><Icon name="pin" :size="12" /> Espacio</dt>
              <dd class="facts__value">{{ spaceOf(op.parkingSpaceId)?.code ?? '—' }}</dd>
            </div>
            <div class="facts__item">
              <dt class="facts__label"><Icon name="clock" :size="12" /> Entrada</dt>
              <dd class="facts__value" :title="op.entryAt ? dateTime(op.entryAt) : ''">
                {{ op.entryAt?.slice(11, 16) ?? '—' }}
              </dd>
            </div>
            <div class="facts__item">
              <dt class="facts__label"><Icon name="timer" :size="12" /> Facturados</dt>
              <dd class="facts__value">{{ op.billedMinutes ?? '—' }}</dd>
            </div>
          </dl>

          <div class="op__actions">
            <UiButton
              v-if="NEXT_STATUS[op.status]"
              class="tap"
              variant="primary"
              size="lg"
              full-width
              :icon="
                op.status === 'RECEIVED'
                  ? 'parking'
                  : op.status === 'PARKED'
                    ? 'bell'
                    : op.status === 'EXIT_REQUESTED'
                      ? 'check'
                      : op.status === 'READY_FOR_DELIVERY'
                        ? 'send'
                        : 'circle-check'
              "
              :disabled="busy || !live"
              @click="advance(op.id, op.status)"
            >
              {{ NEXT_LABEL[op.status] }}
            </UiButton>
            <p v-else class="op__idle">Sin acción pendiente</p>
          </div>
        </li>
      </ul>
      <UiButton
        v-if="filteredOperations.length > opLimit"
        variant="outline"
        full-width
        @click="opLimit += 25"
      >
        Ver más ({{ filteredOperations.length - opLimit }} restantes)
      </UiButton>
      <EmptyState
        v-if="!filteredOperations.length"
        :title="activeOperations.length ? 'Ningún ticket coincide.' : 'Sin operaciones de parqueo.'"
        :hint="activeOperations.length ? 'Prueba con otra búsqueda o filtro.' : 'Registra el parqueo de un item PARKING con el botón Nuevo parqueo.'"
        icon="parking"
        tone="info"
      />
    </div>

    <button type="button" class="fab" :disabled="!live" @click="showForm = true">
      <Icon name="plus" :size="18" />
      Nuevo parqueo
    </button>

    <BottomSheet v-model="showForm" title="Registrar parqueo">
      <p class="hint-note">{{ availableSpaces.length }} espacios libres · solo items de servicio PARKING</p>
      <form class="form" novalidate @submit.prevent="submit">
        <div class="form-grid">
          <label class="field" :class="{ 'field--invalid': invalidKeys.includes('orderItemId') }">
            <span class="field__label">Item de orden (PARKING)</span>
            <select v-model="form.orderItemId" class="input" required>
              <option value="" disabled>Selecciona item</option>
              <option v-for="p in parkableItems" :key="p.itemId" :value="p.itemId">
                <span class="mono">{{ p.orderNumber }}</span> · <span class="mono">{{ p.plate }}</span>
              </option>
            </select>
          </label>
          <label class="field">
            <span class="field__label">Espacio (opcional)</span>
            <select v-model="form.parkingSpaceId" class="input">
              <option value="">Sin asignar</option>
              <option v-for="s in availableSpaces" :key="s.id" :value="s.id">
                {{ s.code }} · {{ s.zone }} ({{ s.spaceType }})
              </option>
            </select>
          </label>
          <label class="field">
            <span class="field__label">Ticket</span>
            <input v-model="form.ticketCode" class="input" placeholder="T-0001" />
          </label>
        </div>
      </form>
      <template #footer>
        <UiButton variant="primary" size="lg" icon="parking" full-width :loading="busy" :disabled="!live" @click="submit">
          {{ busy ? 'Guardando...' : 'Registrar parqueo' }}
        </UiButton>
      </template>
    </BottomSheet>
  </section>
</template>

<style scoped>
.stack {
  display: flex;
  flex-direction: column;
  gap: 0.9rem;
}

.stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(152px, 1fr));
  gap: 0.7rem;
}

/* El icono va dentro del banner, no antes del texto: el mensaje se lee igual. */
.banner {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  border-radius: var(--radius-lg);
  border-color: transparent;
  padding: 0.75rem 1rem;
}

:root[data-theme='dark'] .banner--error,
:root[data-theme='dark'] .banner--ok,
:root[data-theme='dark'] .banner--info,
:root[data-theme='dark'] .banner--warn {
  border-color: var(--border);
}

.hint-note {
  font-size: 0.78rem;
  color: var(--muted);
}

/* Fila "suave": relleno gris sobre la tarjeta blanca, sin borde duro. */
.facts__label,
.task__label {
  font-size: 0.66rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
}

/* Objetivo tactil de campo: la accion que desbloquea el flujo se opera con el pulgar. */
.tap {
  min-height: var(--tap);
  min-width: var(--tap);
}

@media (max-width: 600px) {
  .stats {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0.6rem;
  }
}

/* -------------------------------- Fila de patio ------------------------------- */

.op-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
  gap: 0.65rem;
}

.op {
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
  padding: 0.9rem 1rem;
  border: 1px solid transparent;
  border-radius: var(--radius-lg);
  background: var(--surface-2);
}

:root[data-theme='dark'] .op {
  border-color: var(--border);
}

.op__top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.6rem;
}

.op__ident {
  min-width: 0;
}

/* El ticket es el identificador fisico del vehiculo en el patio: mono y destacado. */
.op__ticket {
  display: inline-block;
  font-family: var(--mono);
  font-size: 1.15rem;
  font-weight: 800;
  letter-spacing: 0.08em;
  color: var(--accent-text);
  background: var(--accent-soft);
  border-radius: var(--radius-pill);
  padding: 0.2rem 0.8rem;
}

.op__meta {
  margin-top: 0.45rem;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.8rem;
  color: var(--text-2);
}

.facts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(84px, 1fr));
  gap: 0.6rem;
  margin: 0;
}

.facts__item {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
  min-width: 0;
}

.facts__label {
  display: flex;
  align-items: center;
  gap: 0.25rem;
}

.facts__value {
  margin: 0;
  font-family: var(--mono);
  font-size: 0.86rem;
  color: var(--text);
}

.op__actions {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
  margin-top: auto;
}

@media (max-width: 640px) {
  .op-list {
    grid-template-columns: 1fr;
  }

  .op__actions > * {
    flex: 1 1 100%;
  }
}

@media (min-width: 48rem) {
  .op__actions {
    justify-content: flex-end;
  }
}
/* ------------------------- Consola movil: hero, filtros, FAB ------------------------- */

.hero {
  display: flex;
  align-items: baseline;
  gap: 0.6rem;
}

.hero__num {
  font-size: 2.6rem;
  font-weight: 800;
  line-height: 1;
  letter-spacing: -0.03em;
  font-variant-numeric: tabular-nums;
  color: var(--on-ink);
}

.hero__label {
  font-size: 0.85rem;
  color: var(--on-ink-muted);
}

.filters {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}

.filters__search {
  width: 100%;
  border-radius: var(--radius-pill);
  min-height: var(--tap);
}

.pills {
  display: flex;
  gap: 0.4rem;
  overflow-x: auto;
  scrollbar-width: none;
}

.pills::-webkit-scrollbar {
  display: none;
}

.pill {
  flex: none;
  min-height: var(--tap);
  padding: 0 1rem;
  border: 1px solid transparent;
  border-radius: var(--radius-pill);
  background: var(--surface);
  box-shadow: var(--shadow-soft);
  color: var(--text-2);
  font: inherit;
  font-size: 0.82rem;
  font-weight: 700;
  cursor: pointer;
}

:root[data-theme='dark'] .pill {
  border-color: var(--border);
}

.pill--on {
  background: var(--ink);
  color: var(--on-ink);
}

.list {
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
  padding-bottom: calc(var(--bottom-nav-h) + var(--bottom-nav-gap) * 2 + var(--safe-bottom) + 4.5rem);
}

.list__count {
  font-size: 0.74rem;
  color: var(--muted);
}

.fab {
  position: fixed;
  right: 1rem;
  bottom: calc(var(--bottom-nav-h) + var(--bottom-nav-gap) * 2 + var(--safe-bottom) + 0.75rem);
  z-index: 40;
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  min-height: var(--control-h);
  padding: 0 1.4rem;
  border: 0;
  border-radius: var(--radius-pill);
  background: var(--accent);
  color: var(--on-accent);
  font: inherit;
  font-weight: 800;
  font-size: 0.95rem;
  box-shadow: var(--shadow-pop);
  cursor: pointer;
}

.fab:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.fab:focus-visible {
  outline: 2px solid var(--text);
  outline-offset: 2px;
}

.job__side {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 0.4rem;
  flex: none;
}

.job__car {
  width: 22px;
  height: auto;
}

@media (min-width: 700px) {
  .list {
    padding-bottom: 5rem;
  }
}
</style>
