<script setup lang="ts">
/**
 * Estacion de trabajo del VALET.
 *
 * Funciones:
 *   1. Recibir las llaves en la estacion y llevar el vehiculo al
 *      parqueadero (crea la operacion de parqueo en RECEIVED).
 *   2. Ver sus asignaciones de traslado.
 *   3. Buscar el vehiculo en el parqueadero, entregarlo y, si la estacion ya cerro,
 *      cobrar el saldo.
 */

import { computed } from 'vue';
import { storeToRefs } from 'pinia';
import type { AssignmentStatus } from '@valetparking/shared';
import StatusBadge from '@/components/StatusBadge.vue';
import DeliveryModal from '@/components/DeliveryModal.vue';
import { useAuthStore } from '@/stores/auth';
import { useDataStore } from '@/stores/data';
import { useOpsAction } from '@/composables/useOpsAction';
import { useDeliveryCheckout, type DeliveryTarget } from '@/composables/useDeliveryCheckout';
import { createParkingOperation, setAssignmentStatus } from '@/core/operations';
import { dateTime, money } from '@/lib/format';

const auth = useAuthStore();
const store = useDataStore();
const { dataset } = storeToRefs(store);
const { busy, error, notice, run, clear } = useOpsAction();
const { delivering, collectorOptions, openDelivery, confirmDelivery, buildTarget } =
  useDeliveryCheckout(run);

const branchId = computed(() => auth.profile?.branchId ?? null);

const NEXT: Partial<Record<AssignmentStatus, AssignmentStatus>> = {
  ASSIGNED: 'ACCEPTED',
  ACCEPTED: 'IN_PROGRESS',
  IN_PROGRESS: 'COMPLETED',
};
const ACTION: Partial<Record<AssignmentStatus, string>> = {
  ASSIGNED: 'Aceptar',
  ACCEPTED: 'Iniciar',
  IN_PROGRESS: 'Finalizar',
};

const serviceOf = (id: string) => dataset.value.services.find((s) => s.id === id);
const vehiclePlate = (vehicleId: string) =>
  dataset.value.vehicles.find((v) => v.id === vehicleId)?.plate ?? '—';

/* ------------------- 1. Recibir llaves y llevar al parqueadero -------------- */

const hasEntry = (orderId: string) =>
  dataset.value.inspections.some((i) => i.orderId === orderId && i.inspectionType === 'ENTRY');

interface PickupRow {
  orderId: string;
  orderNumber: string;
  itemId: string;
  vehicleId: string;
  plate: string;
  client: string;
  phone: string;
}

/** Ordenes recibidas por BANCO con un item PARKING aun sin operacion. */
const pickups = computed<PickupRow[]>(() => {
  const used = new Set(dataset.value.parkingOperations.map((o) => o.orderItemId));
  const rows: PickupRow[] = [];
  for (const order of dataset.value.orders) {
    if (order.status !== 'IN_PROGRESS') continue;
    if (branchId.value && order.branchId !== branchId.value) continue;
    if (!hasEntry(order.id)) continue;
    const item = order.items.find(
      (i) => serviceOf(i.serviceId)?.serviceType === 'PARKING' && !used.has(i.id),
    );
    if (!item) continue;
    const user = dataset.value.users.find((u) => u.id === order.userId);
    rows.push({
      orderId: order.id,
      orderNumber: order.orderNumber,
      itemId: item.id,
      vehicleId: order.vehicleId,
      plate: vehiclePlate(order.vehicleId),
      client: user ? `${user.name} ${user.lastName}`.trim() : '—',
      phone: user?.phone ?? '—',
    });
  }
  return rows.sort((a, b) => a.orderNumber.localeCompare(b.orderNumber));
});

async function takeKeys(row: PickupRow): Promise<void> {
  await run(
    () =>
      createParkingOperation({
        orderItemId: row.itemId,
        vehicleId: row.vehicleId,
        ticketCode: row.orderNumber,
      }),
    `Llaves recibidas · ${row.plate}`,
  );
}

/* ----------------------------- 2. Asignaciones ----------------------------- */

const mine = computed(() =>
  dataset.value.assignments
    .filter((a) => a.staffId === auth.profile?.id)
    .sort((a, b) => (b.assignedAt ?? '').localeCompare(a.assignedAt ?? '')),
);
const openAssignments = computed(() =>
  mine.value.filter((a) => a.status !== 'COMPLETED' && a.status !== 'CANCELLED'),
);
const orderOf = (id: string) => dataset.value.orders.find((o) => o.id === id);
const assignmentPlate = (orderId: string) => {
  const order = dataset.value.orders.find((o) => o.id === orderId);
  return order ? vehiclePlate(order.vehicleId) : '—';
};

/* --------------------------- 3. Entregas delegadas -------------------------- */

/** Entregas que el BANCO delego a este valet (listas para entregar y cobrar). */
const delegated = computed<DeliveryTarget[]>(() =>
  dataset.value.parkingOperations
    .filter((op) => op.status === 'READY_FOR_DELIVERY')
    .filter((op) => orderOf(op.orderId)?.deliveryAssignedTo === auth.profile?.id)
    .map((op) => buildTarget(op))
    .sort((a, b) => a.orderNumber.localeCompare(b.orderNumber)),
);

async function advanceAssignment(id: string, current: AssignmentStatus): Promise<void> {
  const next = NEXT[current];
  if (!next) return;
  await run(() => setAssignmentStatus(id, next), `Asignacion: ${next}`);
}

/* ------------------------------- Historial --------------------------------- */

