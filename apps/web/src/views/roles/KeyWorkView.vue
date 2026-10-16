<script setup lang="ts">
/**
 * Estacion de trabajo del KEY: parqueadero.
 *
 * Administra las llaves y los tickets: recibe el vehiculo del valet (captura la
 * foto de la placa y quien lo ingresa), lo estaciona y lo marca listo cuando el
 * banco solicita el retiro. La salida la pide el banco, no el parqueadero: aqui
 * no se pide firma.
 */

import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { storeToRefs } from 'pinia';
import type { ParkingOperationStatus } from '@valetparking/shared';
import Icon from '@/components/Icon.vue';
import UiButton from '@/components/ui/Button.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import StatTile from '@/components/ui/StatTile.vue';
import StatRail from '@/components/ui/StatRail.vue';
import StatusBadge from '@/components/StatusBadge.vue';
import PlateTag from '@/components/PlateTag.vue';
import CarTop from '@/components/CarTop.vue';
import SlotPicker from '@/components/SlotPicker.vue';
import { useAuthStore } from '@/stores/auth';
import { useDataStore } from '@/stores/data';
import { useOpsAction } from '@/composables/useOpsAction';
import { useNow } from '@/composables/useNow';
import {
  createAssignment,
  createParkingOperation,
  listAssignableValets,
  setOrderDeliveryAssignment,
  setOrderItemStatus,
  setParkingOperationSpace,
  setParkingOperationStatus,
  uploadOrderMedia,
  type AssignableValet,
} from '@/core/operations';
import { notifyPush } from '@/lib/notifications';
import { required, validate, type Check } from '@/lib/validation';
import { duration, time } from '@/lib/format';

const auth = useAuthStore();
const store = useDataStore();
const { dataset } = storeToRefs(store);
const { busy, error, notice, run } = useOpsAction();

const now = useNow();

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
  EXIT_REQUESTED: 'READY_FOR_DELIVERY',
  DELIVERED: 'COMPLETED',
};
const ACTION: Partial<Record<ParkingOperationStatus, string>> = {
  EXIT_REQUESTED: 'Marcar listo',
  DELIVERED: 'Completar',
};

const spaceFor = reactive<Record<string, string>>({});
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

const receiving = ref<ParkRow | null>(null);
const valetId = ref('');
const platePhoto = ref<File | null>(null);
const platePreview = ref<string | null>(null);
const modalError = ref<string | null>(null);
const modalErrors = ref<string[]>([]);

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

/** Busca por placa sin importar guiones, espacios ni mayusculas. */
const search = ref('');
const needle = computed(() => search.value.trim().toUpperCase().replace(/[\s.-]/g, ''));

const matches = (plate: string) =>
  needle.value === '' || plate.toUpperCase().replace(/[\s.-]/g, '').includes(needle.value);

const parkableFiltered = computed(() => parkable.value.filter((row) => matches(row.plate)));

const activeOperationsFiltered = computed(() =>
  activeOperations.value.filter((op) =>
    matches(vehicleOf(op.vehicleId)?.plate ?? op.ticketCode ?? ''),
  ),
);

function openReceive(row: ParkRow): void {
  resetPhoto();
  modalError.value = null;
  modalErrors.value = [];
  // Si el item ya tiene valet, se deja elegido para no perder la asignacion.
  valetId.value = liveValetOf(row.itemId) ?? '';
  receiving.value = row;
}

function onPlatePhoto(event: Event): void {
  const file = (event.target as HTMLInputElement).files?.[0] ?? null;
  if (platePreview.value) URL.revokeObjectURL(platePreview.value);
  platePhoto.value = file;
  platePreview.value = file ? URL.createObjectURL(file) : null;
}

function resetPhoto(): void {
  if (platePreview.value) URL.revokeObjectURL(platePreview.value);
  platePhoto.value = null;
  platePreview.value = null;
}

onBeforeUnmount(resetPhoto);

function closeReceive(): void {
  // Tocar fuera no puede borrar la foto de placa ya capturada sin avisar.
  if (platePhoto.value && !window.confirm('Hay una foto de placa sin guardar. ¿Descartarla?')) return;
  receiving.value = null;
  valetId.value = '';
  resetPhoto();
  modalError.value = null;
  modalErrors.value = [];
}

