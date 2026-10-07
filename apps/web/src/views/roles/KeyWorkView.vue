<script setup lang="ts">
/**
 * Estacion de trabajo del KEY: parqueadero.
 *
 * Administra las llaves y los tickets de salida: recibe el vehiculo del valet,
 * lo estaciona, organiza su salida y lo marca listo para entrega.
 */

import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { storeToRefs } from 'pinia';
import type { ParkingOperationStatus } from '@valetparking/shared';
import Icon from '@/components/Icon.vue';
import UiButton from '@/components/ui/Button.vue';
import Card from '@/components/ui/Card.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import StatTile from '@/components/ui/StatTile.vue';
import SignatureModal from '@/components/SignatureModal.vue';
import StatusBadge from '@/components/StatusBadge.vue';
import { useAuthStore } from '@/stores/auth';
import { useDataStore } from '@/stores/data';
import { useOpsAction } from '@/composables/useOpsAction';
import {
  createAssignment,
  createParkingOperation,
  listAssignableValets,
  saveSignature,
  setOrderItemStatus,
  setParkingOperationSpace,
  setParkingOperationStatus,
  uploadOrderMedia,
  type AssignableValet,
} from '@/core/operations';
import { duration, time } from '@/lib/format';

const auth = useAuthStore();
const store = useDataStore();
const { dataset } = storeToRefs(store);
const { busy, error, notice, run, clear } = useOpsAction();

const branchId = computed(() => auth.profile?.branchId ?? null);
const branchName = computed(
  () =>
    dataset.value.branches.find((b) => b.id === branchId.value)?.name ??
    (store.live ? 'Sin sede asignada' : 'Todas las sedes'),
);

/**
 * La sede acota las listas. Sin sede asignada (perfil incompleto) el filtro no
 * se relaja: en live no se listan filas de ninguna sede; en demo se ve todo.
 */
function inBranch(orderBranchId: string): boolean {
  if (branchId.value) return orderBranchId === branchId.value;
  return !store.live;
}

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
/** Valet elegido por el key para cada item, indexado por `orderItemId`. */
const valetFor = reactive<Record<string, string>>({});
const valets = ref<AssignableValet[]>([]);

/**
 * Valets a los que el key puede dejar el vehiculo.
 *
 * La RPC `list_assignable_valets` los limita a la sede: el key no tiene
 * `users.view`, y leer `users` para esto le expondría los datos de los clientes
 * de su sede.
 */
onMounted(async () => {
  if (!store.live) return;
  try {
    valets.value = await listAssignableValets();
  } catch (cause) {
    error.value = String(cause);
  }
});

const valetName = (id: string | null | undefined): string => {
  if (!id) return '—';
  const hit = valets.value.find((s) => s.id === id) ?? dataset.value.users.find((u) => u.id === id);
  return hit ? `${hit.name} ${hit.lastName}` : '—';
};

/** Asignacion VALET viva del item (COMPLETED/CANCELTED ya no cuentan). */
const liveValetOf = (itemId: string): string | null => {
  const hit = dataset.value.assignments.find(
    (a) =>
      a.orderItemId === itemId &&
      a.assignmentRole === 'VALET' &&
      a.status !== 'COMPLETED' &&
      a.status !== 'CANCELLED',
  );
  return hit?.staffId ?? null;
};

interface ParkRow {
  itemId: string;
  operationId: string | null;
  orderId: string;
  orderNumber: string;
  vehicleId: string;
  plate: string;
}

interface MediaDraft {
  file: File | null;
  previewUrl: string | null;
  mediaType: 'PHOTO' | 'VIDEO';
}

const receiving = ref<ParkRow | null>(null);
const evidence = reactive<MediaDraft>({ file: null, previewUrl: null, mediaType: 'PHOTO' });
const notes = ref('');

const serviceOf = (id: string) => dataset.value.services.find((s) => s.id === id);
const vehicleOf = (id: string) => dataset.value.vehicles.find((v) => v.id === id);
const orderOf = (id: string) => dataset.value.orders.find((o) => o.id === id);
const spaceOf = (id: string | null) => (id ? dataset.value.spaces.find((s) => s.id === id) : undefined);

const availableSpaces = computed(() =>
  dataset.value.spaces.filter((s) => s.status === 'AVAILABLE'),
);

