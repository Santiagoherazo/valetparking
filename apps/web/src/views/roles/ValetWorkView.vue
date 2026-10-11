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

import { computed, onMounted, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import type { AssignmentStatus } from '@valetparking/shared';
import Icon from '@/components/Icon.vue';
import UiButton from '@/components/ui/Button.vue';
import Card from '@/components/ui/Card.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import StatTile from '@/components/ui/StatTile.vue';
import StatusBadge from '@/components/StatusBadge.vue';
import DeliveryModal from '@/components/DeliveryModal.vue';
import CaptureMediaModal from '@/components/CaptureMediaModal.vue';
import EvidenceSections from '@/components/EvidenceSections.vue';
import { useAuthStore } from '@/stores/auth';
import { useDataStore } from '@/stores/data';
import { useOpsAction } from '@/composables/useOpsAction';
import { useGeoTracking } from '@/composables/useGeoTracking';
import { useDeliveryCheckout, type DeliveryTarget } from '@/composables/useDeliveryCheckout';
import {
  createParkingOperation,
  listOrderMedia,
  listParkingLots,
  setAssignmentStatus,
  uploadOrderMedia,
  type OrderMediaItem,
  type ParkingLotOption,
} from '@/core/operations';
import { dateTime, money } from '@/lib/format';
import { mediaProblem } from '@/lib/media';
import { notifyPush } from '@/lib/notifications';

const auth = useAuthStore();
const store = useDataStore();
const { dataset } = storeToRefs(store);
const { busy, error, notice, run, clear } = useOpsAction();
const { delivering, collectorOptions, openDelivery, confirmDelivery, buildTarget } =
  useDeliveryCheckout(run);

const branchId = computed(() => auth.profile?.branchId ?? null);

/* ------------------------- Seguimiento GPS (geocercas) --------------------- */

/** Parqueaderos de la sede con geocerca: son los que vigila el rastreo. */
const lots = ref<ParkingLotOption[]>([]);

async function loadLots(): Promise<void> {
  if (!store.live) return;
  try {
    lots.value = await listParkingLots(branchId.value);
  } catch {
    lots.value = [];
  }
}

/**
 * La sede acota las listas. Sin sede asignada (perfil incompleto) el filtro no
 * se relaja: en live no se listan filas de ninguna sede; en demo se ve todo.
 */
function inBranch(orderBranchId: string): boolean {
  if (branchId.value) return orderBranchId === branchId.value;
  return !store.live;
}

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
    if (!inBranch(order.branchId)) continue;
    if (!hasEntry(order.id)) continue;
    const item = order.items.find(
      (i) => serviceOf(i.serviceId)?.serviceType === 'PARKING' && !used.has(i.id),
    );
    if (!item) continue;
    const customer = dataset.value.customers.find((c) => c.id === order.userId);
    rows.push({
      orderId: order.id,
      orderNumber: order.orderNumber,
      itemId: item.id,
      vehicleId: order.vehicleId,
      plate: vehiclePlate(order.vehicleId),
      client: customer ? `${customer.name} ${customer.lastName}`.trim() : '—',
      phone: customer?.phone ?? '—',
    });
  }
  return rows.sort((a, b) => a.orderNumber.localeCompare(b.orderNumber));
});

async function takeKeys(row: PickupRow): Promise<void> {
  takingKeys.value = row;
}

async function confirmTakeKeys(payload: {
  file: File | null;
  mediaType: 'PHOTO' | 'VIDEO';
  note: string;
}): Promise<void> {
  const row = takingKeys.value;
  if (!row) return;
  // Doble clic en "Confirmar" del modal crearia dos parqueos para el mismo item.
  if (busy.value) return;
  const ok = await run(async () => {
    // La evidencia es opcional para el valet, pero cuando la hay se sube antes
    // de registrar el parqueo: si la subida falla (formato no admitido o
    // archivo muy grande) no queda un parqueo sin su video, y el siguiente
    // intento no choca con la unicidad por item.
    if (payload.file) {
      const badFile = mediaProblem(payload.file);
      if (badFile) throw new Error(badFile);
      await uploadOrderMedia({
        orderId: row.orderId,
        kind: 'VEHICLE',
        file: payload.file,
        mediaType: payload.mediaType,
        description: payload.note || 'Video de recepcion (valet)',
      });
    }
    await createParkingOperation({
      orderItemId: row.itemId,
      vehicleId: row.vehicleId,
      ticketCode: row.orderNumber,
    });
    return true as const;
  }, `Llaves recibidas · ${row.plate}`);
  if (ok) takingKeys.value = null;
}

