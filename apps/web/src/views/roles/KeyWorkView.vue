<script setup lang="ts">
/**
 * Estacion de trabajo del KEY: parqueadero.
 *
 * Administra las llaves y los tickets de salida: recibe el vehiculo del valet,
 * lo estaciona, organiza su salida y lo marca listo para entrega.
 */

import { computed, reactive } from 'vue';
import { storeToRefs } from 'pinia';
import type { ParkingOperationStatus } from '@valetparking/shared';
import StatusBadge from '@/components/StatusBadge.vue';
import { useAuthStore } from '@/stores/auth';
import { useDataStore } from '@/stores/data';
import { useOpsAction } from '@/composables/useOpsAction';
import {
  createParkingOperation,
  setOrderItemStatus,
  setParkingOperationStatus,
} from '@/core/operations';
import { duration, time } from '@/lib/format';

const auth = useAuthStore();
const store = useDataStore();
const { dataset } = storeToRefs(store);
const { busy, error, notice, run, clear } = useOpsAction();

const branchId = computed(() => auth.profile?.branchId ?? null);
const branchName = computed(
  () => dataset.value.branches.find((b) => b.id === branchId.value)?.name ?? 'Todas las sedes',
);

const NEXT: Partial<Record<ParkingOperationStatus, ParkingOperationStatus>> = {
  PARKED: 'EXIT_REQUESTED',
  EXIT_REQUESTED: 'READY_FOR_DELIVERY',
  DELIVERED: 'COMPLETED',
};
const ACTION: Partial<Record<ParkingOperationStatus, string>> = {
  PARKED: 'Solicitar salida',
  EXIT_REQUESTED: 'Marcar listo',
  DELIVERED: 'Completar',
};

const spaceFor = reactive<Record<string, string>>({});

const serviceOf = (id: string) => dataset.value.services.find((s) => s.id === id);
const vehicleOf = (id: string) => dataset.value.vehicles.find((v) => v.id === id);
const orderOf = (id: string) => dataset.value.orders.find((o) => o.id === id);
const spaceOf = (id: string | null) => (id ? dataset.value.spaces.find((s) => s.id === id) : undefined);

const availableSpaces = computed(() =>
  dataset.value.spaces.filter((s) => s.status === 'AVAILABLE'),
);