/**
 * Items PARKING de ordenes activas pendientes de estacionar: sin operacion
 * (el valet aun no los trajo) o con operacion en RECEIVED (el valet entrego
 * las llaves y el key debe asignarles espacio y estacionarlos).
 */
const parkable = computed(() => {
  const opByItem = new Map(
    dataset.value.parkingOperations.map((o) => [o.orderItemId, o] as const),
  );
  const rows: ParkRow[] = [];
  for (const order of dataset.value.orders) {
    if (order.status === 'CANCELLED' || order.status === 'COMPLETED') continue;
    if (!inBranch(order.branchId)) continue;
    for (const item of order.items) {
      if (serviceOf(item.serviceId)?.serviceType !== 'PARKING') continue;
      const op = opByItem.get(item.id);
      if (op && op.status !== 'RECEIVED') continue;
      rows.push({
        itemId: item.id,
        operationId: op?.id ?? null,
        orderId: order.id,
        orderNumber: order.orderNumber,
        vehicleId: order.vehicleId,
        plate: vehicleOf(order.vehicleId)?.plate ?? '—',
      });
    }
  }
  return rows;
});

const ordersById = computed(() => new Map(dataset.value.orders.map((o) => [o.id, o] as const)));

const activeOperations = computed(() =>
  [...dataset.value.parkingOperations]
    .filter((op) => op.status !== 'COMPLETED' && op.status !== 'CANCELLED')
    // Mismo criterio de sede que `parkable`: sin el, el operador veria
    // activas de otras sedes rotuladas con el encabezado de la suya.
    .filter((op) => {
      const order = ordersById.value.get(op.orderId);
      return order ? inBranch(order.branchId) : false;
    })
    .sort((a, b) => (a.entryAt ?? '').localeCompare(b.entryAt ?? '')),
);

function openReceive(row: ParkRow): void {
  resetEvidence();
  notes.value = '';
  // Si el item ya tiene valet, se deja elegido para no perder la asignacion al
  // volver a tocar el selector.
  const current = liveValetOf(row.itemId);
  valetFor[row.itemId] = current ?? '';
  receiving.value = row;
}

function onEvidence(event: Event): void {
  const file = (event.target as HTMLInputElement).files?.[0] ?? null;
  if (evidence.previewUrl) URL.revokeObjectURL(evidence.previewUrl);
  evidence.file = file;
  evidence.previewUrl = file ? URL.createObjectURL(file) : null;
  evidence.mediaType = file && file.type.startsWith('video/') ? 'VIDEO' : 'PHOTO';
}

function resetEvidence(): void {
  if (evidence.previewUrl) URL.revokeObjectURL(evidence.previewUrl);
  evidence.file = null;
  evidence.previewUrl = null;
  evidence.mediaType = 'PHOTO';
}

onBeforeUnmount(resetEvidence);

