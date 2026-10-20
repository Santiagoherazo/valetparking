<script setup lang="ts">
/**
 * Estacion de trabajo del KEY: parqueadero.
 *
 * Aqui se da salida al vehiculo del parqueadero (EXIT_REQUESTED ->
 * READY_FOR_DELIVERY), asignando quien lo lleva al punto de entrega: al valet
 * elegido le llega un push con la instruccion (de donde recoge las llaves y a
 * que punto las lleva) y el BANCO queda avisado de quien va en camino. El retiro
 * NO se pide aqui: lo solicita el BANCO cuando el cliente pide su carro (esa es
 * otra funcion, PARKED -> EXIT_REQUESTED), y mientras no haya solicitud el
 * ticket solo espera. El valet recibe el vehiculo y confirma el parqueo en el
 * parqueadero; no hay plazas que asignar. Aqui no se pide firma.
 */

import { computed, onBeforeUnmount, onMounted, ref, watchEffect } from 'vue';
import { storeToRefs } from 'pinia';
import type { ParkingOperationStatus } from '@valetparking/shared';
import Icon from '@/components/Icon.vue';
import UiButton from '@/components/ui/Button.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import Pager from '@/components/ui/Pager.vue';
import StatTile from '@/components/ui/StatTile.vue';
import StatRail from '@/components/ui/StatRail.vue';
import StatusBadge from '@/components/StatusBadge.vue';
import PlateTag from '@/components/PlateTag.vue';
import CarTop from '@/components/CarTop.vue';
import { useAuthStore } from '@/stores/auth';
import { useDataStore } from '@/stores/data';
import { useOpsAction } from '@/composables/useOpsAction';
import { useNow } from '@/composables/useNow';
import { usePager } from '@/composables/usePager';
import { sectionCounts, useSection } from '@/lib/role-nav';
import type { DemoParkingOperation } from '@/data/types';
import {
  listAssignableValets,
  listParkingLots,
  listStations,
  setOrderDeliveryAssignment,
  setParkingOperationStatus,
  type AssignableValet,
  type ParkingLotOption,
  type StationOption,
} from '@/core/operations';
import { NOTICES, sendNotice } from '@/lib/notice-catalog';
import { ACTIVE_PHASE_LABEL, activeVehicleOf } from '@/lib/valet-load';
import { dateTime, duration, time } from '@/lib/format';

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

/**
 * Solo una transicion es del parqueadero: dar salida al vehiculo cuya retirada
 * ya pidio el BANCO (EXIT_REQUESTED -> READY_FOR_DELIVERY). El paso
 * PARKED -> EXIT_REQUESTED es "Solicitar retiro" y lo hace el BANCO cuando el
 * cliente pide su carro: no se repite aqui.
 */

const valets = ref<AssignableValet[]>([]);
const lots = ref<ParkingLotOption[]>([]);
const stations = ref<StationOption[]>([]);

/** Parqueadero de la sede: aqui ya no se asignan plazas, solo el parqueadero. */
const parkingLotName = computed(
  () => lots.value.find((l) => l.isActive)?.name ?? lots.value[0]?.name ?? branchName.value,
);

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
  try {
    lots.value = await listParkingLots(branchId.value);
  } catch {
    lots.value = [];
  }
  try {
    stations.value = await listStations(branchId.value);
  } catch {
    // Sin los puntos de referencia el aviso al valet cae al texto del lugar de
    // entrega (o a "el punto de entrega"): no vale la pena romper la vista.
    stations.value = [];
  }
});

const valetName = (id: string | null | undefined): string => {
  if (!id) return '—';
  const hit = valets.value.find((s) => s.id === id) ?? dataset.value.users.find((u) => u.id === id);
  return hit ? `${hit.name} ${hit.lastName}`.replace(/\s+/g, ' ').trim() : '—';
};

const vehicleOf = (id: string) => dataset.value.vehicles.find((v) => v.id === id);
const orderOf = (id: string) => dataset.value.orders.find((o) => o.id === id);
const spaceOf = (id: string | null) => (id ? dataset.value.spaces.find((s) => s.id === id) : undefined);