/** Validacion del modal: quien ingresa (si hay valets) y foto de la placa. */
function confirmReceipt(): void {
  const checks: Check[] = [];
  if (valets.value.length > 0) checks.push(required('valetId', 'Quién ingresa el vehículo', valetId.value));
  checks.push(required('platePhoto', 'Foto de la placa', platePhoto.value));
  const result = validate(checks);
  if (!result.ok) {
    modalErrors.value = result.keys;
    modalError.value = result.message;
    return;
  }
  modalErrors.value = [];
  modalError.value = null;
  void confirmPark({ valetId: valetId.value, platePhoto: platePhoto.value });
}

async function confirmPark(payload: { valetId: string; platePhoto: File | null }): Promise<void> {
  const row = receiving.value;
  if (!row) return;
  const spaceId = spaceFor[row.itemId] || null;
  const file = payload.platePhoto;

  // Un solo run(): todas las etapas se encadenan y el modal solo se cierra (y
  // la fila se da por atendida) si la cadena completa terminó bien. Antes
  // cada etapa corría con run() sin revisar el resultado y el modal se
  // cerraba aunque el parqueo hubiera fallado.
  const ok = await run(async () => {
    if (file) {
      await uploadOrderMedia({
        orderId: row.orderId,
        kind: 'VEHICLE',
        file,
        mediaType: 'PHOTO',
        description: 'Foto de la placa',
      });
    }

    const existingId = row.operationId;
    const opId = existingId
      ? await setParkingOperationSpace(existingId, spaceId).then(() => existingId)
      : await createParkingOperation({
          orderItemId: row.itemId,
          vehicleId: row.vehicleId,
          parkingSpaceId: spaceId,
          ticketCode: row.orderNumber,
        });

    await setParkingOperationStatus(opId, 'PARKED');

    const staffId = payload.valetId || null;
    if (staffId && staffId !== liveValetOf(row.itemId)) {
      await createAssignment({
        orderItemId: row.itemId,
        staffId,
        assignmentRole: 'VALET',
      });
    }
    return true;
  }, 'Vehículo recibido en parqueadero', {
    action: 'key.receive_parking',
    module: 'parking',
    entityType: 'order_item',
    entityId: row.itemId,
    detail: { plate: row.plate, orderId: row.orderId, spaceId },
    kind: 'user_action',
    status: 'success',
  });

  if (ok) closeReceive();
}

async function advance(op: { id: string; status: ParkingOperationStatus; orderItemId: string }): Promise<void> {
  const next = NEXT[op.status];
  if (!next) return;
  const ok = await run(() => setParkingOperationStatus(op.id, next), `Parqueo: ${next}`, {
    action: 'parking.status_change',
    module: 'parking',
    entityType: 'parking_operation',
    entityId: op.id,
    detail: { to: next, from: op.status },
    kind: 'user_action',
    status: 'success',
  });
  if (ok && next === 'COMPLETED') {
    await run(() => setOrderItemStatus(op.orderItemId, 'COMPLETED'), 'Servicio completado', {
      action: 'order.item_complete',
      module: 'orders',
      entityType: 'order_item',
      entityId: op.orderItemId,
      detail: {},
      kind: 'user_action',
      status: 'success',
    });
  }
}

/* --------------------------- Marcar listo (retiro) ------------------------- */

/**
 * El retiro lo pide el BANCO, pero el conductor que trae el vehiculo de vuelta
 * al punto de entrega se asigna aqui, al marcarlo listo. Elegirlo avisa al
 * BANCO quien va en camino.
 */
interface ReadyRow {
  opId: string;
  orderId: string;
  plate: string;
  orderNumber: string;
}

const readying = ref<ReadyRow | null>(null);
const driverId = ref('');
const readyError = ref<string | null>(null);

/** Boton de la tarjeta: el retiro pide conductor antes de avanzar. */
function primaryAction(op: {
  id: string;
  orderId: string;
  vehicleId: string;
  status: ParkingOperationStatus;
  orderItemId: string;
}): void {
  if (op.status === 'EXIT_REQUESTED') {
    openReady(op);
    return;
  }
  void advance(op);
}

function openReady(op: { id: string; orderId: string; vehicleId: string }): void {
  readyError.value = null;
  // Si el BANCO ya habia delegado la entrega, se respeta su eleccion.
  driverId.value = orderOf(op.orderId)?.deliveryAssignedTo ?? '';
  readying.value = {
    opId: op.id,
    orderId: op.orderId,
    plate: vehicleOf(op.vehicleId)?.plate ?? '—',
    orderNumber: orderOf(op.orderId)?.orderNumber ?? '—',
  };
}

function closeReady(): void {
  readying.value = null;
  driverId.value = '';
  readyError.value = null;
}