/* ------------------- Ver el estado con el que llega el vehiculo ------------- */

const takingKeys = ref<PickupRow | null>(null);
const viewing = ref<{ orderNumber: string; plate: string; items: OrderMediaItem[] } | null>(null);
const analyzing = ref(false);

async function viewStatus(row: {
  orderId: string;
  orderNumber: string;
  plate: string;
}): Promise<void> {
  analyzing.value = true;
  try {
    const items = await listOrderMedia(row.orderId);
    viewing.value = { orderNumber: row.orderNumber, plate: row.plate, items };
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    analyzing.value = false;
  }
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

/**
 * Retiros asignados a este valet por el BANCO: la salida fue solicitada con un
 * conductor (el valet que va a buscar el vehiculo al parqueadero). Aparece en
 * EXIT_REQUESTED, antes de que el KEY la marque lista; al marcarla, el mismo
 * vehiculo pasa a `delegated` como entrega a cobrar.
 */
const retiros = computed<DeliveryTarget[]>(() =>
  dataset.value.parkingOperations
    .filter((op) => op.status === 'EXIT_REQUESTED')
    .filter((op) => orderOf(op.orderId)?.deliveryAssignedTo === auth.profile?.id)
    .map((op) => buildTarget(op))
    .sort((a, b) => a.orderNumber.localeCompare(b.orderNumber)),
);

async function advanceAssignment(id: string, current: AssignmentStatus): Promise<void> {
  const next = NEXT[current];
  if (!next) return;
  const ok = await run(() => setAssignmentStatus(id, next), `Asignacion: ${next}`);
  if (ok && next === 'ACCEPTED') {
    const a = mine.value.find((m) => m.id === id);
    const order = a ? orderOf(a.orderId) : undefined;
    if (auth.profile?.id) {
      void notifyPush({
        userIds: [auth.profile.id],
        title: 'Asignación aceptada',
        body: `Aceptaste ${order?.orderNumber ?? ''}`,
        url: '/',
      });
    }
  }
}

/* ------------------------------- Historial --------------------------------- */

const doneAssignments = computed(() =>
  mine.value.filter((a) => a.status === 'COMPLETED' || a.status === 'CANCELLED'),
);

/* ------------------------ Rastreo GPS de las geocercas --------------------- */

/** Orden que el valet atiende ahora, para colgar los eventos de la bitacora. */
const currentOrderId = computed(
  () =>
    delegated.value[0]?.orderId ??
    retiros.value[0]?.orderId ??
    pickups.value[0]?.orderId ??
    openAssignments.value[0]?.orderId ??
    null,
);

const hasActiveJob = computed(
  () =>
    pickups.value.length +
      openAssignments.value.length +
      retiros.value.length +
      delegated.value.length >
    0,
);

const geo = useGeoTracking({
  orderId: () => currentOrderId.value,
  branchId: () => branchId.value,
  userId: () => auth.profile?.id ?? null,
  lots: () => lots.value,
});
const {
  active: geoActive,
  error: geoError,
  insideLotId: geoInsideLotId,
  lastDistanceM: geoDistanceM,
} = geo;

/** Solo se rastrea cuando hay trabajo en curso y hay geocercas que vigilar. */
const trackingReady = computed(() => hasActiveJob.value && lots.value.length > 0);
watch(
  trackingReady,
  (on) => {
    if (on) geo.start();
    else geo.stop();
  },
  { immediate: true },
);

onMounted(loadLots);
</script>

<template>
  <section class="stack">
    <p v-if="store.live && geoActive" class="geo">
      <Icon name="pin" :size="13" />
      <span>Seguimiento GPS activo</span>
      <span v-if="geoInsideLotId" class="geo__state">· dentro del parqueadero</span>
      <span v-else-if="geoDistanceM != null" class="geo__state">
        · a {{ geoDistanceM }} m del parqueadero
      </span>
    </p>
    <p v-else-if="store.live && geoError" class="geo geo--warn">
      <Icon name="pin" :size="13" />
      <span>{{ geoError }} La bitácora del parqueadero no se registrará.</span>
    </p>
    <Card :level="1" icon="car" title="Traslados y entregas"
      hint="Recibe las llaves y lleva el vehículo al parqueadero.">
      <template #title><span class="role-tag">Valet</span></template>
      <div class="grid stats">
        <StatTile
          label="Por trasladar"
          :value="pickups.length"
          icon="car"
          tone="accent"
          hint="Llaves por recibir"
        />
        <StatTile
          label="Entregas delegadas"
          :value="delegated.length"
          icon="send"
          :tone="delegated.length ? 'warn' : 'neutral'"
          hint="Listas para entregar y cobrar"
        />
        <StatTile
          label="Retiros por recoger"
          :value="retiros.length"
          icon="car"
          :tone="retiros.length ? 'accent' : 'neutral'"
          hint="Salidas asignadas: ve al parqueadero"
        />
        <StatTile
          label="Traslados activos"
          :value="openAssignments.length"
          icon="arrow-right-left"
          tone="neutral"
          hint="Aceptar · iniciar · finalizar"
        />
        <StatTile
          label="Completados"
          :value="doneAssignments.length"
          icon="circle-check"
          tone="good"
          hint="Histórico del turno"
        />
      </div>
      <template #footer>
        <p class="foot-note">
          Última actualización: {{ dateTime(new Date().toISOString()) }}
        </p>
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

    <Card
      icon="key"
      title="Recibir llaves y llevar al parqueadero"
      :hint="`${pickups.length} por trasladar`"
    >
      <ul v-if="pickups.length" class="job-list">
        <li v-for="row in pickups" :key="row.itemId" class="job">
          <div class="job__top">
            <div class="job__ident">
              <p class="job__plate">{{ row.plate }}</p>
              <p class="job__order">Orden {{ row.orderNumber }}</p>
            </div>
            <UiButton
              class="tap"
              variant="outline"
              icon="eye"
              :loading="analyzing"
              :disabled="busy || !store.live"
              :aria-label="`Ver estado con el que ingreso ${row.plate}`"
              @click="viewStatus(row)"
            />
          </div>
          <p class="job__client">{{ row.client }}</p>
          <p class="job__line">
            <Icon name="phone" :size="14" />
            <span class="job__value">{{ row.phone }}</span>
          </p>
          <div class="job__actions">
            <UiButton
              class="tap"
              variant="primary"
              size="lg"
              icon="key"
              :disabled="busy || !store.live"
              @click="takeKeys(row)"
            >
              Recibir llaves
            </UiButton>
          </div>
        </li>
      </ul>
      <EmptyState
        v-else
        title="No hay vehículos listos para trasladar."
        hint="Cuando el BANCO registre el ingreso de un vehículo aparece aquí para recibir las llaves."
        icon="inbox"
      >
        <UiButton variant="outline" icon="refresh" @click="store.reload()">
          Actualizar
        </UiButton>
      </EmptyState>
    </Card>

    <Card
      v-if="retiros.length"
      icon="car"
      title="Retiros por recoger"
      hint="El BANCO te asignó estas salidas"
    >
      <ul class="job-list">
        <li v-for="row in retiros" :key="row.opId" class="job">
          <div class="job__top">
            <div class="job__ident">
              <p class="job__plate">{{ row.plate }}</p>
              <p class="job__order">Orden {{ row.orderNumber }}</p>
            </div>
            <StatusBadge status="EXIT_REQUESTED" />
          </div>
          <p class="job__client">{{ row.client }}</p>
          <p class="job__line">
            <Icon name="key" :size="14" />
            <span class="job__value">Recoge las llaves en el parqueadero. Cuando lo marquen listo podrás entregarlo y cobrar.</span>
          </p>
          <div class="job__actions">
            <UiButton variant="outline" icon="eye" :disabled="analyzing" @click="viewStatus(row)">
              Ver evidencia
            </UiButton>
            <UiButton variant="outline" icon="refresh" :disabled="busy" @click="store.reload()">
              Actualizar
            </UiButton>
          </div>
        </li>
      </ul>
    </Card>

    <Card
      v-if="delegated.length"
      icon="send"
      title="Entregas delegadas"
      hint="El BANCO te delego estas entregas"
    >
      <ul class="job-list">
        <li v-for="row in delegated" :key="row.opId" class="job">
          <div class="job__top">
            <div class="job__ident">
              <p class="job__plate">{{ row.plate }}</p>
              <p class="job__order">Orden {{ row.orderNumber }}</p>
            </div>
            <p class="job__money">
              <span class="job__money-label">Saldo</span>
              <span class="job__money-value">{{ money(row.due) }}</span>
              <span class="job__money-sub">Abonado {{ money(row.paid) }}</span>
            </p>
          </div>
          <p class="job__client">{{ row.client }}</p>
          <div class="job__actions">
            <UiButton variant="outline" icon="eye" :disabled="analyzing" @click="viewStatus(row)">
              Ver evidencia
            </UiButton>
            <UiButton
              class="tap"
              variant="primary"
              size="lg"
              icon="banknote"
              :disabled="busy || !store.live"
              @click="openDelivery(row)"
            >
              Entregar y cobrar
            </UiButton>
          </div>
        </li>
      </ul>
    </Card>

    <Card icon="users" title="Mis asignaciones" hint="Aceptar · iniciar · finalizar">
      <ul v-if="openAssignments.length" class="job-list">
        <li v-for="a in openAssignments" :key="a.id" class="job">
          <div class="job__top">
            <div class="job__ident">
              <p class="job__plate">{{ assignmentPlate(a.orderId) }}</p>
              <p class="job__order">Orden {{ orderOf(a.orderId)?.orderNumber ?? '—' }}</p>
            </div>
            <div class="job__badges">
              <span class="job__role">{{ a.assignmentRole }}</span>
              <StatusBadge :status="a.status" />
            </div>
          </div>
          <div v-if="NEXT[a.status]" class="job__actions">
            <UiButton
              class="tap"
              variant="primary"
              size="lg"
              icon="arrow-right-left"
              icon-position="right"
              :disabled="busy || !store.live"
              @click="advanceAssignment(a.id, a.status)"
            >
              {{ ACTION[a.status] }}
            </UiButton>
          </div>
        </li>
      </ul>
      <EmptyState
        v-else
        title="No tienes traslados asignados."
        hint="Cuando el BANCO te asigne un traslado aparece aquí para aceptar, iniciar y finalizar."
        icon="inbox"
      >
        <UiButton variant="outline" icon="refresh" @click="store.reload()">
          Actualizar
        </UiButton>
      </EmptyState>

      <details v-if="doneAssignments.length" class="history">
        <summary class="history__summary">
          <Icon name="clipboard" :size="15" />
          <span>Historial ({{ doneAssignments.length }})</span>
        </summary>
        <ul class="history__list">
          <li v-for="a in doneAssignments.slice(0, 10)" :key="a.id" class="history__item">
            <span class="history__plate">{{ assignmentPlate(a.orderId) }}</span>
            <span class="history__order">{{ orderOf(a.orderId)?.orderNumber ?? '—' }}</span>
            <StatusBadge :status="a.status" />
          </li>
        </ul>
      </details>
    </Card>

    <div v-if="viewing" class="overlay" @click.self="viewing = null">
      <div class="sheet" role="dialog" aria-modal="true" aria-label="Estado del vehículo">
        <header class="sheet__head">
          <div class="sheet__titles">
            <h2 class="sheet__title">Estado del vehículo</h2>
            <p class="sheet__sub">
              {{ viewing.plate }} · orden {{ viewing.orderNumber }} — revisa el vehículo, las
              pertenencias de valor y la firma del ingreso
            </p>
          </div>
          <UiButton
            class="tap"
            variant="ghost"
            icon="x"
            aria-label="Cerrar estado del vehículo"
            @click="viewing = null"
          />
        </header>
        <EvidenceSections :items="viewing.items" />
      </div>
    </div>

    <CaptureMediaModal
      v-if="takingKeys"
      title="Recibir llaves"
      subtitle="Video opcional del vehículo al recibir, para dejar constancia de su estado."
      hint="Si grabas, enfoca la carrocería completa. También puedes confirmar sin video."
      confirm-label="Confirmar recepción"
      :accept-video="true"
      :required="false"
      :server-error="error"
      @confirm="confirmTakeKeys"
      @cancel="takingKeys = null"
    />

    <DeliveryModal
      v-if="delivering"
      :title="`Entregar ${delivering.plate}`"
      :subtitle="`${delivering.client} · ${delivering.orderNumber}`"
      :total="delivering.total"
      :paid="delivering.paid"
      :due="delivering.due"
      :order-id="delivering.orderId"
      :me-id="auth.profile?.id ?? null"
      :me-label="auth.displayName"
      :staff="collectorOptions"
      :server-error="error"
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

/* StatTile a dos columnas: en el telefono cabe la fila de turno sin-scroll. */
.stats {
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
}

.geo {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  font-size: 0.74rem;
  color: var(--text-2);
  padding: 0.35rem 0.6rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--surface-2);
}