/** Items PARKING de ordenes activas sin operacion (el valet aun no los trajo). */
const parkable = computed(() => {
  const used = new Set(dataset.value.parkingOperations.map((o) => o.orderItemId));
  const rows: { itemId: string; orderId: string; orderNumber: string; vehicleId: string; plate: string }[] = [];
  for (const order of dataset.value.orders) {
    if (order.status === 'CANCELLED' || order.status === 'COMPLETED') continue;
    if (branchId.value && order.branchId !== branchId.value) continue;
    for (const item of order.items) {
      if (serviceOf(item.serviceId)?.serviceType !== 'PARKING' || used.has(item.id)) continue;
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

const activeOperations = computed(() =>
  [...dataset.value.parkingOperations]
    .filter((op) => op.status !== 'COMPLETED' && op.status !== 'CANCELLED')
    .sort((a, b) => (a.entryAt ?? '').localeCompare(b.entryAt ?? '')),
);

async function park(row: { itemId: string; vehicleId: string; orderNumber: string }): Promise<void> {
  const opId = await run(
    () =>
      createParkingOperation({
        orderItemId: row.itemId,
        vehicleId: row.vehicleId,
        parkingSpaceId: spaceFor[row.itemId] || null,
        ticketCode: row.orderNumber,
      }),
    'Vehiculo recibido en parqueadero',
  );
  if (opId) await run(() => setParkingOperationStatus(opId, 'PARKED'), 'Vehiculo estacionado');
}

async function advance(op: { id: string; status: ParkingOperationStatus; orderItemId: string }): Promise<void> {
  const next = NEXT[op.status];
  if (!next) return;
  const ok = await run(() => setParkingOperationStatus(op.id, next), `Parqueo: ${next}`);
  if (ok && next === 'COMPLETED') {
    await run(() => setOrderItemStatus(op.orderItemId, 'COMPLETED'), 'Servicio de parqueo completado');
  }
}

function elapsed(entryAt: string | null): string {
  if (!entryAt) return '—';
  const minutes = Math.max(0, Math.round((Date.now() - new Date(entryAt).getTime()) / 60000));
  return duration(minutes);
}
</script>

<template>
  <section class="stack">
    <header class="role-head">
      <div>
        <p class="role-head__eyebrow">Key</p>
        <h1>Parqueadero</h1>
        <p class="role-head__sub">
          {{ branchName }} · administra llaves y tickets de salida.
        </p>
      </div>
      <div class="role-head__stat">
        <strong>{{ activeOperations.length }}</strong>
        <span>vehiculos en patio</span>
      </div>
    </header>

    <p v-if="!store.live" class="banner banner--info">
      Las acciones operativas requieren el modo live (Supabase configurado).
    </p>
    <p v-if="error" class="banner banner--error">{{ error }}</p>
    <p v-else-if="notice" class="banner banner--ok">{{ notice }}</p>

    <article class="card">
      <header class="card__head">
        <h2>Recibir y estacionar</h2>
        <span class="card__hint">{{ availableSpaces.length }} espacios libres</span>
      </header>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Orden</th>
              <th>Vehiculo</th>
              <th>Espacio</th>
              <th>Accion</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in parkable" :key="row.itemId">
              <td class="mono">{{ row.orderNumber }}</td>
              <td class="mono">{{ row.plate }}</td>
              <td>
                <select v-model="spaceFor[row.itemId]" class="input">
                  <option value="">Sin asignar</option>
                  <option v-for="s in availableSpaces" :key="s.id" :value="s.id">
                    {{ s.code }} · {{ s.zone }}
                  </option>
                </select>
              </td>
              <td>
                <button
                  type="button"
                  class="btn btn--tiny btn--primary"
                  :disabled="busy || !store.live"
                  @click="park(row)"
                >
                  Estacionar
                </button>
              </td>
            </tr>
          </tbody>
        </table>
        <p v-if="parkable.length === 0" class="empty">No hay vehiculos pendientes de estacionar.</p>
      </div>
    </article>

    <article class="card">
      <header class="card__head">
        <h2>Patio · tickets de salida</h2>
        <span class="card__hint">Organiza la salida y marca listo</span>
      </header>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Ticket</th>
              <th>Vehiculo</th>
              <th>Orden</th>
              <th>Espacio</th>
              <th>Ingreso</th>
              <th>Permanencia</th>
              <th>Estado</th>
              <th>Accion</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="op in activeOperations" :key="op.id">
              <td class="mono">{{ op.ticketCode ?? '—' }}</td>
              <td class="mono">{{ vehicleOf(op.vehicleId)?.plate ?? '—' }}</td>
              <td class="mono">{{ orderOf(op.orderId)?.orderNumber ?? '—' }}</td>
              <td>{{ spaceOf(op.parkingSpaceId)?.code ?? '—' }}</td>
              <td>{{ time(op.entryAt) }}</td>
              <td>{{ elapsed(op.entryAt) }}</td>
              <td><StatusBadge :status="op.status" /></td>
              <td>
                <button
                  v-if="NEXT[op.status]"
                  type="button"
                  class="btn btn--tiny"
                  :disabled="busy || !store.live"
                  @click="advance(op)"
                >
                  {{ ACTION[op.status] }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
        <p v-if="activeOperations.length === 0" class="empty">Sin vehiculos en el parqueadero.</p>
      </div>
    </article>

    <button type="button" class="btn" @click="clear">Limpiar mensajes</button>
  </section>
</template>

<style scoped>
.stack {
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
}

.role-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 1rem;
  border-bottom: 1px solid var(--border);
  padding-bottom: 0.75rem;
}

.role-head__eyebrow {
  font-size: 0.64rem;
  text-transform: uppercase;
  letter-spacing: 0.1em;
  color: var(--accent);
}

.role-head h1 {
  font-size: 1.35rem;
  margin: 0.15rem 0;
}

.role-head__sub {
  font-size: 0.82rem;
  color: var(--muted);
}

.role-head__stat {
  text-align: right;
}

.role-head__stat strong {
  display: block;
  font-size: 1.8rem;
  font-family: var(--mono);
}

.role-head__stat span {
  font-size: 0.68rem;
  color: var(--muted);
  text-transform: uppercase;
  letter-spacing: 0.06em;
}
</style>
