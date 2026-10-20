<script setup lang="ts">
/**
 * Estacion de trabajo del VALET.
 *
 * Funciones:
 *   1. Recibir las llaves en la estacion y llevar el vehiculo al
 *      parqueadero (crea la operacion de parqueo en RECEIVED).
 *   2. Confirmar el parqueo: al llegar al parqueadero se cierra el traslado
 *      (RECEIVED -> PARKED). Solo se indica el parqueadero, no hay plaza.
 *   3. Traer el vehiculo desde el parqueadero cuando el KEY le asigna un
 *      retiro (llaves/exits).
 *   4. Confirmar la entrega al cliente: hasta que el valet dice que entrego el
 *      vehiculo nadie cobra (el cobro es un segundo paso, solo si el BANCO
 *      le delego el pago).
 *   5. Ver el historial de entregas del turno.
 */

import { computed, onBeforeUnmount, onMounted, ref, watch, watchEffect } from 'vue';
import { sectionCounts, useSection } from '@/lib/role-nav';
import { storeToRefs } from 'pinia';
import Icon from '@/components/Icon.vue';
import UiButton from '@/components/ui/Button.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import StatTile from '@/components/ui/StatTile.vue';
import StatRail from '@/components/ui/StatRail.vue';
import StatusBadge from '@/components/StatusBadge.vue';
import PlateTag from '@/components/PlateTag.vue';
import CarTop from '@/components/CarTop.vue';
import DeliveryModal from '@/components/DeliveryModal.vue';
import CaptureMediaModal from '@/components/CaptureMediaModal.vue';
import EvidenceSections from '@/components/EvidenceSections.vue';
import Pager from '@/components/ui/Pager.vue';
import { useAuthStore } from '@/stores/auth';
import { useDataStore } from '@/stores/data';
import { useOpsAction } from '@/composables/useOpsAction';
import { usePager } from '@/composables/usePager';
import { useDeliveryCheckout, type DeliveryTarget } from '@/composables/useDeliveryCheckout';
import { useGeoTracking } from '@/composables/useGeoTracking';
import {
  createAssignment,
  createParkingOperation,
  listOrderMedia,
  listParkingLots,
  listStations,
  setAssignmentStatus,
  setParkingOperationStatus,
  uploadOrderMedia,
  type OrderMediaItem,
  type ParkingLotOption,
  type StationOption,
} from '@/core/operations';
import { money } from '@/lib/format';
import { mediaProblem } from '@/lib/media';
import { NOTICES, sendNotice } from '@/lib/notice-catalog';
import { ACTIVE_PHASE_LABEL, activeVehicleOf } from '@/lib/valet-load';
import type { DemoParkingOperation } from '@/data/types';

const auth = useAuthStore();
const store = useDataStore();
const { dataset } = storeToRefs(store);
const { busy, error, notice, run } = useOpsAction();
const { delivering, openDelivery, confirmDelivery, confirmHandover, buildTarget } =
  useDeliveryCheckout(run);

const branchId = computed(() => auth.profile?.branchId ?? null);

/**
 * La sede acota las listas. Sin sede asignada (perfil incompleto) el filtro no
 * se relaja: en live no se listan filas de ninguna sede; en demo se ve todo.
 */
function inBranch(orderBranchId: string): boolean {
  if (branchId.value) return orderBranchId === branchId.value;
  return !store.live;
}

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
  /** Parqueadero elegido por el BANCO al recibir el vehiculo (puede venir nulo). */
  parkingLotId: string | null;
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
      parkingLotId: order.parkingLotId ?? null,
    });
  }
  return rows.sort((a, b) => a.orderNumber.localeCompare(b.orderNumber));
});

function takeKeys(row: PickupRow): void {
  if (activeVehicle.value) {
    error.value = `Ya tienes el vehículo ${activeVehicle.value.plate} en movimiento. Termínalo antes de recibir otro.`;
    return;
  }
  takingKeys.value = row;
}