async function confirmPark(payload: { signature: string | null; receivedBy: string | null }): Promise<void> {
  const row = receiving.value;
  if (!row) return;
  const spaceId = spaceFor[row.itemId] || null;
  const file = evidence.file;
  const mediaType = evidence.mediaType;
  const description = notes.value || null;

  const opId = await run(async () => {
    if (row.operationId) {
      await setParkingOperationSpace(row.operationId, spaceId);
      return row.operationId;
    }
    return createParkingOperation({
      orderItemId: row.itemId,
      vehicleId: row.vehicleId,
      parkingSpaceId: spaceId,
      ticketCode: row.orderNumber,
    });
  }, 'Vehiculo recibido en parqueadero');
  if (!opId) return;

  await run(async () => {
    if (payload.signature) await saveSignature(row.orderId, payload.signature);
    if (file) {
      await uploadOrderMedia({
        orderId: row.orderId,
        kind: 'VEHICLE',
        file,
        mediaType,
        description,
      });
    }
  }, 'Evidencia de recepcion guardada');

  await run(() => setParkingOperationStatus(opId, 'PARKED'), 'Vehiculo estacionado');

  // La asignacion va despues del parqueo: si el item ya tiene valet, el key solo
  // confirma, y si elige a otro se crea una asignacion nueva (el trigger valida
  // que el rol del empleado case con el del servicio).
  const staffId = valetFor[row.itemId] || null;
  if (staffId && staffId !== liveValetOf(row.itemId)) {
    await run(
      () =>
        createAssignment({
          orderItemId: row.itemId,
          staffId,
          assignmentRole: 'VALET',
        }),
      'Valet asignado',
    );
  }

  receiving.value = null;
  resetEvidence();
  notes.value = '';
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
    <Card :level="1" icon="parking" title="Parqueadero"
      :hint="`${branchName} · administra llaves y tickets de salida.`">
      <template #title><span class="role-tag">Key</span></template>
      <div class="grid stats">
        <StatTile
          label="Por estacionar"
          :value="parkable.length"
          icon="circle-parking"
          :tone="parkable.length ? 'warn' : 'neutral'"
          hint="Llaves por recibir"
        />
        <StatTile
          label="En patio"
          :value="activeOperations.length"
          icon="parking"
          tone="accent"
          hint="Tickets activos"
        />
        <StatTile
          label="Salidas solicitadas"
          :value="activeOperations.filter((op) => op.status === 'EXIT_REQUESTED').length"
          icon="timer"
          tone="warn"
          hint="Marcarlas listas"
        />
        <StatTile
          label="Listos para entrega"
          :value="activeOperations.filter((op) => op.status === 'READY_FOR_DELIVERY').length"
          icon="circle-check"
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
      <template #footer>
        <p class="foot-note">Turno de parqueadero · llaves y tickets</p>
        <UiButton variant="ghost" size="sm" icon="x" @click="clear">
          Limpiar mensajes
        </UiButton>
      </template>
    </Card>

    <p v-if="!store.live" class="banner banner--info">
      Las acciones operativas requieren el modo live (Supabase configurado).
    </p>
    <p v-if="error" class="banner banner--error">{{ error }}</p>
    <p v-else-if="notice" class="banner banner--ok">{{ notice }}</p>

    <Card icon="circle-parking" title="Recibir y estacionar"
      :hint="`${availableSpaces.length} espacios libres`">
      <ul v-if="parkable.length" class="job-list">
        <li v-for="row in parkable" :key="row.itemId" class="job">
          <div class="job__top">
            <div class="job__ident">
              <p class="job__plate">{{ row.plate }}</p>
              <p class="job__order">Orden {{ row.orderNumber }}</p>
            </div>
            <StatusBadge
              :status="row.operationId ? 'RECEIVED' : 'PENDING'"
              :label="row.operationId ? 'Llaves recibidas' : 'Sin recibir'"
            />
          </div>
          <label class="field">
            <span class="field__label">Valet responsable</span>
            <select v-model="valetFor[row.itemId]" class="input">
              <option value="">Sin asignar</option>
              <option v-for="v in valets" :key="v.id" :value="v.id">
                {{ v.name }} {{ v.lastName }}
              </option>
            </select>
            <span v-if="liveValetOf(row.itemId)" class="hint-note">
              Ya asignado a {{ valetName(liveValetOf(row.itemId)) }}
            </span>
          </label>
          <label class="field">
            <span class="field__label">Espacio</span>
            <select v-model="spaceFor[row.itemId]" class="input">
              <option value="">Sin asignar</option>
              <option v-for="s in availableSpaces" :key="s.id" :value="s.id">
                {{ s.code }} · {{ s.zone }}
              </option>
            </select>
          </label>
          <div class="job__actions">
            <UiButton
              class="tap"
              variant="primary"
              size="lg"
              icon="parking"
              :disabled="busy || !store.live"
              @click="openReceive(row)"
            >
              Recibir y estacionar
            </UiButton>
          </div>
        </li>
      </ul>
      <EmptyState
        v-else
        title="No hay vehículos pendientes de estacionar."
        hint="Cuando el valet entregue las llaves de un vehículo aparece aquí para asignarle espacio."
        icon="inbox"
      />
    </Card>

    <Card icon="qr" title="Patio · tickets de salida" hint="Organiza la salida y marca listo">
      <ul v-if="activeOperations.length" class="job-list">
        <li v-for="op in activeOperations" :key="op.id" class="job">
          <div class="job__top">
            <div class="job__ident">
              <p class="job__plate">{{ op.ticketCode ?? '—' }}</p>
              <p class="job__order">{{ vehicleOf(op.vehicleId)?.plate ?? '—' }} · orden {{ orderOf(op.orderId)?.orderNumber ?? '—' }}</p>
            </div>
            <StatusBadge :status="op.status" />
          </div>
          <dl class="facts">
            <div class="facts__item">
              <dt class="facts__label"><Icon name="pin" :size="13" /> Espacio</dt>
              <dd class="facts__value">{{ spaceOf(op.parkingSpaceId)?.code ?? '—' }}</dd>
            </div>
            <div class="facts__item">
              <dt class="facts__label"><Icon name="clock" :size="13" /> Ingreso</dt>
              <dd class="facts__value">{{ time(op.entryAt) }}</dd>
            </div>
            <div class="facts__item">
              <dt class="facts__label"><Icon name="timer" :size="13" /> Permanencia</dt>
              <dd class="facts__value">{{ elapsed(op.entryAt) }}</dd>
            </div>
          </dl>
          <div class="job__actions">
            <UiButton
              v-if="NEXT[op.status]"
              class="tap"
              variant="primary"
              size="lg"
              :icon="op.status === 'EXIT_REQUESTED' ? 'check' : op.status === 'DELIVERED' ? 'circle-check' : 'send'"
              :disabled="busy || !store.live"
              @click="advance(op)"
            >
              {{ ACTION[op.status] }}
            </UiButton>
            <p v-else class="job__idle">Sin acción pendiente</p>
          </div>
        </li>
      </ul>
      <EmptyState
        v-else
        title="Sin vehículos en el parqueadero."
        hint="Cuando el valet deje un vehículo en el patio aparece aquí su ticket de salida."
        icon="parking"
      />
    </Card>

    <SignatureModal
      v-if="receiving"
      title="Recibir y estacionar"
      :subtitle="`${receiving.plate} · firma y evidencia del vehículo`"
      @confirm="confirmPark"
      @cancel="receiving = null"
    >
      <label class="field">
        <span class="field__label">Comentarios / observaciones</span>
        <input
          v-model="notes"
          class="input"
          type="text"
          placeholder="Estado, rayones, objetos, ubicación..."
        />
      </label>
      <div class="media-row">
        <input type="file" accept="image/*,video/*" capture="environment" @change="onEvidence" />
        <a
          v-if="evidence.previewUrl && evidence.mediaType === 'VIDEO'"
          :href="evidence.previewUrl"
          target="_blank"
          class="link"
        >
          Ver video
        </a>
        <img
          v-else-if="evidence.previewUrl"
          :src="evidence.previewUrl"
          class="thumb"
          alt="Evidencia"
        />
      </div>
    </SignatureModal>
  </section>
</template>

<style scoped>
.stack {
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
}

/* StatTile a dos columnas: en el telefono cabe la fila de turno sin-scroll. */
.stats {
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
}

.role-tag {
  margin-left: 0.45rem;
  font-size: 0.62rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.1em;
  color: var(--accent);
  vertical-align: middle;
}

.foot-note {
  font-size: 0.72rem;
  color: var(--muted);
  margin-right: auto;
}

.job-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
}

