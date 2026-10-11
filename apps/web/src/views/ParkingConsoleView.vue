<script setup lang="ts">
/**
 * Consola de parqueo: registra la operacion de un item PARKING y avanza sus
 * estados (RECEIVED -> ... -> COMPLETED). El espacio se sincroniza por trigger.
 */

import { computed, reactive } from 'vue';
import { storeToRefs } from 'pinia';
import type { ParkingOperationStatus } from '@valetparking/shared';
import Icon from '@/components/Icon.vue';
import StatusBadge from '@/components/StatusBadge.vue';
import UiButton from '@/components/ui/Button.vue';
import Card from '@/components/ui/Card.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import StatTile from '@/components/ui/StatTile.vue';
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
      // Un item cancelado o ya completado dentro de una orden abierta no debe
      // aparecer como "por parquear".
      if (item.status !== 'ACTIVE') continue;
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

/** Los espacios libres se limitan a la sede de la orden elegida. */
const selectedBranchId = computed(() => {
  const target = parkableItems.value.find((p) => p.itemId === form.orderItemId);
  return target ? orderOf(target.orderId)?.branchId ?? null : null;
});

const availableSpaces = computed(() =>
  dataset.value.spaces
    .filter((s) => s.status === 'AVAILABLE')
    .filter((s) => !selectedBranchId.value || s.branchId === selectedBranchId.value),
);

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
    <Card
      :level="1"
      icon="warehouse"
      title="Consola de parqueo"
      hint="Entrada al patio, permanencia y salida del vehículo."
    >
      <div class="stats">
        <StatTile
          label="Por estacionar"
          :value="parkableItems.length"
          icon="circle-parking"
          :tone="parkableItems.length ? 'warn' : 'neutral'"
          hint="Items PARKING sin operación"
        />
        <StatTile
          label="En patio"
          :value="activeOperations.filter((op) => op.status === 'PARKED').length"
          icon="parking"
          tone="accent"
          hint="Estacionados"
        />
        <StatTile
          label="Salidas solicitadas"
          :value="activeOperations.filter((op) => op.status === 'EXIT_REQUESTED').length"
          icon="bell"
          tone="warn"
          hint="Por marcar listas"
        />
        <StatTile
          label="Listas para entregar"
          :value="activeOperations.filter((op) => op.status === 'READY_FOR_DELIVERY').length"
          icon="send"
          tone="good"
          hint="Esperando al valet"
        />
        <StatTile
          label="Espacios libres"
          :value="availableSpaces.length"
          icon="warehouse"
          tone="neutral"
          hint="Disponibles ahora"
        />
      </div>
      <template #actions>
        <UiButton variant="ghost" size="sm" icon="x" @click="clear">Limpiar mensajes</UiButton>
      </template>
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

    <Card icon="key" title="Registrar parqueo" :hint="`${availableSpaces.length} espacios libres`">
      <template #actions>
        <span class="hint-note">Solo items de servicio PARKING</span>
      </template>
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
        <UiButton
          type="submit"
          variant="primary"
          size="lg"
          icon="parking"
          :loading="busy"
          :disabled="!live"
        >
          {{ busy ? 'Guardando...' : 'Registrar parqueo' }}
        </UiButton>
      </form>
    </Card>

    <Card icon="qr" title="Patio" :hint="`${activeOperations.length} tickets de salida`">
      <ul v-if="activeOperations.length" class="op-list">
        <li v-for="op in activeOperations" :key="op.id" class="op">
          <div class="op__top">
            <div class="op__ident">
              <p class="op__ticket">{{ op.ticketCode ?? '—' }}</p>
              <p class="op__meta">
                <span class="mono">{{ vehicleOf(op.vehicleId)?.plate ?? '—' }}</span> · orden
                <span class="mono">{{ orderOf(op.orderId)?.orderNumber ?? '—' }}</span>
              </p>
            </div>
            <StatusBadge :status="op.status" />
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

      <EmptyState
        v-else
        title="Sin operaciones de parqueo."
        hint="Registra el parqueo de un item PARKING para que su ticket aparezca en el patio."
        icon="parking"
        tone="info"
      >
        <UiButton
          variant="primary"
          size="sm"
          icon="parking"
          :disabled="busy || !live"
          @click="submit"
        >
          Registrar parqueo
        </UiButton>
      </EmptyState>
    </Card>
  </section>
</template>

<style scoped>
.stack {
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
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
  gap: 0.4rem;
}

.hint-note {
  font-size: 0.72rem;
  color: var(--muted);
}

/* -------------------------------- Fila de patio ------------------------------- */

.op-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
  gap: 0.55rem;
}

.op {
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
  padding: 0.7rem 0.75rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--surface-2);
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
  font-size: 1.1rem;
  font-weight: 700;
  letter-spacing: 0.08em;
  color: var(--text);
  background: var(--accent-soft);
  border: 1px solid var(--accent-line);
  border-radius: var(--radius-sm);
  padding: 0.08rem 0.5rem;
}

.op__meta {
  margin-top: 0.25rem;
  font-size: 0.75rem;
  color: var(--text-2);
}

.facts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(84px, 1fr));
  gap: 0.5rem;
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
  font-size: 0.63rem;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
}

.facts__value {
  margin: 0;
  font-family: var(--mono);
  font-size: 0.82rem;
  color: var(--text);
}

.op__actions {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
  margin-top: auto;
}

/* Objetivo tactil de campo: la accion que desbloquea el flujo se opera con el pulgar. */
.tap {
  min-height: 44px;
  min-width: 44px;
}

@media (max-width: 640px) {
  .op__actions > * {
    flex: 1 1 100%;
  }
}

@media (min-width: 48rem) {
  .op__actions {
    justify-content: flex-end;
  }
}
</style>