const doneAssignments = computed(() =>
  mine.value.filter((a) => a.status === 'COMPLETED' || a.status === 'CANCELLED'),
);
</script>

<template>
  <section class="stack">
    <header class="role-head">
      <div>
        <p class="role-head__eyebrow">Valet</p>
        <h1>Traslados y entregas</h1>
        <p class="role-head__sub">
          Recibe las llaves y lleva el vehiculo al parqueadero.
        </p>
      </div>
      <div class="role-head__stat">
        <strong>{{ pickups.length }}</strong>
        <span>por trasladar</span>
      </div>
    </header>

    <p v-if="!store.live" class="banner banner--info">
      Las acciones operativas requieren el modo live (Supabase configurado).
    </p>
    <p v-if="error" class="banner banner--error">{{ error }}</p>
    <p v-else-if="notice" class="banner banner--ok">{{ notice }}</p>

    <article class="card">
      <header class="card__head">
        <h2>Recibir llaves y llevar al parqueadero</h2>
        <span class="card__hint">{{ pickups.length }} por trasladar</span>
      </header>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Orden</th>
              <th>Vehiculo</th>
              <th>Cliente</th>
              <th>Celular</th>
              <th>Accion</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in pickups" :key="row.itemId">
              <td class="mono">{{ row.orderNumber }}</td>
              <td class="mono">{{ row.plate }}</td>
              <td>{{ row.client }}</td>
              <td>{{ row.phone }}</td>
              <td>
                <button
                  type="button"
                  class="btn btn--tiny btn--primary"
                  :disabled="busy || !store.live"
                  @click="takeKeys(row)"
                >
                  Recibir llaves
                </button>
              </td>
            </tr>
          </tbody>
        </table>
        <p v-if="pickups.length === 0" class="empty">No hay vehiculos listos para trasladar.</p>
      </div>
    </article>

    <article v-if="delegated.length" class="card">
      <header class="card__head">
        <h2>Entregas delegadas</h2>
        <span class="card__hint">El BANCO te delego estas entregas</span>
      </header>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Orden</th>
              <th>Cliente</th>
              <th>Vehiculo</th>
              <th>Saldo</th>
              <th>Accion</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in delegated" :key="row.opId">
              <td class="mono">{{ row.orderNumber }}</td>
              <td>{{ row.client }}</td>
              <td class="mono">{{ row.plate }}</td>
              <td>{{ money(row.due) }}</td>
              <td>
                <button
                  type="button"
                  class="btn btn--tiny btn--primary"
                  :disabled="busy || !store.live"
                  @click="openDelivery(row)"
                >
                  Entregar y cobrar
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </article>

    <article class="card">
      <header class="card__head">
        <h2>Mis asignaciones</h2>
        <span class="card__hint">Aceptar · iniciar · finalizar</span>
      </header>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Orden</th>
              <th>Vehiculo</th>
              <th>Rol</th>
              <th>Estado</th>
              <th>Accion</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="a in openAssignments" :key="a.id">
              <td class="mono">{{ orderOf(a.orderId)?.orderNumber ?? '—' }}</td>
              <td class="mono">{{ assignmentPlate(a.orderId) }}</td>
              <td>{{ a.assignmentRole }}</td>
              <td><StatusBadge :status="a.status" /></td>
              <td>
                <button
                  v-if="NEXT[a.status]"
                  type="button"
                  class="btn btn--tiny btn--primary"
                  :disabled="busy || !store.live"
                  @click="advanceAssignment(a.id, a.status)"
                >
                  {{ ACTION[a.status] }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
        <p v-if="openAssignments.length === 0" class="empty">No tienes traslados asignados.</p>
      </div>
      <details v-if="doneAssignments.length">
        <summary class="card__hint">Historial ({{ doneAssignments.length }})</summary>
        <div class="table-wrap" style="margin-top: 0.6rem">
          <table>
            <thead>
              <tr><th>Orden</th><th>Vehiculo</th><th>Estado</th></tr>
            </thead>
            <tbody>
              <tr v-for="a in doneAssignments.slice(0, 10)" :key="a.id">
                <td class="mono">{{ orderOf(a.orderId)?.orderNumber ?? '—' }}</td>
                <td class="mono">{{ assignmentPlate(a.orderId) }}</td>
                <td><StatusBadge :status="a.status" /></td>
              </tr>
            </tbody>
          </table>
        </div>
      </details>
    </article>

    <p class="role-head__sub">Ultima actualizacion: {{ dateTime(new Date().toISOString()) }}</p>
    <button type="button" class="btn" @click="clear">Limpiar mensajes</button>

    <DeliveryModal
      v-if="delivering"
      :title="`Entregar ${delivering.plate}`"
      :subtitle="`${delivering.client} · ${delivering.orderNumber}`"
      :total="delivering.total"
      :paid="delivering.paid"
      :due="delivering.due"
      :me-id="auth.profile?.id ?? null"
      :me-label="auth.displayName"
      :staff="collectorOptions"
      @confirm="confirmDelivery"
      @cancel="delivering = null"
    />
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

.deliver__head {
  display: flex;
  flex-wrap: wrap;
  gap: 0.6rem;
  align-items: center;
  margin-bottom: 0.45rem;
  font-size: 0.82rem;
}

.deliver__due {
  margin-left: auto;
  color: var(--text-2);
}

.grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 0.5rem;
  margin-bottom: 0.5rem;
}

.grid--tight {
  margin-bottom: 0.4rem;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  font-size: 0.72rem;
  color: var(--text-2);
}

.field--check {
  flex-direction: row;
  align-items: center;
  gap: 0.4rem;
}
</style>
