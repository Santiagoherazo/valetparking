<script setup lang="ts">
/**
 * Estacion de trabajo del VALET.
 *
 * Funciones:
 *   1. Recibir las llaves en el punto de trabajo y llevar el vehiculo al
 *      parqueadero (crea la operacion de parqueo en RECEIVED).
 *   2. Ver sus asignaciones de traslado.
 *   3. Buscar el vehiculo en el parqueadero, entregarlo y, si el punto ya cerro,
 *      cobrar el saldo.
 */

import { computed, reactive } from 'vue';
import { storeToRefs } from 'pinia';
import {
  PAYMENT_METHODS,
  type AssignmentStatus,
  type PaymentMethod,
} from '@valetparking/shared';
import StatusBadge from '@/components/StatusBadge.vue';
import { useAuthStore } from '@/stores/auth';
import { useDataStore } from '@/stores/data';
import { useOpsAction } from '@/composables/useOpsAction';
import {
  createInspection,
  createParkingOperation,
  createPayment,
  setAssignmentStatus,
  setOrderItemStatus,
  setOrderStatus,
  setParkingOperationStatus,
} from '@/core/operations';
import { dateTime, money } from '@/lib/format';

const auth = useAuthStore();
const store = useDataStore();
const { dataset } = storeToRefs(store);
const { busy, error, notice, run, clear } = useOpsAction();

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

async function advanceAssignment(id: string, current: AssignmentStatus): Promise<void> {
  const next = NEXT[current];
  if (!next) return;
  await run(() => setAssignmentStatus(id, next), `Asignacion: ${next}`);
}

/* -------------------------- 3. Entrega y cobro ----------------------------- */

interface DeliverRow {
  opId: string;
  orderId: string;
  itemId: string;
  vehicleId: string;
  orderNumber: string;
  plate: string;
  total: number;
  paid: number;
  due: number;
}
const deliverForm = reactive<Record<string, { mileage: string; fuel: string; method: PaymentMethod; hasDamage: boolean }>>({});

const deliverable = computed<DeliverRow[]>(() =>
  dataset.value.parkingOperations
    .filter((op) => op.status === 'READY_FOR_DELIVERY')
    .map((op) => {
      const order = dataset.value.orders.find((o) => o.id === op.orderId);
      const paid = dataset.value.payments
        .filter((p) => p.orderId === op.orderId && p.status === 'APPROVED')
        .reduce((sum, p) => sum + p.amount - p.refundedAmount, 0);
      return {
        opId: op.id,
        orderId: op.orderId,
        itemId: op.orderItemId,
        vehicleId: op.vehicleId,
        orderNumber: order?.orderNumber ?? '—',
        plate: vehiclePlate(op.vehicleId),
        total: order?.total ?? 0,
        paid,
        due: Math.max(0, (order?.total ?? 0) - paid),
      };
    }),
);

function formFor(id: string) {
  if (!deliverForm[id]) deliverForm[id] = { mileage: '', fuel: '', method: 'CASH', hasDamage: false };
  return deliverForm[id];
}

function numOrNull(value: string): number | null {
  const parsed = Number(value);
  return value.trim() !== '' && Number.isFinite(parsed) ? parsed : null;
}

async function maybeComplete(orderId: string): Promise<void> {
  const order = dataset.value.orders.find((o) => o.id === orderId);
  if (!order || order.status !== 'IN_PROGRESS') return;
  if (order.items.some((i) => i.status !== 'COMPLETED')) return;
  const paid = dataset.value.payments
    .filter((p) => p.orderId === orderId && p.status === 'APPROVED')
    .reduce((sum, p) => sum + p.amount - p.refundedAmount, 0);
  if (paid < order.total) return;
  await run(() => setOrderStatus(orderId, 'COMPLETED'), 'Orden completada');
}

async function deliver(row: DeliverRow): Promise<void> {
  const form = formFor(row.opId);
  const hasExit = dataset.value.inspections.some(
    (i) => i.orderId === row.orderId && i.inspectionType === 'EXIT',
  );

  const ok = await run(async () => {
    if (!hasExit) {
      await createInspection({
        orderId: row.orderId,
        vehicleId: row.vehicleId,
        inspectionType: 'EXIT',
        mileage: numOrNull(form.mileage),
        fuelLevel: numOrNull(form.fuel),
        hasDamage: form.hasDamage,
        customerSigned: true,
        observations: 'Entrega de vehiculo',
        inspectedBy: auth.profile?.id ?? null,
      });
    }
    if (row.due > 0) {
      await createPayment({
        orderId: row.orderId,
        amount: row.due,
        method: form.method,
      });
    }
    await setParkingOperationStatus(row.opId, 'DELIVERED');
    await setOrderItemStatus(row.itemId, 'COMPLETED');
  }, `Vehiculo entregado · ${row.plate}`);

  if (ok) await maybeComplete(row.orderId);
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
          Recibe las llaves, lleva el vehiculo al parqueadero y entregalo al cliente.
        </p>
      </div>
      <div class="role-head__stat">
        <strong>{{ pickups.length + deliverable.length }}</strong>
        <span>tareas activas</span>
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

    <article class="card">
      <header class="card__head">
        <h2>Entregar y cobrar</h2>
        <span class="card__hint">{{ deliverable.length }} listos para salida</span>
      </header>
      <div v-for="row in deliverable" :key="row.opId" class="item-card">
        <div class="deliver__head">
          <span class="mono">{{ row.orderNumber }}</span>
          <span class="mono">{{ row.plate }}</span>
          <span class="deliver__due">
            Total {{ money(row.total) }} · Pagado {{ money(row.paid) }} ·
            <strong>Saldo {{ money(row.due) }}</strong>
          </span>
        </div>
        <div class="grid grid--tight">
          <label class="field">
            <span>Kilometraje salida</span>
            <input v-model="formFor(row.opId).mileage" class="input" type="number" />
          </label>
          <label class="field">
            <span>Combustible (0-100)</span>
            <input v-model="formFor(row.opId).fuel" class="input" type="number" min="0" max="100" />
          </label>
          <label class="field">
            <span>Medio de pago</span>
            <select v-model="formFor(row.opId).method" class="input">
              <option v-for="m in PAYMENT_METHODS" :key="m" :value="m">{{ m }}</option>
            </select>
          </label>
          <label class="field field--check">
            <input v-model="formFor(row.opId).hasDamage" type="checkbox" />
            <span>Nuevos daños</span>
          </label>
        </div>
        <button
          type="button"
          class="btn btn--tiny btn--primary"
          :disabled="busy || !store.live"
          @click="deliver(row)"
        >
          Entregar {{ row.due > 0 ? 'y cobrar' : '' }}
        </button>
      </div>
      <p v-if="deliverable.length === 0" class="empty">Sin entregas pendientes.</p>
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