/** Avisa (best-effort) a los BANCO de la sede quien lleva el vehiculo. */
function notifyBancoOfDriver(row: ReadyRow, driverName: string): void {
  const order = orderOf(row.orderId);
  const branch = order?.branchId ?? branchId.value;
  const userIds = dataset.value.users
    .filter((u) => u.roles.includes('BANCO'))
    .filter((u) => !branch || u.branchId === branch)
    .map((u) => u.id);
  if (userIds.length === 0) return;
  void notifyPush({
    userIds,
    title: 'Conductor asignado al retiro',
    body: `${driverName} lleva el vehículo ${row.plate} (orden ${row.orderNumber}) al punto de entrega.`,
    url: '/',
  });
}

async function confirmReady(): Promise<void> {
  const row = readying.value;
  if (!row) return;
  if (!driverId.value) {
    readyError.value = 'Selecciona quién lleva el vehículo al punto de entrega.';
    return;
  }
  readyError.value = null;
  const driver = valetName(driverId.value);
  const ok = await run(async () => {
    await setOrderDeliveryAssignment(row.orderId, driverId.value);
    await setParkingOperationStatus(row.opId, 'READY_FOR_DELIVERY');
    return true;
  }, `Listo para entrega · ${row.plate}`);
  if (ok) {
    notifyBancoOfDriver(row, driver);
    readying.value = null;
    driverId.value = '';
  }
}

function elapsed(entryAt: string | null): string {
  if (!entryAt) return '—';
  const minutes = Math.max(0, Math.round((now.value.getTime() - new Date(entryAt).getTime()) / 60000));
  return duration(minutes);
}

/* ------------------------------- UI: estado -------------------------------- */

const tab = ref<'park' | 'yard'>('park');
const pickerRow = ref<ParkRow | null>(null);
</script>