.job {
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
  padding: 0.7rem 0.75rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--surface-2);
}

.job__top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.6rem;
}

.job__ident {
  min-width: 0;
}

/* Placa o ticket en mono y destacado: es el dato que se compara con el papel. */
.job__plate {
  display: inline-block;
  font-family: var(--mono);
  font-size: 1.15rem;
  font-weight: 700;
  letter-spacing: 0.06em;
  color: var(--text);
  background: var(--accent-soft);
  border: 1px solid var(--accent-line);
  border-radius: var(--radius-sm);
  padding: 0.1rem 0.45rem;
}

.job__order {
  margin-top: 0.25rem;
  font-family: var(--mono);
  font-size: 0.72rem;
  color: var(--muted);
}

.job__idle {
  font-size: 0.76rem;
  color: var(--muted);
}

.facts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(96px, 1fr));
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
  font-size: 0.64rem;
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

.job__actions {
  display: flex;
  gap: 0.5rem;
}

.job__actions > * {
  flex: 1 1 auto;
  min-width: 0;
}

/* Objetivo tactil de campo: 44px en toda accion. */
.tap {
  min-height: 44px;
  min-width: 44px;
}

@media (min-width: 48rem) {
  .job__actions {
    justify-content: flex-end;
  }

  .job__actions > * {
    flex: 0 0 auto;
    min-width: 14rem;
  }
}

.media-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
}

.thumb {
  width: 56px;
  height: 56px;
  object-fit: cover;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
}

.link {
  color: var(--accent);
  font-size: 0.78rem;
  text-decoration: underline;
}
</style>