const ordersById = computed(() => new Map(dataset.value.orders.map((o) => [o.id, o] as const)));

const activeOperations = computed(() =>
  [...dataset.value.parkingOperations]
    .filter(
      (op) =>
        op.status !== 'DELIVERED' &&
        op.status !== 'COMPLETED' &&
        op.status !== 'CANCELLED',
    )
    // Sin el filtro de sede, el operador veria
    // activas de otras sedes rotuladas con el encabezado de la suya.
    .filter((op) => {
      const order = ordersById.value.get(op.orderId);
      return order ? inBranch(order.branchId) : false;
    })
    .sort((a, b) => (a.entryAt ?? '').localeCompare(b.entryAt ?? '')),
);

/** Ultima marca de tiempo de una operacion entregada. */
function lastMoveAt(op: DemoParkingOperation): string {
  return op.exitAt ?? op.readyAt ?? op.exitRequestedAt ?? op.parkedAt ?? op.entryAt ?? '';
}

/**
 * Vehiculos ya entregados por el valet: salen del patio y quedan aqui. Se
 * incluye COMPLETED por las operaciones cerradas por el flujo anterior.
 */
const historyOperations = computed(() =>
  dataset.value.parkingOperations
    .filter((op) => op.status === 'DELIVERED' || op.status === 'COMPLETED')
    .filter((op) => {
      const order = ordersById.value.get(op.orderId);
      return order ? inBranch(order.branchId) : false;
    })
    .sort((a, b) => lastMoveAt(b).localeCompare(lastMoveAt(a))),
);

/** Busca por placa sin importar guiones ni mayusculas. */
const search = ref('');
const needle = computed(() => search.value.trim().toUpperCase().replace(/[\s.-]/g, ''));

const matches = (plate: string) =>
  needle.value === '' || plate.toUpperCase().replace(/[\s.-]/g, '').includes(needle.value);

const activeOperationsFiltered = computed(() =>
  activeOperations.value.filter((op) =>
    matches(vehicleOf(op.vehicleId)?.plate ?? op.ticketCode ?? ''),
  ),
);

const historyFiltered = computed(() =>
  historyOperations.value.filter((op) =>
    matches(vehicleOf(op.vehicleId)?.plate ?? op.ticketCode ?? ''),
  ),
);

/** Tiempo que el vehiculo estuvo en el parqueadero. */
function stay(entryAt: string | null, exitAt: string | null): string {
  if (!entryAt || !exitAt) return '—';
  const minutes = Math.max(
    0,
    Math.round((new Date(exitAt).getTime() - new Date(entryAt).getTime()) / 60000),
  );
  return duration(minutes);
}

/* --------------------------- UI: patio / historial ------------------------- */

type TabId = 'patio' | 'history';
const tab = useSection<TabId>(['patio', 'history'] as const, 'patio');

const historyTopRef = ref<HTMLElement | null>(null);
const {
  page: historyPage,
  pageCount: historyPageCount,
  paged: historyPaged,
  next: historyNext,
  prev: historyPrev,
} = usePager(historyFiltered, 6, { top: () => historyTopRef.value });

watchEffect(() => {
  sectionCounts.patio = activeOperations.value.length;
  sectionCounts.history = 0;
});
onBeforeUnmount(() => {
  delete sectionCounts.patio;
  delete sectionCounts.history;
});

/* -------------------------- Dar salida (retiro pedido) --------------------- */

/**
 * Dar salida es EXIT_REQUESTED -> READY_FOR_DELIVERY: el vehiculo sale del
 * parqueadero hacia el punto de entrega. El conductor que lo lleva se asigna
 * aqui, al dar la salida, y elegirlo avisa al BANCO quien va en camino. El
 * PARKED -> EXIT_REQUESTED (solicitar el retiro) lo hace el BANCO, no el key.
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

/**
 * Valets con su carga actual. Al que ya tiene un vehiculo en movimiento se le
 * marca y no se puede elegir: no puede quedar con dos carros a la vez. Se
 * ignora la orden que se esta dando (si ya estaba asignada a el, es este mismo
 * trabajo, no un segundo).
 */