<template>
  <section class="stack">
    <header class="hero">
      <div class="hero__top">
        <div>
          <span class="hero__tag">Key · {{ branchName }}</span>
          <p class="hero__num">{{ parkable.length + activeOperations.length }}</p>
          <p class="hero__label">vehículos a tu cargo</p>
        </div>
      </div>
      <StatRail>
        <StatTile label="Por estacionar" :value="parkable.length" icon="circle-parking" tone="ink" hint="Llaves por recibir" />
        <StatTile label="En patio" :value="activeOperations.length" icon="parking" tone="accent" hint="Tickets activos" />
        <StatTile label="Salidas solicitadas" :value="activeOperations.filter((op) => op.status === 'EXIT_REQUESTED').length"
          icon="timer" tone="warn" hint="Marcarlas listas" />
        <StatTile label="Listos para entrega" :value="activeOperations.filter((op) => op.status === 'READY_FOR_DELIVERY').length"
          icon="circle-check" tone="good" hint="Esperando al valet" />
        <StatTile label="Espacios libres" :value="availableSpaces.length" icon="warehouse" tone="neutral" hint="Disponibles ahora" />
      </StatRail>
    </header>

    <p v-if="!store.live" class="banner banner--info">
      Las acciones operativas requieren el modo live (Supabase configurado).
    </p>
    <p v-if="error" class="banner banner--error">{{ error }}</p>
    <p v-else-if="notice" class="banner banner--ok">{{ notice }}</p>

    <nav class="tabs" role="tablist" aria-label="Secciones de trabajo">
      <button type="button" role="tab" class="tab" :class="{ 'tab--on': tab === 'park' }"
        :aria-selected="tab === 'park'" @click="tab = 'park'">
        <span>Por estacionar</span><span class="tab__count">{{ parkable.length }}</span>
      </button>
      <button type="button" role="tab" class="tab" :class="{ 'tab--on': tab === 'yard' }"
        :aria-selected="tab === 'yard'" @click="tab = 'yard'">
        <span>Patio</span><span class="tab__count">{{ activeOperations.length }}</span>
      </button>
    </nav>

    <label class="field search-field">
      <span class="field__label"><Icon name="search" :size="13" /> Buscar por placa</span>
      <input v-model="search" class="input" type="search" inputmode="text" autocomplete="off"
        placeholder="ABC123 (sin guiones)" />
    </label>

    <!-- Por estacionar -->
    <ul v-if="tab === 'park' && parkableFiltered.length" class="job-list">
      <li v-for="row in parkableFiltered" :key="row.itemId" class="job">
        <div class="job__head">
          <div class="job__car"><CarTop /></div>
          <div class="job__ident">
            <PlateTag :plate="row.plate" size="lg" />
            <p class="job__order">Orden {{ row.orderNumber }}</p>
          </div>
          <StatusBadge :status="row.operationId ? 'RECEIVED' : 'PENDING'"
            :label="row.operationId ? 'Llaves recibidas' : 'Sin recibir'" />
        </div>
        <button type="button" class="slotbtn" @click="pickerRow = row">
          <Icon name="pin" :size="16" />
          <span class="slotbtn__txt">
            <span class="slotbtn__label">Plaza</span>
            <span class="slotbtn__val">{{ spaceOf(spaceFor[row.itemId] || null)?.code ?? 'Sin asignar' }}</span>
          </span>
          <span class="slotbtn__go">Elegir plaza <Icon name="chevron-right" :size="16" /></span>
        </button>
        <UiButton class="job__primary" variant="primary" size="lg" full-width icon="parking"
          :disabled="busy || !store.live" @click="openReceive(row)">
          Recibir y estacionar
        </UiButton>
      </li>
    </ul>
    <EmptyState v-else-if="tab === 'park'"
      :title="needle ? 'Ningún vehículo coincide con la búsqueda.' : 'No hay vehículos pendientes de estacionar.'"
      :hint="needle ? 'Revisa la placa o borra la búsqueda para ver todos.' : 'Cuando el valet entregue las llaves de un vehículo aparece aquí para asignarle espacio.'"
      icon="inbox" />

    <!-- Patio -->
    <ul v-if="tab === 'yard' && activeOperationsFiltered.length" class="job-list">
      <li v-for="op in activeOperationsFiltered" :key="op.id" class="job">
        <div class="job__head">
          <div class="job__car"><CarTop /></div>
          <div class="job__ident">
            <PlateTag :plate="vehicleOf(op.vehicleId)?.plate ?? '—'" size="lg" />
            <p class="job__order">Ticket {{ op.ticketCode ?? '—' }} · orden {{ orderOf(op.orderId)?.orderNumber ?? '—' }}</p>
          </div>
          <StatusBadge :status="op.status" />
        </div>
        <dl class="facts">
          <div v-if="orderOf(op.orderId)?.deliveryAssignedTo" class="facts__item">
            <dt class="facts__label"><Icon name="user" :size="13" /> Retiro · conductor</dt>
            <dd class="facts__value">{{ valetName(orderOf(op.orderId)?.deliveryAssignedTo) }}</dd>
          </div>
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
        <UiButton v-if="NEXT[op.status]" class="job__primary" variant="primary" size="lg" full-width
          :icon="op.status === 'EXIT_REQUESTED' ? 'check' : op.status === 'DELIVERED' ? 'circle-check' : 'send'"
          :disabled="busy || !store.live" @click="primaryAction(op)">
          {{ ACTION[op.status] }}
        </UiButton>
        <p v-else class="job__idle">Sin acción pendiente</p>
      </li>
    </ul>
    <EmptyState v-else-if="tab === 'yard'"
      :title="needle ? 'Ningún ticket coincide con la búsqueda.' : 'Sin vehículos en el parqueadero.'"
      :hint="needle ? 'Revisa la placa o borra la búsqueda para ver todos.' : 'Cuando el valet deje un vehículo en el patio aparece aquí su ticket de salida.'"
      icon="parking" />

    <SlotPicker
      :open="pickerRow !== null"
      :model-value="pickerRow ? spaceFor[pickerRow.itemId] ?? '' : ''"
      :plate="pickerRow?.plate ?? ''"
      :branch-id="branchId"
      @update:open="(v: boolean) => { if (!v) pickerRow = null; }"
      @update:model-value="(v: string) => { if (pickerRow) spaceFor[pickerRow.itemId] = v; }"
    />

    <div v-if="receiving" class="modal" @click.self="closeReceive">
      <div class="modal__box">
        <header class="modal__head">
          <div>
            <h3>Recibir y estacionar</h3>
            <p class="modal__sub">{{ receiving.plate }} · quien ingresa el vehículo y foto de la placa</p>
          </div>
          <button type="button" class="modal__x" @click="closeReceive">×</button>
        </header>

        <label class="field" :class="{ 'field--invalid': modalErrors.includes('valetId') }">
          <span class="field__label">Quién ingresa el vehículo *</span>
          <select
            v-if="valets.length > 0"
            v-model="valetId"
            class="input"
          >
            <option value="" disabled>Seleccione...</option>
            <option v-for="v in valets" :key="v.id" :value="v.id">
              {{ v.name }} {{ v.lastName }}
            </option>
          </select>
          <span v-else class="hint-note">Sin valets disponibles en la sede.</span>
          <span v-if="liveValetOf(receiving.itemId)" class="hint-note">
            Ya asignado a {{ valetName(liveValetOf(receiving.itemId)) }}
          </span>
        </label>

        <label class="field" :class="{ 'field--invalid': modalErrors.includes('platePhoto') }">
          <span class="field__label">Foto de la placa *</span>
          <span class="field__row">
            <input class="input" type="file" accept="image/*" capture="environment" @change="onPlatePhoto" />
          </span>
          <img v-if="platePreview" :src="platePreview" class="thumb thumb--plate" alt="Foto de la placa" />
          <span class="hint-note">Toma una foto en la que se lea la placa del vehículo.</span>
        </label>

        <p v-if="modalError" class="banner banner--error" role="alert">{{ modalError }}</p>
        <p v-if="error" class="banner banner--error" role="alert">{{ error }}</p>

        <footer class="modal__foot">
          <UiButton variant="secondary" @click="closeReceive">Cancelar</UiButton>
          <UiButton variant="primary" icon="parking" :loading="busy" @click="confirmReceipt">
            Recibir vehículo
          </UiButton>
        </footer>
      </div>
    </div>

    <div v-if="readying" class="modal" @click.self="closeReady">
      <div class="modal__box">
        <header class="modal__head">
          <div>
            <h3>Marcar listo para entrega</h3>
            <p class="modal__sub">{{ readying.plate }} · quién lo lleva al punto de entrega</p>
          </div>
          <button type="button" class="modal__x" @click="closeReady">×</button>
        </header>

        <label class="field" :class="{ 'field--invalid': readyError !== null }">
          <span class="field__label">Conductor que lo lleva *</span>
          <select v-if="valets.length > 0" v-model="driverId" class="input">
            <option value="" disabled>Seleccione...</option>
            <option v-for="v in valets" :key="v.id" :value="v.id">
              {{ v.name }} {{ v.lastName }}
            </option>
          </select>
          <span v-else class="hint-note">Sin valets disponibles en la sede.</span>
          <span class="hint-note">Se avisará al BANCO quién lleva el vehículo.</span>
        </label>

        <p v-if="readyError" class="banner banner--error" role="alert">{{ readyError }}</p>
        <p v-if="error" class="banner banner--error" role="alert">{{ error }}</p>

        <footer class="modal__foot">
          <UiButton variant="secondary" @click="closeReady">Cancelar</UiButton>
          <UiButton variant="primary" icon="check" :loading="busy" @click="confirmReady">
            Marcar listo
          </UiButton>
        </footer>
      </div>
    </div>
  </section>
