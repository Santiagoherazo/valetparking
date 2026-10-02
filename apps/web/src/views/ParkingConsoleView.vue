<script setup lang="ts">
/**
 * Consola de parqueo: registra la operacion de un item PARKING y avanza sus
 * estados (RECEIVED -> ... -> COMPLETED). El espacio se sincroniza por trigger.
 */

import { computed, reactive } from 'vue';
import { storeToRefs } from 'pinia';
import type { ParkingOperationStatus } from '@valetparking/shared';
import StatusBadge from '@/components/StatusBadge.vue';
import { useDataStore } from '@/stores/data';
import { useOpsAction } from '@/composables/useOpsAction';
import { createParkingOperation, setParkingOperationStatus } from '@/core/operations';
import { dateTime } from '@/lib/format';

const store = useDataStore();
const { dataset } = storeToRefs(store);
const { busy, error, notice, run, clear } = useOpsAction();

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
  const target = parkableItems.value.find((p) => p.itemId === form.orderItemId);
  if (!target) return;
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
    <p v-if="!live" class="banner banner--info">
      Las acciones operativas requieren el modo live (Supabase configurado).
    </p>

    <article class="card">
      <header class="card__head">
        <h2>Registrar parqueo</h2>
        <span class="card__hint">Solo items de servicio PARKING</span>
      </header>

      <form class="form" @submit.prevent="submit">
        <div class="form-grid">
          <label class="field">
            <span class="field__label">Item de orden (PARKING)</span>
            <select v-model="form.orderItemId" class="input" required>
              <option value="" disabled>Selecciona item</option>
              <option v-for="p in parkableItems" :key="p.itemId" :value="p.itemId">
                {{ p.orderNumber }} · {{ p.plate }}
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
        <div class="btn-row">
          <button type="submit" class="btn btn--primary" :disabled="busy || !live || !form.orderItemId">
            {{ busy ? 'Guardando...' : 'Registrar parqueo' }}
          </button>
          <button type="button" class="btn" @click="clear">Limpiar mensajes</button>
        </div>
      </form>

      <p v-if="error" class="banner banner--error" style="margin-top: 0.7rem">{{ error }}</p>
      <p v-else-if="notice" class="banner banner--ok" style="margin-top: 0.7rem">{{ notice }}</p>
    </article>

    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Ticket</th>
            <th>Vehiculo</th>
            <th>Orden</th>
            <th>Espacio</th>
            <th>Estado</th>
            <th>Entrada</th>
            <th class="num">Min</th>
            <th>Accion</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="op in activeOperations" :key="op.id">
            <td class="mono">{{ op.ticketCode ?? '—' }}</td>
            <td class="mono">{{ vehicleOf(op.vehicleId)?.plate ?? '—' }}</td>
            <td class="mono">{{ orderOf(op.orderId)?.orderNumber ?? '—' }}</td>
            <td>{{ spaceOf(op.parkingSpaceId)?.code ?? '—' }}</td>
            <td><StatusBadge :status="op.status" /></td>
            <td :title="op.entryAt ? dateTime(op.entryAt) : ''">{{ op.entryAt?.slice(11, 16) ?? '—' }}</td>
            <td class="num">{{ op.billedMinutes ?? '—' }}</td>
            <td>
              <button
                v-if="NEXT_STATUS[op.status]"
                type="button"
                class="btn btn--tiny"
                :disabled="busy || !live"
                @click="advance(op.id, op.status)"
              >
                {{ NEXT_LABEL[op.status] }}
              </button>
            </td>
          </tr>
        </tbody>
      </table>
      <p v-if="activeOperations.length === 0" class="empty">Sin operaciones de parqueo.</p>
    </div>
  </section>
</template>

<style scoped>
.stack {
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
}
</style>