const valetChoices = computed(() =>
  valets.value.map((v) => ({
    ...v,
    active: activeVehicleOf(dataset.value, v.id, readying.value?.orderId ?? null),
  })),
);

const selectedDriverBusy = computed(() =>
  activeVehicleOf(dataset.value, driverId.value, readying.value?.orderId ?? null),
);

/**
 * Sin boton: se explica por que. Un parqueado sin retiro pedido no se toca
 * desde aqui (eso es "Solicitar retiro", del BANCO); asi no se confunden las
 * dos acciones.
 */
function idleNote(status: ParkingOperationStatus): string {
  if (status === 'PARKED') return 'Sin retiro pedido: el BANCO lo solicita cuando el cliente pide su carro.';
  if (status === 'RECEIVED') return 'En traslado al parqueadero.';
  return 'Sin acción pendiente';
}

/** Boton de la tarjeta: dar salida pide el conductor que lo lleva. */
function primaryAction(op: { id: string; orderId: string; vehicleId: string }): void {
  openReady(op);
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

/**
 * A donde va el vehiculo: el restaurante/punto elegido al pedir el retiro, o el
 * lugar en texto libre cuando el destino era "Otro". Se resuelve con la lista de
 * estaciones de la sede (best-effort): si falta, queda "el punto de entrega".
 */
function destinationOf(orderId: string): string {
  const order = orderOf(orderId);
  const station = stations.value.find((s) => s.id === order?.destinationStationId);
  if (station) return station.name;
  return order?.deliveryLocation?.trim() || 'el punto de entrega';
}

/**
 * Avisa (best-effort) a los BANCO de la sede quien lleva el vehiculo. Los BANCO
 * los resuelve la Edge Function por rol: el KEY no tiene `users.view` y no puede
 * listar a sus compañeros de sede desde el cliente.
 */
function notifyBancoOfDriver(row: ReadyRow, driverName: string): void {
  const order = orderOf(row.orderId);
  sendNotice(
    NOTICES.BANCO.exitGiven({
      plate: row.plate,
      driver: driverName,
      orderNumber: row.orderNumber,
      destination: destinationOf(row.orderId),
    }),
    { role: 'BANCO', branchId: order?.branchId ?? branchId.value },
  );
}

/**
 * Avisa al valet asignado a donde va: el aviso es la instruccion de trabajo
 * (recoger las llaves y a que punto llevar el vehiculo), no solo el dato de que
 * tiene algo asignado.
 */
function notifyDriverOfAssignment(row: ReadyRow, userId: string): void {
  sendNotice(
    NOTICES.VALET.takeToDestination({
      plate: row.plate,
      orderNumber: row.orderNumber,
      lot: parkingLotName.value,
      destination: destinationOf(row.orderId),
    }),
    { userIds: [userId] },
  );
}

async function confirmReady(): Promise<void> {
  const row = readying.value;
  if (!row) return;
  if (!driverId.value) {
    readyError.value = 'Selecciona quién lleva el vehículo al punto de entrega.';
    return;
  }
  if (selectedDriverBusy.value) {
    readyError.value = `${valetName(driverId.value)} ya tiene el vehículo ${
      selectedDriverBusy.value.plate
    } en movimiento (${ACTIVE_PHASE_LABEL[selectedDriverBusy.value.phase]}). Termínalo antes de asignarle otro.`;
    return;
  }
  readyError.value = null;
  const driver = valetName(driverId.value);
  const ok = await run(async () => {
    await setOrderDeliveryAssignment(row.orderId, driverId.value);
    await setParkingOperationStatus(row.opId, 'READY_FOR_DELIVERY');
    return true;
  }, `Salida dada · ${row.plate}`, {
    action: 'parking.ready_for_delivery',
    module: 'parking',
    entityType: 'parking_operation',
    entityId: row.opId,
    detail: { orderId: row.orderId, plate: row.plate, driverId: driverId.value },
    kind: 'user_action',
    status: 'success',
  });
  if (ok) {
    // El aviso al conductor es la instruccion de trabajo: incluye de donde
    // recoge las llaves y a que punto las lleva.
    notifyDriverOfAssignment(row, driverId.value);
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

</script>

<template>
  <section class="stack">
    <header class="hero">
      <div class="hero__top">
        <div>
          <span class="hero__tag">Key · {{ branchName }}</span>
          <p class="hero__num">{{ activeOperations.length }}</p>
          <p class="hero__label">vehículos a tu cargo</p>
        </div>
      </div>
      <StatRail>
        <StatTile label="En patio" :value="activeOperations.length" icon="parking" tone="accent" hint="Tickets activos" />
        <StatTile label="Retiros pedidos" :value="activeOperations.filter((op) => op.status === 'EXIT_REQUESTED').length"
          icon="timer" tone="warn" hint="Dales salida" />
        <StatTile label="Listos para entrega" :value="activeOperations.filter((op) => op.status === 'READY_FOR_DELIVERY').length"
          icon="circle-check" tone="good" hint="Esperando al valet" />
        <StatTile label="En traslado" :value="activeOperations.filter((op) => op.status === 'RECEIVED').length" icon="car" tone="ink" hint="Llaves tomadas, van al parqueadero" />
        <StatTile label="Entregados" :value="historyOperations.length" icon="circle-check" tone="neutral" hint="Historial de la sede" />
      </StatRail>
    </header>

    <p v-if="!store.live" class="banner banner--info">
      Las acciones operativas requieren el modo live (Supabase configurado).
    </p>
    <p v-if="error" class="banner banner--error">{{ error }}</p>
    <p v-else-if="notice" class="banner banner--ok">{{ notice }}</p>

    <label class="field search-field">
      <span class="field__label"><Icon name="search" :size="13" /> Buscar por placa</span>
      <input v-model="search" class="input" type="search" inputmode="text" autocomplete="off"
        placeholder="ABC123 (sin guiones)" />
    </label>

    <!-- Patio -->
    <template v-if="tab === 'patio'">
      <ul v-if="activeOperationsFiltered.length" class="job-list">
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
              <dt class="facts__label"><Icon name="pin" :size="13" /> Parqueadero</dt>
              <dd class="facts__value">{{ spaceOf(op.parkingSpaceId)?.code ?? parkingLotName }}</dd>
            </div>
            <div v-if="op.status === 'EXIT_REQUESTED'" class="facts__item">
              <dt class="facts__label"><Icon name="pin" :size="13" /> Destino</dt>
              <dd class="facts__value">{{ destinationOf(op.orderId) }}</dd>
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
          <UiButton v-if="op.status === 'EXIT_REQUESTED'" class="job__primary" variant="primary" size="lg" full-width
            icon="logout"
            :disabled="busy || !store.live" @click="primaryAction(op)">
            Dar salida
          </UiButton>
          <p v-else class="job__idle">{{ idleNote(op.status) }}</p>
        </li>
      </ul>
      <EmptyState v-else
        :title="needle ? 'Ningún ticket coincide con la búsqueda.' : 'Sin vehículos en el parqueadero.'"
        :hint="needle ? 'Revisa la placa o borra la búsqueda para ver todos.' : 'Cuando el valet confirme el parqueo aparece su ticket. El BANCO pide el retiro y aquí das la salida.'"
        icon="parking" />
    </template>

    <!-- Historial de entregados -->
    <template v-else>
      <ul v-if="historyPaged.length" ref="historyTopRef" class="job-list">
        <li v-for="op in historyPaged" :key="op.id" class="job">
          <div class="job__head">
            <div class="job__car"><CarTop /></div>
            <div class="job__ident">
              <PlateTag :plate="vehicleOf(op.vehicleId)?.plate ?? '—'" size="lg" />
              <p class="job__order">Ticket {{ op.ticketCode ?? '—' }} · orden {{ orderOf(op.orderId)?.orderNumber ?? '—' }}</p>
            </div>
            <StatusBadge :status="op.status" />
          </div>
          <dl class="facts">
            <div v-if="orderOf(op.orderId)?.deliveredBy" class="facts__item">
              <dt class="facts__label"><Icon name="user" :size="13" /> Entregó</dt>
              <dd class="facts__value">{{ valetName(orderOf(op.orderId)?.deliveredBy) }}</dd>
            </div>
            <div class="facts__item">
              <dt class="facts__label"><Icon name="pin" :size="13" /> Parqueadero</dt>
              <dd class="facts__value">{{ spaceOf(op.parkingSpaceId)?.code ?? parkingLotName }}</dd>
            </div>
            <div class="facts__item">
              <dt class="facts__label"><Icon name="clock" :size="13" /> Ingreso</dt>
              <dd class="facts__value">{{ time(op.entryAt) }}</dd>
            </div>
            <div class="facts__item">
              <dt class="facts__label"><Icon name="logout" :size="13" /> Salida</dt>
              <dd class="facts__value">{{ dateTime(op.exitAt) }}</dd>
            </div>
            <div class="facts__item">
              <dt class="facts__label"><Icon name="timer" :size="13" /> Permanencia</dt>
              <dd class="facts__value">{{ stay(op.entryAt, op.exitAt) }}</dd>
            </div>
          </dl>
        </li>
      </ul>
      <EmptyState v-else
        :title="needle ? 'Ninguna entrega coincide con la búsqueda.' : 'Aún no hay vehículos entregados.'"
        :hint="needle ? 'Revisa la placa o borra la búsqueda para ver todos.' : 'Los vehículos que el valet entregue salen del patio y quedan aquí.'"
        icon="circle-check" />
      <Pager v-if="historyPageCount > 1" :page="historyPage" :page-count="historyPageCount"
        @prev="historyPrev" @next="historyNext" />
    </template>

    <div v-if="readying" class="modal" @click.self="closeReady">
      <div class="modal__box">
        <header class="modal__head">
          <div>
            <h3>Dar salida del parqueadero</h3>
            <p class="modal__sub">{{ readying.plate }} · quién lo lleva a {{ destinationOf(readying.orderId) }}</p>
          </div>
          <button type="button" class="modal__x" @click="closeReady">×</button>
        </header>

        <dl class="facts">
          <div class="facts__item">
            <dt class="facts__label"><Icon name="pin" :size="13" /> Recoge las llaves</dt>
            <dd class="facts__value">{{ parkingLotName }}</dd>
          </div>
          <div class="facts__item">
            <dt class="facts__label"><Icon name="pin" :size="13" /> Destino</dt>
            <dd class="facts__value">{{ destinationOf(readying.orderId) }}</dd>
          </div>
        </dl>

        <label class="field" :class="{ 'field--invalid': readyError !== null }">
          <span class="field__label">Conductor que lo lleva *</span>
          <select v-if="valets.length > 0" v-model="driverId" class="input">
            <option value="" disabled>Seleccione...</option>
            <option v-for="v in valetChoices" :key="v.id" :value="v.id" :disabled="v.active !== null">
              {{ v.name }} {{ v.lastName }}{{ v.active ? ` · ocupado (${v.active.plate})` : '' }}
            </option>
          </select>
          <span v-else class="hint-note">Sin valets disponibles en la sede.</span>
          <span v-if="selectedDriverBusy" class="hint-note">
            Ese valet ya tiene {{ selectedDriverBusy.plate }} en movimiento.
          </span>
          <span class="hint-note">Se le avisa al valet a dónde va y se avisa al BANCO quién lo lleva.</span>
        </label>

        <p v-if="readyError" class="banner banner--error" role="alert">{{ readyError }}</p>
        <p v-if="error" class="banner banner--error" role="alert">{{ error }}</p>

        <footer class="modal__foot">
          <UiButton variant="secondary" @click="closeReady">Cancelar</UiButton>
          <UiButton variant="primary" icon="logout" :loading="busy"
            :disabled="selectedDriverBusy !== null" @click="confirmReady">
            Dar salida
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
  text-transform: none;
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
  text-transform: none;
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
  text-transform: none;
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
  text-transform: none;
  letter-spacing: 0.05em;
  color: var(--muted);
}

.facts__value {
  margin: 0.15rem 0 0;
  font-size: 0.95rem;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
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