</template>

<style scoped>
.stack {
  display: flex;
  flex-direction: column;
  gap: 1rem;
  padding-bottom: calc(1rem + var(--safe-bottom));
}

.hero {
  background: var(--ink);
  color: var(--on-ink);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-soft);
  padding: 1rem 1.2rem 0.6rem;
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}

:root[data-theme='dark'] .hero {
  border: 1px solid var(--border);
}

.hero__top {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 0.6rem;
}

.hero__tag {
  font-size: 0.66rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.1em;
  color: var(--on-ink-muted);
}

.hero__num {
  font-size: 2.6rem;
  line-height: 1;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  margin-top: 0.3rem;
}

.hero__label {
  font-size: 0.82rem;
  color: var(--on-ink-muted);
}

.tabs {
  display: flex;
  gap: 0.5rem;
  overflow-x: auto;
  margin: 0 -1.2rem;
  padding: 0.15rem 1.2rem;
  scrollbar-width: none;
}

.tabs::-webkit-scrollbar {
  display: none;
}

.tab {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  min-height: var(--tap);
  padding: 0 0.9rem;
  border: 0;
  border-radius: var(--radius-pill);
  background: var(--surface-2);
  color: var(--text-2);
  font: inherit;
  font-size: 0.88rem;
  font-weight: 700;
  cursor: pointer;
}

.tab--on {
  background: var(--ink);
  color: var(--on-ink);
}