async function confirmTakeKeys(payload: {
  file: File | null;
  mediaType: 'PHOTO' | 'VIDEO';
  note: string;
  parkingLotId?: string | null;
}): Promise<void> {
  const row = takingKeys.value;
  if (!row) return;
  if (activeVehicle.value) {
    error.value = `Ya tienes el vehículo ${activeVehicle.value.plate} en movimiento. Termínalo antes de recibir otro.`;
    takingKeys.value = null;
    return;
  }
  const lotId = payload.parkingLotId;
  const targetLot = lots.value.find((l) => l.id === lotId && l.isActive);
  if (!targetLot) {
    error.value = 'Selecciona el parqueadero al que llevas el vehículo.';
    return;
  }
  const ok = await run(async () => {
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
      parkingLotId: targetLot.id,
    });
    // El carro queda a cargo de este valet: mientras no confirme el parqueo no
    // puede recibir las llaves de otro.
    if (auth.profile?.id) {
      await createAssignment({
        orderItemId: row.itemId,
        staffId: auth.profile.id,
        assignmentRole: 'VALET',
        status: 'IN_PROGRESS',
      });
    }
    return true as const;
  }, `Llaves recibidas · ${row.plate}`, {
    action: 'valet.receive_keys',
    module: 'parking',
    entityType: 'order_item',
    entityId: row.itemId,
    detail: { plate: row.plate, orderId: row.orderId, parkingLotId: targetLot.id },
    kind: 'user_action',
    status: 'success',
  });
  if (ok) takingKeys.value = null;
}

/* ------------------- 2. Confirmar el parqueo (cierra el traslado) ----------- */

interface MovingRow {
  opId: string;
  orderId: string;
  orderItemId: string;
  vehicleId: string;
  orderNumber: string;
  plate: string;
  client: string;
  /** Parqueadero elegido al recibir las llaves (para mostrarlo al confirmar). */
  parkingLotId: string | null;
}

/**
 * Vehiculos con las llaves ya tomadas que aun no estan confirmados en el
 * parqueadero: el valet los lleva y cierra el traslado al confirmar. Sin esto
 * el carro queda en RECEIVED para siempre.
 */
const moving = computed<MovingRow[]>(() => {
  const rows: MovingRow[] = [];
  for (const op of dataset.value.parkingOperations) {
    if (op.status !== 'RECEIVED') continue;
    const order = dataset.value.orders.find((o) => o.id === op.orderId);
    if (!order || !inBranch(order.branchId)) continue;
    const customer = dataset.value.customers.find((c) => c.id === order.userId);
    rows.push({
      opId: op.id,
      orderId: op.orderId,
      orderItemId: op.orderItemId,
      vehicleId: op.vehicleId,
      orderNumber: order.orderNumber,
      plate: vehiclePlate(op.vehicleId),
      client: customer ? `${customer.name} ${customer.lastName}`.trim() : '—',
      parkingLotId: op.parkingLotId ?? null,
    });
  }
  return rows.sort((a, b) => a.orderNumber.localeCompare(b.orderNumber));
});

/** Asignacion VALET viva de un item (para cerrarla al parquear). */
function liveAssignmentOf(orderItemId: string) {
  return (
    dataset.value.assignments.find(
      (a) =>
        a.orderItemId === orderItemId &&
        a.assignmentRole === 'VALET' &&
        a.status !== 'CANCELLED' &&
        a.status !== 'COMPLETED',
    ) ?? null
  );
}

/** Vehiculo que este valet tiene en movimiento (null = puede tomar otro). */
const activeVehicle = computed(() =>
  activeVehicleOf(dataset.value, auth.profile?.id),
);

const confirming = ref<MovingRow | null>(null);