.geo__state {
  color: var(--muted);
}

.geo--warn {
  color: var(--warn);
  border-color: var(--warn);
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
  gap: 0.5rem;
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

/* La placa manda: es el dato que el valet reconoce a un golpe de vista. */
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

.job__client {
  font-size: 0.82rem;
  color: var(--text-2);
}

.job__line {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.76rem;
  color: var(--muted);
}

.job__value {
  font-family: var(--mono);
}

.job__badges {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 0.3rem;
}

.job__role {
  font-size: 0.68rem;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
}

.job__money {
  text-align: right;
  flex: none;
}

.job__money-label {
  display: block;
  font-size: 0.64rem;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
}

.job__money-value {
  font-family: var(--mono);
  font-size: 1rem;
  font-weight: 700;
  color: var(--warn);
}

.job__money-sub {
  display: block;
  font-family: var(--mono);
  font-size: 0.62rem;
  color: var(--muted);
}

.job__actions {
  display: flex;
  gap: 0.5rem;
}

.job__actions > * {
  flex: 1 1 auto;
  min-width: 0;
}

/* Objetivo tactil de campo: 44px en toda accion, incluso la de icono. */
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
    min-width: 13rem;
  }
}

.history {
  border-top: 1px solid var(--border);
  padding-top: 0.6rem;
}

.history__summary {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.74rem;
  color: var(--muted);
  cursor: pointer;
  min-height: 44px;
}

.history__list {
  list-style: none;
  margin: 0.4rem 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}

.history__item {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.35rem 0.5rem;
  border-radius: var(--radius-sm);
  background: var(--surface-2);
  font-size: 0.76rem;
}

.history__plate {
  font-family: var(--mono);
  font-weight: 600;
  color: var(--text-2);
}

.history__order {
  font-family: var(--mono);
  color: var(--muted);
  margin-right: auto;
}

.overlay {
  position: fixed;
  inset: 0;
  z-index: 60;
  background: rgba(6, 8, 12, 0.7);
  display: grid;
  place-items: center;
  padding: 1rem;
}

.sheet {
  width: min(560px, 100%);
  max-height: 92vh;
  overflow-y: auto;
  background: var(--surface);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-xl);
  box-shadow: var(--shadow-pop);
  padding: 1rem;
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
}

.sheet__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.8rem;
}

.sheet__titles {
  min-width: 0;
}

.sheet__title {
  font-size: 1rem;
}

.sheet__sub {
  margin-top: 0.15rem;
  font-size: 0.74rem;
  color: var(--muted);
}
</style>