.tab__count {
  min-width: 1.4rem;
  padding: 0.05rem 0.4rem;
  border-radius: var(--radius-pill);
  background: var(--surface);
  color: var(--text);
  font-size: 0.74rem;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.tab--on .tab__count {
  background: var(--accent);
  color: var(--on-accent, #fff);
}

.job-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
}

.job {
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
  padding: 1rem;
  border-radius: var(--radius-lg);
  background: var(--surface);
  box-shadow: var(--shadow-soft);
}

:root[data-theme='dark'] .job {
  border: 1px solid var(--border);
}

.job__head {
  display: flex;
  align-items: center;
  gap: 0.75rem;
}

.job__car {
  flex: none;
  width: 1.7rem;
}

.job__ident {
  flex: 1;
  min-width: 0;
}

.job__order {
  margin-top: 0.35rem;
  font-family: var(--mono);
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
  color: var(--muted);
}

.job__client {
  font-size: 1rem;
  font-weight: 700;
  color: var(--text);
}

.job__line {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  font-size: 0.82rem;
  color: var(--muted);
}

.job__value {
  font-family: var(--mono);
}

.job__role {
  font-size: 0.7rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
}

.job__money {
  display: flex;
  align-items: baseline;
  gap: 0.6rem;
  flex-wrap: wrap;
}

.job__money-label {
  font-size: 0.68rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
}

.job__money-value {
  font-family: var(--mono);
  font-size: 1.3rem;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  color: var(--warn);
}

.job__money-sub {
  font-family: var(--mono);
  font-size: 0.72rem;
  color: var(--muted);
}

.job__primary {
  min-height: var(--control-h);
  border-radius: var(--radius-pill);
}

.job__row {
  display: flex;
  gap: 0.6rem;
}

.job__row > * {
  flex: 1 1 0;
  min-width: 0;
}

.tap {
  min-height: var(--tap);
  min-width: var(--tap);
  border-radius: var(--radius-pill);
}

.search-field {
  margin: 0;
}

.slotbtn {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  min-height: var(--tap);
  width: 100%;
  padding: 0.5rem 0.9rem;
  border: 0;
  border-radius: var(--radius-pill);
  background: var(--surface-2);
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.slotbtn__txt {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
}

.slotbtn__label {
  font-size: 0.66rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--muted);
}

.slotbtn__val {
  font-weight: 800;
}

.slotbtn__go {
  display: inline-flex;
  align-items: center;
  font-size: 0.82rem;
  font-weight: 700;
  color: var(--accent-text);
}

.job__idle {
  text-align: center;
  font-size: 0.82rem;
  color: var(--muted);
}

.facts {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.6rem 1rem;
  margin: 0;
}

.facts__label {
  display: flex;
  align-items: center;
  gap: 0.3rem;
  font-size: 0.7rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
}

.facts__value {
  margin: 0.15rem 0 0;
  font-size: 0.95rem;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.thumb {
  width: 56px;
  height: 56px;
  object-fit: cover;
  border-radius: var(--radius-sm);
}

.thumb--plate {
  width: 104px;
  height: 72px;
}

.modal {
  position: fixed;
  inset: 0;
  background: var(--overlay);
  display: flex;
  align-items: flex-end;
  justify-content: center;
  z-index: 60;
}

.modal__box {
  width: 100%;
  max-width: 480px;
  max-height: 92dvh;
  overflow-y: auto;
  background: var(--surface);
  border-radius: var(--radius-xl) var(--radius-xl) 0 0;
  padding: 1.25rem 1.25rem calc(1.25rem + var(--safe-bottom));
  display: flex;
  flex-direction: column;
  gap: 0.8rem;
  box-shadow: var(--shadow-pop);
}

:root[data-theme='dark'] .modal__box {
  border: 1px solid var(--border);
  border-bottom: none;
}

.modal__box .input {
  min-height: var(--tap);
  border-radius: var(--radius-pill);
}

.modal__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.8rem;
}

.modal__head h3 {
  margin: 0;
  font-size: 1.15rem;
  font-weight: 800;
}

.modal__sub {
  font-size: 0.82rem;
  color: var(--muted);
  margin-top: 0.2rem;
}

.modal__x {
  display: grid;
  place-items: center;
  flex: none;
  width: var(--tap);
  height: var(--tap);
  background: var(--surface-2);
  border: 0;
  border-radius: var(--radius-pill);
  color: var(--text-2);
  cursor: pointer;
  font-size: 1.4rem;
  line-height: 1;
}

.modal__foot {
  display: flex;
  gap: 0.6rem;
  margin-top: 0.3rem;
}

.modal__foot > * {
  flex: 1;
  min-height: var(--control-h);
}

@media (min-width: 640px) {
  .modal {
    align-items: center;
    padding: 1rem;
  }

  .modal__box {
    border-radius: var(--radius-xl);
    padding-bottom: 1.25rem;
  }
}
</style>