async function confirmPark(payload: {
  file: File | null;
  mediaType: 'PHOTO' | 'VIDEO';
  note: string;
}): Promise<void> {
  const row = confirming.value;
  if (!row) return;
  const ok = await run(async () => {
    if (payload.file) {
      const badFile = mediaProblem(payload.file);
      if (badFile) throw new Error(badFile);
      await uploadOrderMedia({
        orderId: row.orderId,
        kind: 'PARKING',
        file: payload.file,
        mediaType: payload.mediaType,
        description: payload.note || 'Foto del vehículo parqueado',
      });
    }
    // Solo se indica el parqueadero: no se asigna plaza, pasa a PARKED.
    await setParkingOperationStatus(row.opId, 'PARKED');
    // Cierra el traslado: si la asignacion la abrimos al tomar las llaves,
    // completarla deja al valet libre para recibir otro vehiculo.
    const live = liveAssignmentOf(row.orderItemId);
    if (!live && auth.profile?.id) {
      await createAssignment({
        orderItemId: row.orderItemId,
        staffId: auth.profile.id,
        assignmentRole: 'VALET',
      });
    } else if (live?.status === 'IN_PROGRESS') {
      await setAssignmentStatus(live.id, 'COMPLETED');
    }
    return true as const;
  }, `Vehículo parqueado · ${row.plate}`, {
    action: 'valet.park_vehicle',
    module: 'parking',
    entityType: 'parking_operation',
    entityId: row.opId,
    detail: { plate: row.plate, orderId: row.orderId },
    kind: 'user_action',
    status: 'success',
  });
  if (ok) {
    // El BANCO de la sede se entera de que el carro ya esta guardado (y donde),
    // sin tener que refrescar su pestaña de Operacion.
    sendNotice(
      NOTICES.BANCO.vehicleParked({
        plate: row.plate,
        orderNumber: row.orderNumber,
        lot: lots.value.find((l) => l.id === row.parkingLotId)?.name ?? 'el parqueadero',
      }),
      { role: 'BANCO', branchId: branchId.value },
    );
    confirming.value = null;
  }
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

/* ------------------------------- Ordenes ----------------------------------- */

const orderOf = (id: string) => dataset.value.orders.find((o) => o.id === id);

/* --------------------------- 3. Entregas delegadas -------------------------- */

/**
 * Entregas de este valet en dos pasos:
 *   READY_FOR_DELIVERY -> le toca llevar el vehiculo y confirmar que lo entrego;
 *   DELIVERED          -> ya lo entrego y ademas le toca cobrar.
 * Un DELIVERED sin cobro delegado no aparece aqui: lo cobra el BANCO.
 */
const delegated = computed<DeliveryTarget[]>(() => {
  const rows: DeliveryTarget[] = [];
  for (const op of dataset.value.parkingOperations) {
    const order = orderOf(op.orderId);
    if (!order) continue;
    if (op.status === 'READY_FOR_DELIVERY') {
      if (order.deliveryAssignedTo === auth.profile?.id) rows.push(buildTarget(op));
      continue;
    }
    if (op.status === 'DELIVERED' && order.paymentDelegatedTo === auth.profile?.id) {
      const target = buildTarget(op);
      if (target.due > 0) rows.push(target);
    }
  }
  // Primero lo que falta entregar, despues lo que falta cobrar.
  const rank = (row: DeliveryTarget) => (row.status === 'READY_FOR_DELIVERY' ? 0 : 1);
  return rows.sort((a, b) => rank(a) - rank(b) || a.orderNumber.localeCompare(b.orderNumber));
});

/** Paso 1: el valet confirma que dejo el vehiculo en el punto de entrega. */
const handovering = ref<DeliveryTarget | null>(null);

async function confirmHandoverModal(payload: {
  file: File | null;
  mediaType: 'PHOTO' | 'VIDEO';
  note: string;
}): Promise<void> {
  const row = handovering.value;
  if (!row) return;
  const ok = await confirmHandover(row, payload);
  if (ok) handovering.value = null;
}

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

/* ------------------------ Rastreo GPS de las geocercas --------------------- */

const lots = ref<ParkingLotOption[]>([]);
/** Los parqueaderos llegan de la red: hasta que no esten no hay preseleccion. */
const lotsReady = ref(false);
const stations = ref<StationOption[]>([]);

async function loadLots(): Promise<void> {
  try {
    lots.value = await listParkingLots(branchId.value);
  } catch {
    lots.value = [];
  } finally {
    lotsReady.value = true;
  }
}

async function loadStations(): Promise<void> {
  try {
    stations.value = await listStations(branchId.value);
  } catch {
    stations.value = [];
  }
}

/** Orden que el valet atiende ahora, para colgar los eventos de la bitacora. */
const currentOrderId = computed(
  () =>
    delegated.value[0]?.orderId ??
    retiros.value[0]?.orderId ??
    moving.value[0]?.orderId ??
    pickups.value[0]?.orderId ??
    null,
);

const geo = useGeoTracking({
  orderId: () => currentOrderId.value,
  branchId: () => branchId.value,
  userId: () => auth.profile?.id ?? null,
  lots: () => lots.value,
  stations: () => stations.value,
});
const {
  active: geoActive,
  error: geoError,
  places: geoPlaces,
} = geo;

/** Nombre de un punto de referencia (parqueadero o estacion) para mostrarlo. */
function geoPlaceName(place: { id: string; kind: 'lot' | 'station' }): string {
  if (place.kind === 'lot') {
    return lots.value.find((l) => l.id === place.id)?.name ?? 'Parqueadero';
  }
  return stations.value.find((s) => s.id === place.id)?.name ?? 'Punto de referencia';
}

/** Parqueadero de la sede: es lo unico que se indica al confirmar. */
const parkingLotName = computed(
  () => lots.value.find((l) => l.isActive)?.name ?? lots.value[0]?.name ?? 'Parqueadero',
);

/** Texto corto de "donde estas": el punto en el que estas o, si estas fuera,
 *  el mas cercano. No se listan los demas puntos: solo importa tu ubicacion. */
const geoWhere = computed(() => {
  const here =
    geoPlaces.value.find((p) => p.inside && p.kind === 'lot') ??
    geoPlaces.value.find((p) => p.inside);
  if (here) return `Estás en ${geoPlaceName(here)}`;
  const nearest = geoPlaces.value[0];
  return nearest ? `A ${nearest.distanceM} m de ${geoPlaceName(nearest)}` : 'ubicándote…';
});

/**
 * El GPS se enciende siempre que haya geocercas cargadas: la interfaz debe
 * decir en que punto de referencia esta el valet, con o sin trabajo en curso.
 * Los eventos de bitacora siguen atados a la orden (se registran al cruzar).
 *
 * Se espera a que parqueaderos Y puntos de referencia esten cargados: si el
 * primer fix llega con la lista a medias, la ubicacion se calcula sin ellos y
 * el GPS solo re-evalua cada 10 s (o al siguiente movimiento).
 */
const trackingReady = ref(false);
watch(
  trackingReady,
  (on) => {
    if (on) geo.start();
    else geo.stop();
  },
  { immediate: true },
);

onMounted(async () => {
  await Promise.all([loadLots(), loadStations()]);
  trackingReady.value = lots.value.length + stations.value.length > 0;
});

/* ------------------------------- Historial --------------------------------- */

/** Vehiculos que este valet ya entrego (conductor que cerro la entrega). */
const history = computed(() =>
  dataset.value.parkingOperations
    .filter((op) => op.status === 'DELIVERED' || op.status === 'COMPLETED')
    .filter((op) => orderOf(op.orderId)?.deliveredBy === auth.profile?.id)
    .sort((a, b) => (b.exitAt ?? '').localeCompare(a.exitAt ?? '')),
);

/** Ultima marca de tiempo de una operacion: la usan los movimientos. */
function lastMoveAt(op: DemoParkingOperation): string {
  return op.exitAt ?? op.readyAt ?? op.exitRequestedAt ?? op.parkedAt ?? op.entryAt ?? '';
}

/** Todos los ingresos del parqueadero, del mas reciente al mas antiguo. */
const historyAll = computed(() =>
  dataset.value.parkingOperations
    .slice()
    .sort((a, b) => lastMoveAt(b).localeCompare(lastMoveAt(a))),
);

/** Filtro del historial: ingresos (adentro), salidas (entregados) o todos. */
type HistoryFilter = 'ingresos' | 'salidas' | 'movimientos';
const historyFilter = ref<HistoryFilter>('ingresos');

const histSegs: { id: HistoryFilter; label: string }[] = [
  { id: 'ingresos', label: 'Ingresos' },
  { id: 'salidas', label: 'Salidas' },
  { id: 'movimientos', label: 'Movimientos' },
];

const historyList = computed(() => {
  if (historyFilter.value === 'ingresos') return historyAll.value.filter((op) => !op.exitAt);
  if (historyFilter.value === 'salidas') return historyAll.value.filter((op) => !!op.exitAt);
  return historyAll.value;
});

const historyCounts = computed(() => ({
  ingresos: historyAll.value.filter((op) => !op.exitAt).length,
  salidas: historyAll.value.filter((op) => !!op.exitAt).length,
  movimientos: historyAll.value.length,
}));

const historyEmpty = computed(() => {
  if (historyFilter.value === 'ingresos') {
    return { title: 'No hay vehículos adentro.', hint: 'Los vehículos que ingresen y aún no salgan aparecen aquí.' };
  }
  if (historyFilter.value === 'salidas') {
    return { title: 'Aún no hay salidas.', hint: 'Los vehículos entregados quedan listados aquí.' };
  }
  return { title: 'Sin movimientos todavía.', hint: 'Los ingresos, traslados y salidas del parqueadero aparecen aquí.' };
});

/** Inicio del historial: ahi vuelve la vista al pasar de pagina. */
const histsegRef = ref<HTMLElement | null>(null);

const { page: historyPage, pageCount: historyPageCount, paged: historyPaged, next: historyNext, prev: historyPrev } =
  usePager(historyList, 6, { top: () => histsegRef.value });

/* ------------------------------ UI: pestañas ------------------------------- */

type TabId = 'keys' | 'moving' | 'deliveries' | 'pickups' | 'history';
const tab = useSection(['keys', 'moving', 'deliveries', 'pickups', 'history'] as const, 'keys');
const tabs = computed(() => [
  { id: 'keys' as TabId, label: 'Llaves', count: pickups.value.length },
  { id: 'moving' as TabId, label: 'En traslado', count: moving.value.length },
  { id: 'deliveries' as TabId, label: 'Entregas', count: delegated.value.length },
  { id: 'pickups' as TabId, label: 'Retiros', count: retiros.value.length },
  { id: 'history' as TabId, label: 'Historial', count: history.value.length },
]);
watchEffect(() => {
  for (const t of tabs.value) sectionCounts[t.id] = t.id === 'history' ? 0 : t.count;
});
onBeforeUnmount(() => {
  for (const t of tabs.value) delete sectionCounts[t.id];
});
const pendingTotal = computed(
  () => pickups.value.length + moving.value.length + delegated.value.length + retiros.value.length,
);
</script>

<template>
  <section class="stack">
    <header class="hero">
      <div class="hero__top">
        <div>
          <span class="hero__tag">Valet</span>
          <p class="hero__num">{{ pendingTotal }}</p>
          <p class="hero__label">{{ pendingTotal === 1 ? 'tarea pendiente' : 'tareas pendientes' }}</p>
        </div>
      </div>
      <StatRail>
        <StatTile label="Por recibir" :value="pickups.length" icon="key" tone="ink" hint="Llaves en la estación" />
        <StatTile label="En traslado" :value="moving.length" icon="car"
          :tone="moving.length ? 'warn' : 'neutral'" hint="Llaves tomadas, falta parquear" />
        <StatTile label="Entregas delegadas" :value="delegated.length" icon="send"
          :tone="delegated.length ? 'warn' : 'neutral'" hint="Entrega primero; el cobro se abre después" />
        <StatTile label="Retiros por recoger" :value="retiros.length" icon="car"
          :tone="retiros.length ? 'accent' : 'neutral'" hint="Ve al parqueadero" />
        <StatTile label="Entregados" :value="history.length" icon="circle-check" tone="good"
          hint="Histórico del turno" />
      </StatRail>
    </header>

    <p v-if="!store.live" class="banner banner--info">
      Las acciones operativas requieren el modo live (Supabase configurado).
    </p>
    <div v-if="store.live && geoActive" class="geo">
      <p class="geo__head">
        <Icon name="pin" :size="13" />
        <span>Seguimiento GPS activo</span>
        <span class="geo__state">· {{ geoWhere }}</span>
      </p>
    </div>
    <p v-else-if="store.live && geoError" class="geo geo--warn">
      <Icon name="pin" :size="13" />
      <span>{{ geoError }} No podremos mostrar tu ubicación.</span>
    </p>
    <p v-if="error" class="banner banner--error">{{ error }}</p>
    <p v-else-if="notice" class="banner banner--ok">{{ notice }}</p>

    <!-- Llaves por recibir -->
    <p v-if="tab === 'keys' && activeVehicle" class="banner banner--info">
      Tienes el vehículo {{ activeVehicle.plate }} {{ ACTIVE_PHASE_LABEL[activeVehicle.phase] }}
      (orden {{ activeVehicle.orderNumber }}). Termínalo antes de recibir otro.
    </p>
    <ul v-if="tab === 'keys' && pickups.length" class="job-list">
      <li v-for="row in pickups" :key="row.itemId" class="job">
        <div class="job__head">
          <div class="job__car"><CarTop /></div>
          <div class="job__ident">
            <PlateTag :plate="row.plate" size="lg" />
            <p class="job__order">Orden {{ row.orderNumber }}</p>
          </div>
          <StatusBadge status="PENDING" label="Por recibir" />
        </div>
        <p class="job__client">{{ row.client }}</p>
        <p class="job__line"><Icon name="phone" :size="14" /><span class="job__value">{{ row.phone }}</span></p>
        <UiButton class="job__primary" variant="primary" size="lg" full-width icon="key"
          :disabled="busy || !store.live || activeVehicle !== null" @click="takeKeys(row)">
          Recibir llaves
        </UiButton>
        <div class="job__row">
          <UiButton class="tap" variant="outline" icon="eye" :loading="analyzing" :disabled="busy || !store.live"
            @click="viewStatus(row)">
            Ver estado
          </UiButton>
        </div>
      </li>
    </ul>
    <EmptyState v-else-if="tab === 'keys'" title="No hay vehículos listos para trasladar."
      hint="Cuando el BANCO registre el ingreso de un vehículo aparece aquí para recibir las llaves." icon="inbox" />

    <!-- En traslado: llaves tomadas, falta confirmar el parqueo -->
    <ul v-if="tab === 'moving' && moving.length" class="job-list">
      <li v-for="row in moving" :key="row.opId" class="job">
        <div class="job__head">
          <div class="job__car"><CarTop /></div>
          <div class="job__ident">
            <PlateTag :plate="row.plate" size="lg" />
            <p class="job__order">Orden {{ row.orderNumber }}</p>
          </div>
          <StatusBadge status="RECEIVED" label="En traslado" />
        </div>
        <p class="job__client">{{ row.client }}</p>
        <UiButton class="job__primary" variant="primary" size="lg" full-width icon="parking"
          :disabled="busy || !store.live" @click="confirming = row">
          Confirmar parqueo
        </UiButton>
        <div class="job__row">
          <UiButton class="tap" variant="outline" icon="eye" :loading="analyzing"
            :disabled="busy || !store.live" @click="viewStatus(row)">
            Ver estado
          </UiButton>
        </div>
      </li>
    </ul>
    <EmptyState v-else-if="tab === 'moving'" title="No hay vehículos en traslado."
      hint="Al recibir las llaves de un vehículo queda aquí hasta que confirmes el parqueo en el parqueadero."
      icon="car" />

    <!-- Entregas delegadas -->
    <ul v-if="tab === 'deliveries' && delegated.length" class="job-list">
      <li v-for="row in delegated" :key="row.opId" class="job">
        <div class="job__head">
          <div class="job__car"><CarTop /></div>
          <div class="job__ident">
            <PlateTag :plate="row.plate" size="lg" />
            <p class="job__order">Orden {{ row.orderNumber }}</p>
          </div>
          <StatusBadge :status="row.status" />
        </div>
        <p class="job__client">{{ row.client }}</p>
        <p class="job__money">
          <span class="job__money-label">Saldo</span>
          <span class="job__money-value">{{ money(row.due) }}</span>
          <span class="job__money-sub">Abonado {{ money(row.paid) }}</span>
        </p>
        <UiButton
          v-if="row.status === 'READY_FOR_DELIVERY'"
          class="job__primary" variant="primary" size="lg" full-width icon="car"
          :disabled="busy || !store.live" @click="handovering = row">
          Entregué el vehículo
        </UiButton>
        <UiButton
          v-else
          class="job__primary" variant="primary" size="lg" full-width icon="banknote"
          :disabled="busy || !store.live" @click="openDelivery(row)">
          Cobrar
        </UiButton>
        <div class="job__row">
          <UiButton class="tap" variant="outline" icon="eye" :disabled="analyzing" @click="viewStatus(row)">
            Ver evidencia
          </UiButton>
        </div>
      </li>
    </ul>
    <EmptyState v-else-if="tab === 'deliveries'" title="Sin entregas delegadas."
      hint="Cuando el KEY dé la salida, confirma aquí la entrega; si te toca cobrar, la tarjeta de pago se carga después." icon="inbox" />

    <!-- Retiros por recoger -->
    <ul v-if="tab === 'pickups' && retiros.length" class="job-list">
      <li v-for="row in retiros" :key="row.opId" class="job">
        <div class="job__head">
          <div class="job__car"><CarTop /></div>
          <div class="job__ident">
            <PlateTag :plate="row.plate" size="lg" />
            <p class="job__order">Orden {{ row.orderNumber }}</p>
          </div>
          <StatusBadge status="EXIT_REQUESTED" />
        </div>
        <p class="job__client">{{ row.client }}</p>
        <p class="job__line">
          <Icon name="key" :size="14" />
          <span>Recoge las llaves en el parqueadero. Cuando el KEY dé la salida pasa a Entregas: primero confirmas la entrega y después cargas el cobro si te toca.</span>
        </p>
        <UiButton class="job__primary" variant="primary" size="lg" full-width icon="eye"
          :disabled="analyzing" @click="viewStatus(row)">
          Ver evidencia
        </UiButton>
      </li>
    </ul>
    <EmptyState v-else-if="tab === 'pickups'" title="No tienes retiros por recoger."
      hint="Las salidas que el BANCO te asigne aparecen aquí." icon="inbox" />

    <!-- Historial: ingresos, salidas y movimientos -->
    <template v-if="tab === 'history'">
      <nav class="histseg" ref="histsegRef" role="tablist" aria-label="Filtro del historial">
        <button
          v-for="f in histSegs"
          :key="f.id"
          type="button"
          role="tab"
          class="histseg__btn"
          :class="{ 'histseg__btn--on': historyFilter === f.id }"
          :aria-selected="historyFilter === f.id"
          @click="historyFilter = f.id"
        >
          <span>{{ f.label }}</span>
          <span class="histseg__count">{{ historyCounts[f.id] }}</span>
        </button>
      </nav>

      <Pager
        v-if="historyPaged.length"
        :page="historyPage"
        :page-count="historyPageCount"
        @prev="historyPrev"
        @next="historyNext"
      />
      <ul v-if="historyPaged.length" class="history__list">
        <li v-for="op in historyPaged" :key="op.id" class="history__item">
          <PlateTag :plate="vehiclePlate(op.vehicleId)" size="sm" />
          <span class="history__order">{{ orderOf(op.orderId)?.orderNumber ?? '—' }}</span>
          <StatusBadge :status="op.status" />
        </li>
      </ul>
      <EmptyState
        v-if="!historyPaged.length"
        :title="historyEmpty.title"
        :hint="historyEmpty.hint"
        icon="clipboard"
      />
    </template>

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
      :subtitle="`Vehículo ${takingKeys.plate} · Orden ${takingKeys.orderNumber}`"
      hint="Selecciona el parqueadero al que lo llevas. Puedes grabar video opcional."
      confirm-label="Confirmar recepción"
      :accept-video="true"
      :required="false"
      :server-error="error"
      :parking-lots="lots.filter((l) => l.isActive)"
      :parking-lots-loading="!lotsReady"
      :default-parking-lot-id="takingKeys.parkingLotId"
      @confirm="confirmTakeKeys"
      @cancel="takingKeys = null"
    />

    <CaptureMediaModal
      v-if="confirming"
      title="Confirmar parqueo"
      :subtitle="`Parqueadero: ${lots.find(l => l.id === confirming?.parkingLotId)?.name ?? parkingLotName}`"
      hint="Confirma para dejar el vehículo en el parqueadero y pase a PARKED."
      confirm-label="Confirmar parqueo"
      :required="false"
      :server-error="error"
      @confirm="confirmPark"
      @cancel="confirming = null"
    />

    <CaptureMediaModal
      v-if="handovering"
      title="Entregar vehículo"
      :subtitle="`Vehículo ${handovering.plate} · ${handovering.client}`"
      hint="Confirma cuando hayas dejado el vehículo en el punto de entrega. La foto es opcional; el cobro se carga después."
      confirm-label="Confirmar entrega"
      :required="false"
      :server-error="error"
      @confirm="confirmHandoverModal"
      @cancel="handovering = null"
    />

    <DeliveryModal
      v-if="delivering"
      :title="`Cobrar ${delivering.plate}`"
      :subtitle="`${delivering.client} · ${delivering.orderNumber}`"
      :total="delivering.total"
      :paid="delivering.paid"
      :due="delivering.due"
      :order-id="delivering.orderId"
      :me-id="auth.profile?.id ?? null"
      :me-label="auth.displayName"
      :collect-payment="delivering.paymentDelegatedTo === auth.profile?.id"
      confirm-label="Confirmar cobro"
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

.hero__btn {
  color: var(--on-ink);
  min-height: var(--tap);
}

.tabs {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(6.4rem, 1fr));
  gap: 0.5rem;
  overflow: visible;
  margin: 0 -1.2rem;
  padding: 0.15rem 1.2rem;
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
  flex-wrap: wrap;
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

.histseg {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 0.35rem;
  padding: 0.25rem;
  border-radius: var(--radius-pill);
  background: var(--surface-2);
}

.histseg__btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.4rem;
  min-height: calc(var(--tap) - 0.35rem);
  padding: 0 0.5rem;
  border: none;
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text-2);
  font-size: 0.82rem;
  font-weight: 700;
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease;
}

.histseg__btn--on {
  background: var(--surface);
  color: var(--text);
  box-shadow: var(--shadow-soft);
}

.histseg__count {
  font-variant-numeric: tabular-nums;
  font-size: 0.72rem;
  color: var(--muted);
}

.histseg__btn--on .histseg__count {
  color: var(--accent-text);
}

.history__list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.history__item {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  min-height: var(--tap);
  padding: 0.5rem 0.85rem;
  border-radius: var(--radius-md);
  background: var(--surface);
  box-shadow: var(--shadow-soft);
  font-size: 0.8rem;
}

.history__order {
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
  color: var(--muted);
  margin-right: auto;
}

.overlay {
  position: fixed;
  inset: 0;
  z-index: 60;
  background: var(--overlay);
  display: flex;
  align-items: flex-end;
  justify-content: center;
}

.sheet {
  width: 100%;
  max-width: 560px;
  max-height: 92dvh;
  overflow-y: auto;
  background: var(--surface);
  border-radius: var(--radius-xl) var(--radius-xl) 0 0;
  box-shadow: var(--shadow-pop);
  padding: 1.25rem 1.25rem calc(1.25rem + var(--safe-bottom));
  display: flex;
  flex-direction: column;
  gap: 0.8rem;
}

:root[data-theme='dark'] .sheet {
  border: 1px solid var(--border);
  border-bottom: none;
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
  font-size: 1.15rem;
  font-weight: 800;
}

.sheet__sub {
  margin-top: 0.2rem;
  font-size: 0.82rem;
  color: var(--muted);
}

@media (min-width: 640px) {
  .overlay {
    align-items: center;
    padding: 1rem;
  }

  .sheet {
    border-radius: var(--radius-xl);
    padding-bottom: 1.25rem;
  }
}

/* Aviso de seguimiento GPS (geocercas). */
.geo {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
  font-size: 0.74rem;
  color: var(--text-2);
  padding: 0.45rem 0.6rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--surface-2);
}
.geo__head {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  margin: 0;
}
.geo__state {
  color: var(--muted);
}
.geo--warn {
  flex-direction: row;
  align-items: center;
  color: var(--warn);
  border-color: var(--warn);
}
</style>
