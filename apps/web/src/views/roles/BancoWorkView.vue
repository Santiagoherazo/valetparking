<script setup lang="ts">
/**
 * Estacion de trabajo del BANCO.
 *
 * Flujo unico: se recibe el vehiculo en un solo formulario. Se registran los
 * datos del cliente, la placa, el servicio, los objetos de valor (foto/video),
 * la evidencia visual del vehiculo (video obligatorio + foto opcional) y la
 * firma del cliente. Al confirmar, la orden nace recibida (IN_PROGRESS) con su recibo.
 * El destino (restaurante/sector) y el conductor se piden luego, al solicitar el retiro.
 *
 * La estacion la asigna el administrador; aqui solo se muestra. No se piden
 * documento, tipo de vehiculo, kilometraje ni nivel de combustible.
 */

import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { useAuthStore } from '@/stores/auth';
import { useDataStore } from '@/stores/data';
import { useOpsAction } from '@/composables/useOpsAction';
import SignaturePad from '@/components/SignaturePad.vue';
import DeliveryModal from '@/components/DeliveryModal.vue';
import PlateScannerModal from '@/components/PlateScannerModal.vue';
import Icon from '@/components/Icon.vue';
import StatusBadge from '@/components/StatusBadge.vue';
import UiButton from '@/components/ui/Button.vue';
import Card from '@/components/ui/Card.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import SearchSelect from '@/components/SearchSelect.vue';
import StatTile from '@/components/ui/StatTile.vue';
import { useDeliveryCheckout, type DeliveryTarget } from '@/composables/useDeliveryCheckout';
import { VEHICLE_BRANDS, VEHICLE_MODELS_BY_BRAND, VEHICLE_COLORS } from '@/lib/vehicle-catalog';
import {
  createCustomer,
  createInspection,
  createOrder,
  createVehicle,
  discardPendingOrder,
  findCustomerByPhone,
  findVehicleByPlate,
  listServiceOptions,
  listStaffOptions,
  listUserStations,
  listParkingLots,
  listSectors,
  listStations,
  listTrackingEvents,
  listOrderMedia,
  saveSignature,
  setOrderDeliveryAssignment,
  setOrderDestination,
  setOrderReceivedBy,
  setOrderStatus,
  setParkingOperationStatus,
  uploadOrderMedia,
  type MediaType,
  type ParkingLotOption,
  type SectorOption,
  type ServiceOption,
  type StaffOption,
  type StationOption,
  type TrackingEventRecord,
  type OrderMediaItem,
} from '@/core/operations';
import { dateTime, money } from '@/lib/format';
import { required } from '@/lib/validation';
import { mediaProblem, uploadParallel } from '@/lib/media';
import { notifyPush } from '@/lib/notifications';

const auth = useAuthStore();
const store = useDataStore();
const { dataset } = storeToRefs(store);
const { busy, error, notice, invalidKeys, validate, reject, run, clear } = useOpsAction();

const services = ref<ServiceOption[]>([]);
const staff = ref<StaffOption[]>([]);
const stations = ref<StationOption[]>([]);
const sectors = ref<SectorOption[]>([]);
const lots = ref<ParkingLotOption[]>([]);
const tracking = ref<TrackingEventRecord[]>([]);
const trackingBusy = ref(false);
const selectedOrderId = ref<string | null>(null);
const selectedOrderMedia = ref<OrderMediaItem[]>([]);
const selectedOrderLoading = ref(false);
const showOrderDetails = ref(false);

const assignedStation = ref<StationOption | null>(null);
const assignedStationId = computed(() => assignedStation.value?.id ?? null);

const branchId = computed(() => auth.profile?.branchId ?? assignedStation.value?.branchId ?? null);
const branchName = computed(
  () =>
    dataset.value.branches.find((b) => b.id === branchId.value)?.name ??
    (store.live ? 'Sin sede asignada' : 'Todas las sedes'),
);

const form = reactive({
  name: '',
  lastName: '',
  phone: '',
  countryCode: '+57',
  plate: '',
  brandId: '',
  brandName: '',
  model: '',
  color: '',
  serviceId: '',
  hasDamage: false,
  observations: '',
});

/** Escáner de placa en vivo: lee la placa desde la cámara, sin tomar foto. */
const showPlateScanner = ref(false);

function openPlateScan(): void {
  if (busy.value) return;
  showPlateScanner.value = true;
}

function onPlateDetected(plate: string): void {
  // El escáner ya entrega la placa sin guion, igual que se escribe a mano:
  // evita duplicados (vehículos guardados como ABC123 vs ABC-123).
  form.plate = plate;
  showPlateScanner.value = false;
}

const modelOptions = computed(() => {
  const bid = form.brandId;
  if (!bid || bid === 'otro') return [] as string[];
  return (VEHICLE_MODELS_BY_BRAND[bid] as string[]) ?? ([] as string[]);
});

watch(
  () => form.brandId,
  (bid) => {
    const b = VEHICLE_BRANDS.find((x) => x.id === bid);
    form.brandName = b?.name ?? '';
    if (bid !== 'otro') {
      const opts = modelOptions.value;
      if (opts.length > 0 && !opts.includes(form.model)) {
        form.model = '';
      }
    } else {
      form.model = '';
    }
  },
);


/** Destino (restaurante/sector) y conductor: se piden al solicitar el retiro, no al recibir. */
const retiro = reactive({
  destinationStationId: '',
  sectorId: '',
  conductorId: '',
});

/**
 * Destino/conductor por defecto del retiro en esta sesion: el sector de la
 * estacion asignada y el unico restaurante de la sede si solo hay uno. Se usa
 * tanto al montar como al reiniciar tras cada retiro, para que el conductor
 * del retiro anterior no se arrastre al siguiente en silencio.
 */
function defaultRetiro(): { destinationStationId: string; sectorId: string; conductorId: string } {
  const single = restaurants.value.length === 1 ? restaurants.value[0] : undefined;
  return {
    destinationStationId: single?.id ?? '',
    sectorId: assignedStation.value?.defaultSectorId ?? '',
    conductorId: '',
  };
}

/** Cambio de fase visible: recibe, pide retiro, entrega o revisa novedades. */
const tab = ref<'recibir' | 'retiros' | 'entregas' | 'novedades' | 'bitacora'>('recibir');

const selectedService = computed(() => services.value.find((s) => s.id === form.serviceId) ?? null);

/** Destino: los restaurantes de la sede, que es a donde va el cliente. */
const restaurants = computed(() =>
  stations.value.filter((s) => s.type === 'RESTAURANT' && s.isActive),
);

/** Conductores disponibles: los valets de la sede traen el vehiculo de vuelta. */
const conductorOptions = computed(() => staff.value.filter((s) => s.role === 'VALET'));

const conductorSelectOptions = computed(() =>
  conductorOptions.value.map((c) => ({
    value: c.id,
    label: `${c.name} ${c.lastName ?? ''}`.trim(),
    hint: c.role,
  })),
);

const staffSelectOptions = computed(() =>
  staff.value.map((s) => ({
    value: s.id,
    label: `${s.name} ${s.lastName ?? ''}`.trim(),
    hint: s.role,
  })),
);

/* ------------------------------ Objetos de valor --------------------------- */

interface MediaDraft {
  id: number;
  description: string;
  mediaType: MediaType;
  file: File | null;
  previewUrl: string | null;
}

let seq = 1;
function newDraft(): MediaDraft {
  return { id: seq++, description: '', mediaType: 'PHOTO', file: null, previewUrl: null };
}

const hasValuables = ref(false);
const valuables = ref<MediaDraft[]>([]);

watch(hasValuables, (on) => {
  if (on && valuables.value.length === 0) valuables.value = [newDraft()];
});

function addValuable(): void {
  valuables.value.push(newDraft());
}

function removeValuable(id: number): void {
  const item = valuables.value.find((v) => v.id === id);
  if (item?.previewUrl) URL.revokeObjectURL(item.previewUrl);
  valuables.value = valuables.value.filter((v) => v.id !== id);
  if (valuables.value.length === 0) hasValuables.value = false;
}

function onMediaChange(draft: MediaDraft, event: Event): void {
  const file = (event.target as HTMLInputElement).files?.[0] ?? null;
  if (draft.previewUrl) URL.revokeObjectURL(draft.previewUrl);
  draft.file = file;
  draft.previewUrl = file ? URL.createObjectURL(file) : null;
  if (file) draft.mediaType = file.type.startsWith('video/') ? 'VIDEO' : 'PHOTO';
}

/* --------------------- Evidencia visual del vehiculo ----------------------- */

interface SignaturePadExposed {
  signed: boolean;
  toDataUrl: () => string | null;
  clear: () => void;
}

const signaturePad = ref<SignaturePadExposed | null>(null);
const vehicleMedia = ref<MediaDraft[]>([]);

/** El video abre la camara directo; la foto es para enfocar algo puntual. */
function captureVehicleMedia(event: Event, kind: 'PHOTO' | 'VIDEO'): void {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0] ?? null;
  input.value = '';
  if (!file) return;
  if (kind === 'VIDEO' && file.type.startsWith('video/')) {
    const v = document.createElement('video');
    v.preload = 'metadata';
    const url = URL.createObjectURL(file);
    v.src = url;
    v.onloadedmetadata = () => {
      URL.revokeObjectURL(url);
      const dur = v.duration;
      if (isFinite(dur) && (dur < 1 || dur > 120)) {
        reject('El video debe tener entre 1 y 120 segundos.');
        return;
      }
      vehicleMedia.value.push({
        id: seq++,
        description: '',
        mediaType: 'VIDEO',
        file,
        previewUrl: URL.createObjectURL(file),
      });
    };
    v.onerror = () => {
      URL.revokeObjectURL(url);
      reject('No se pudo leer el video. Selecciona otro archivo.');
    };
    return;
  }
  vehicleMedia.value.push({
    id: seq++,
    description: '',
    mediaType: kind,
    file,
    previewUrl: URL.createObjectURL(file),
  });
}

function removeVehicleMedia(id: number): void {
  const item = vehicleMedia.value.find((v) => v.id === id);
  if (item?.previewUrl) URL.revokeObjectURL(item.previewUrl);
  vehicleMedia.value = vehicleMedia.value.filter((v) => v.id !== id);
}

/* --------------------------------- Carga ---------------------------------- */

onMounted(async () => {
  try {
    [services.value, stations.value, sectors.value, staff.value] = await Promise.all([
      listServiceOptions(),
      listStations(branchId.value),
      listSectors(branchId.value),
      listStaffOptions(auth.profile?.branchId ?? null),
    ]);
    const links = await listUserStations();
    const mine = links.find((l) => l.userId === auth.profile?.id);
    assignedStation.value = mine
      ? stations.value.find((w) => w.id === mine.stationId) ?? null
      : null;
    
    // El sector viene puesto por el banco (su estacion trae uno por defecto);
    // el restaurante no: es el que el cliente esta visitando. Solo se
    // preselecciona si no hay mas remedio (un unico restaurante en la sede).
    Object.assign(retiro, defaultRetiro());
    const parking = services.value.find((s) => s.serviceType === 'PARKING');
    form.serviceId = (parking ?? services.value[0])?.id ?? '';
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  }
});

onBeforeUnmount(() => {
  for (const item of [...valuables.value, ...vehicleMedia.value]) {
    if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
  }
});

function resetForm(): void {
  form.name = '';
  form.lastName = '';
  form.phone = '';
  form.countryCode = '+57';
  form.plate = '';
  form.brandId = '';
  form.brandName = '';
  (form as any).brand = '';
  form.model = '';
  form.color = '';
  form.hasDamage = false;
  form.observations = '';
  hasValuables.value = false;
  valuables.value = [];
  vehicleMedia.value = [];
  signaturePad.value?.clear();
}

function clearMessages(): void {
  clear();
}

async function lookup(): Promise<void> {
  if (!validate([required('phone', 'Celular', form.phone)])) return;
  const phone = `${form.countryCode}${form.phone.trim()}`;
  // En modo demo `findCustomerByPhone` rechaza (adaptador no disponible): sin
  // el try/catch quedaba un rechazo sin manejar y el boton parecia no responder.
  let found: Awaited<ReturnType<typeof findCustomerByPhone>>;
  try {
    found = await findCustomerByPhone(phone);
  } catch {
    reject('No se pudo consultar el cliente en este momento.');
    return;
  }
  if (found) {
    form.name = found.name;
    form.lastName = found.lastName;
    notice.value = 'Cliente encontrado';
  } else {
    notice.value = 'Cliente nuevo: se creara al recibir';
  }
}

/* ------------------------------- Recepcion -------------------------------- */

interface Receipt {
  orderNumber: string;
  orderId: string;
  client: string;
  phone: string;
  plate: string;
  service: string;
  total: number;
  station: string;
  receiver: string;
  receivedAt: string;
  signed: boolean;
}
const receipt = ref<Receipt | null>(null);

function receiverName(receiver: string | null): string {
  if (!receiver || receiver === auth.profile?.id) return auth.displayName || 'Yo';
  const person = dataset.value.users.find((u) => u.id === receiver);
  return person ? `${person.name} ${person.lastName}`.trim() : 'Otra persona';
}

async function receive(): Promise<void> {
  if (
    !validate([
      required('name', 'Nombre', form.name),
      required('phone', 'Celular', form.phone),
      required('plate', 'Placa', form.plate),
      required('serviceId', 'Servicio', form.serviceId),
    ])
  ) {
    return;
  }
  const phone = `${form.countryCode}${form.phone.trim()}`;

  // La sede no es un campo del formulario sino el estado de la estacion, asi
  // que se avisa sin marcar ningun input.
  if (!branchId.value) {
    reject('No hay sede asociada. Pide al administrador que asigne una estación.');
    return;
  }

  const signature = signaturePad.value?.toDataUrl() ?? null;
  if (!signature) {
    reject('La firma del cliente es obligatoria.', 'signature');
    return;
  }

  // El video es la prueba del estado con el que entra el carro: es lo unico que
  // permite responder despues por rayones o golpes. La foto solo complementa.
  const vehicleItems = vehicleMedia.value.filter((v) => v.file);
  if (!vehicleItems.some((item) => item.mediaType === 'VIDEO')) {
    reject('El video del vehículo es obligatorio.', 'vehicleMedia');
    return;
  }
  if (form.hasDamage) {
    if (vehicleItems.length === 0) {
      reject('Si hay daños visibles, debes adjuntar al menos una foto o video del daño.', 'vehicleMedia');
      return;
    }
  }

  const valuableItems = hasValuables.value ? valuables.value.filter((v) => v.file) : [];

  // Antes de crear la orden (y consumir un numero de orden) se descartan los
  // archivos que el bucket no acepta: tamano o formato fuera de lo admitido.
  // Sin esto el fallo llegaba a mitad de la recepcion, con la orden en PENDING.
  const badFile = [...valuableItems, ...vehicleItems]
    .map((item) => mediaProblem(item.file as File))
    .find(Boolean);
  if (badFile) {
    reject(badFile, 'vehicleMedia');
    return;
  }

  const receiver = auth.profile?.id ?? null;

  const ok = await run(async () => {
    let customer = await findCustomerByPhone(phone);
    if (!customer) {
      customer = await createCustomer({
        name: form.name,
        lastName: form.lastName,
        phone: phone,
        branchId: branchId.value,
      });
    }

    let vehicle = await findVehicleByPlate(form.plate);
    if (!vehicle) {
      const vehicleId = await createVehicle({
        userId: customer.id,
        plate: form.plate,
        brand: form.brandName || (form as any).brand || undefined,
        model: form.model || undefined,
        color: form.color || undefined,
        vehicleType: 'CAR',
      });
      vehicle = { id: vehicleId, plate: form.plate.toUpperCase(), label: form.plate };
    }

    const service = selectedService.value;
    if (!service) throw new Error('Servicio invalido.');

    const created = await createOrder({
      branchId: branchId.value as string,
      userId: customer.id,
      vehicleId: vehicle.id,
      stationId: assignedStationId.value,
      // El destino (restaurante/sector) se registra mas adelante, al solicitar
      // el retiro del vehiculo.
      destinationStationId: null,
      sectorId: null,
      source: 'WALK_IN',
      items: [{ serviceId: service.id, quantity: 1, unitPrice: service.price }],
    });

    // Si algo falla despues de crear la orden (firma, subida de evidencia o el
    // cambio de estado), se cancela la orden PENDING para no dejar basura ni
    // consumir el numero: el operador reintenta limpio.
    try {
      const inspectionId = await createInspection({
        orderId: created.id,
        vehicleId: vehicle.id,
        inspectionType: 'ENTRY',
        hasDamage: form.hasDamage,
        // La firma es obligatoria (validada arriba) y se sube como media: la
        // inspeccion debe reflejarlo para que el KPI "firmadas" no mienta.
        customerSigned: signature ? true : false,
        observations: form.observations || null,
        inspectedBy: auth.profile?.id ?? null,
      });

      if (signature) await saveSignature(created.id, signature);
      await setOrderReceivedBy(created.id, receiver);

      // En paralelo (3 a la vez) en vez de en serie: la entrada con evidencia de
      // varios angulos se queda colgada si no.
      await uploadParallel(valuableItems, 3, (item) =>
        uploadOrderMedia({
          orderId: created.id,
          inspectionId,
          kind: 'VALUABLE',
          file: item.file as File,
          mediaType: item.mediaType,
          description: item.description || null,
        }),
      );
      await uploadParallel(vehicleItems, 3, (item) =>
        uploadOrderMedia({
          orderId: created.id,
          inspectionId,
          kind: 'VEHICLE',
          file: item.file as File,
          mediaType: item.mediaType,
          description: item.description || form.observations || null,
        }),
      );

      await setOrderStatus(created.id, 'IN_PROGRESS');
    } catch (cause) {
      await discardPendingOrder(created.id);
      throw cause;
    }

    receipt.value = {
      orderNumber: created.orderNumber,
      orderId: created.id,
      client: `${form.name} ${form.lastName}`.trim(),
      phone: phone,
      plate: form.plate.toUpperCase(),
      service: service.name,
      total: service.price,
      station: assignedStation.value?.name ?? branchName.value,
      receiver: receiverName(receiver),
      receivedAt: new Date().toISOString(),
      signed: Boolean(signature),
    };
    return true;
  }, 'Vehiculo recibido');

  if (ok) resetForm();
}

/* ------------------------------- Listados --------------------------------- */

function inScope(order: { stationId?: string | null; branchId: string }): boolean {
  if (assignedStationId.value) return order.stationId === assignedStationId.value;
  if (branchId.value) return order.branchId === branchId.value;
  // Sin estacion ni sede el filtro no se relaja en live (en demo se ve todo).
  return !store.live;
}

const receivedList = computed(() =>
  dataset.value.orders
    .filter((o) => o.status === 'IN_PROGRESS' && inScope(o))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 30),
);

function plateOf(orderId: string): string {
  const order = dataset.value.orders.find((o) => o.id === orderId);
  return dataset.value.vehicles.find((v) => v.id === order?.vehicleId)?.plate ?? '—';
}

function clientOf(orderId: string): string {
  const order = dataset.value.orders.find((o) => o.id === orderId);
  const customer = dataset.value.customers.find((c) => c.id === order?.userId);
  return customer ? `${customer.name} ${customer.lastName}`.trim() : '—';
}

/* ------------------------------ Bitácora ---------------------------------- */

/**
 * Bitácora cronológica de seguimiento: entradas y salidas de parqueadero que
 * capturan los valets por GPS. La RLS ya limita los eventos a la sede del
 * banco, asi que no hace falta filtrar aqui.
 */
async function loadTracking(): Promise<void> {
  trackingBusy.value = true;
  try {
    [tracking.value, lots.value] = await Promise.all([
      listTrackingEvents(),
      listParkingLots(branchId.value),
    ]);
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    trackingBusy.value = false;
  }
}

watch(tab, (value) => {
  if (value === 'bitacora') void loadTracking();
});

function lotName(id: string | null): string {
  if (!id) return '—';
  return lots.value.find((l) => l.id === id)?.name ?? 'Parqueadero';
}

function orderNumberOf(orderId: string | null): string {
  if (!orderId) return '—';
  return orderOfId(orderId)?.orderNumber ?? '—';
}

function trackingEventLabel(type: TrackingEventRecord['eventType']): string {
  return type === 'ENTER' ? 'Dentro del parqueadero' : 'Fuera del parqueadero';
}

async function openOrderDetails(orderId: string): Promise<void> {
  if (!orderId) return;
  selectedOrderId.value = orderId;
  selectedOrderMedia.value = [];
  showOrderDetails.value = true;
  selectedOrderLoading.value = true;
  try {
    selectedOrderMedia.value = await listOrderMedia(orderId);
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    selectedOrderLoading.value = false;
  }
}



function printReceipt(): void {
  window.print();
}

/* --------------------------- 4. Retiro y entrega --------------------------- */

function orderOfId(orderId: string) {
  return dataset.value.orders.find((o) => o.id === orderId);
}

function vehiclePlateOf(vehicleId: string): string {
  return dataset.value.vehicles.find((v) => v.id === vehicleId)?.plate ?? '—';
}

function opInScope(op: { orderId: string }): boolean {
  const order = orderOfId(op.orderId);
  return order ? inScope(order) : false;
}

interface ExitRow {
  opId: string;
  orderId: string;
  vehicleId: string;
  orderNumber: string;
  plate: string;
  since: string | null;
}

function toExitRow(op: { id: string; orderId: string; vehicleId: string; parkedAt: string | null }): ExitRow {
  return {
    opId: op.id,
    orderId: op.orderId,
    vehicleId: op.vehicleId,
    orderNumber: orderOfId(op.orderId)?.orderNumber ?? '—',
    plate: vehiclePlateOf(op.vehicleId),
    since: op.parkedAt,
  };
}

/** Vehiculos estacionados: aun no se ha pedido el retiro. */
const parkedOps = computed<ExitRow[]>(() =>
  dataset.value.parkingOperations
    .filter((op) => op.status === 'PARKED' && opInScope(op))
    .map(toExitRow)
    .sort((a, b) => a.orderNumber.localeCompare(b.orderNumber)),
);

/** Retiros ya avisados al patio, esperando que queden listos. */
const waitingExit = computed(() =>
  dataset.value.parkingOperations.filter((op) => op.status === 'EXIT_REQUESTED' && opInScope(op)),
);

/**
 * Reglas del destino y del conductor al solicitar el retiro. Solo se exigen si
 * la sede tiene de donde escoger: sin restaurantes, sectores ni valets
 * cargados, no habria forma de completar el formulario.
 */
function validRetiro(): boolean {
  return validate([
    ...(restaurants.value.length > 0
      ? [required('retiroRestaurant', 'Restaurante', retiro.destinationStationId)]
      : []),
    ...(sectors.value.length > 0
      ? [required('retiroSector', 'Sector', retiro.sectorId)]
      : []),
    ...(conductorOptions.value.length > 0
      ? [required('retiroConductor', 'Conductor', retiro.conductorId)]
      : []),
  ]);
}

async function requestExit(row: ExitRow): Promise<boolean> {
  // El destino (restaurante/sector) y el conductor que trae el vehiculo se
  // piden aqui, cuando el cliente solicita su carro, no al recibirlo.
  if (!validRetiro()) return false;

  const conductorId = retiro.conductorId || null;

  const ok = await run(async () => {
    if (restaurants.value.length > 0 || sectors.value.length > 0) {
      await setOrderDestination(
        row.orderId,
        retiro.destinationStationId || null,
        retiro.sectorId || null,
      );
    }
    if (conductorId) {
      await setOrderDeliveryAssignment(row.orderId, conductorId);
    }
    await setParkingOperationStatus(row.opId, 'EXIT_REQUESTED');
    if (conductorId) {
      void notifyPush({
        userIds: [conductorId],
        title: 'Retiro asignado',
        body: `Te asignaron traer el vehículo ${row.plate} (orden ${row.orderNumber}) de vuelta a la recepción.`,
        url: '/',
      });
    }
    return true;
  }, `Retiro solicitado · ${row.plate}`);

  // No dejar el conductor (ni el destino) pegados al siguiente retiro.
  if (ok) Object.assign(retiro, defaultRetiro());

  return ok === true;
}

/** Solicitud manual de retiro escribiendo la placa (cuando el cliente la pide). */
const manualPlate = ref('');

async function manualRequestExit(): Promise<void> {
  if (!validate([required('manualPlate', 'Placa del vehiculo', manualPlate.value)])) return;

  const needle = manualPlate.value.trim().toUpperCase().replace(/\s+/g, '');
  const row = parkedOps.value.find(
    (r) => r.plate.toUpperCase().replace(/\s+/g, '') === needle,
  );
  if (!row) {
    reject(`No hay un vehículo estacionado con la placa ${needle}.`, 'manualPlate');
    return;
  }
  await requestExit(row);
  if (!error.value) manualPlate.value = '';
}

/** Enlace de WhatsApp (placeholder) para avisar del retiro al encargado. */
function waLink(text: string): string {
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

function waMessage(row: ExitRow): string {
  return `Solicitud de retiro: vehiculo ${row.plate} (orden ${row.orderNumber}). Favor traerlo a la recepcion.`;
}

const { delivering, collectorOptions, openDelivery, confirmDelivery, buildTarget } =
  useDeliveryCheckout(run);

const deliverable = computed<DeliveryTarget[]>(() => {
  const rows: DeliveryTarget[] = [];
  const seen = new Set<string>();
  for (const op of dataset.value.parkingOperations) {
    if (!opInScope(op) || seen.has(op.id)) continue;
    seen.add(op.id);
    if (op.status === 'READY_FOR_DELIVERY') {
      rows.push(buildTarget(op));
      continue;
    }
    // Con pago parcial el auto ya salio (DELIVERED) pero la orden sigue
    // debiendo: queda en la lista para cobrar el resto sin re-entregar.
    if (op.status === 'DELIVERED' && buildTarget(op).due > 0) {
      rows.push(buildTarget(op));
    }
  }
  return rows.sort((a, b) => a.orderNumber.localeCompare(b.orderNumber));
});

const delegatee = reactive<Record<string, string>>({});

async function delegate(row: DeliveryTarget): Promise<void> {
  const userId = delegatee[row.opId];
  if (!userId) {
    reject('Selecciona a quién delegar la entrega.', `delegate.${row.opId}`);
    return;
  }
  await run(() => setOrderDeliveryAssignment(row.orderId, userId), `Entrega delegada · ${row.plate}`);
  if (!error.value) {
    delete delegatee[row.opId];
    void notifyPush({
      userIds: [userId],
      title: 'Entrega delegada',
      body: `Te asignaron la entrega del vehículo ${row.plate} (orden ${row.orderNumber}).`,
      url: '/',
    });
  }
}

function assigneeName(orderId: string): string {
  const assigned = orderOfId(orderId)?.deliveryAssignedTo;
  if (!assigned) return '—';
  if (assigned === auth.profile?.id) return `${auth.displayName} (yo)`;
  const person = dataset.value.users.find((u) => u.id === assigned);
  return person ? `${person.name} ${person.lastName}`.trim() : 'Otra persona';
}
</script>
<template>
  <section class="stack">
    <Card
      :level="1"
      icon="dashboard"
      title="Recepción de vehículos"
      :hint="`${assignedStation?.name ?? branchName} · ${assignedStation ? 'tu estación asignada' : 'sin estación asignada'}`"
    >
      <template #title><span class="role-tag">Banco</span></template>

      <!-- Efecto del turno: solo datos que la vista ya trae cargados. -->
      <div class="grid stats">
        <StatTile
          label="En operación"
          :value="receivedList.length"
          icon="clipboard-check"
          tone="accent"
          hint="Recibidos en tu estación"
        />
        <StatTile
          label="Estacionados"
          :value="parkedOps.length"
          icon="parking"
          :tone="parkedOps.length ? 'warn' : 'neutral'"
          hint="Sin retiro solicitado"
        />
        <StatTile
          label="Retiros avisados"
          :value="waitingExit.length"
          icon="send"
          :tone="waitingExit.length ? 'warn' : 'neutral'"
          hint="Esperando que queden listos"
        />
        <StatTile
          label="Listos para entregar"
          :value="deliverable.length"
          icon="circle-check"
          :tone="deliverable.length ? 'good' : 'neutral'"
          hint="Ya están en recepción"
        />
        <StatTile
          label="Cobrado"
          :value="money(deliverable.reduce((sum, row) => sum + row.paid, 0))"
          icon="banknote"
          tone="good"
          hint="Abonado en órdenes por entregar"
        />
        <StatTile
          label="Por cobrar"
          :value="money(deliverable.reduce((sum, row) => sum + row.due, 0))"
          icon="circle-dollar"
          :tone="deliverable.reduce((sum, row) => sum + row.due, 0) > 0 ? 'bad' : 'neutral'"
          hint="Saldo pendiente de entrega"
        />
      </div>

      <template #footer>
        <p class="foot-note">Turno del banco · se recibe, se entrega y se cobra en esta pantalla</p>
        <UiButton variant="ghost" size="sm" icon="x" @click="clearMessages">
          Limpiar mensajes
        </UiButton>
      </template>
    </Card>

    <div class="tabs" role="tablist" aria-label="Fases del turno del banco">
      <button
        type="button"
        role="tab"
        class="tabs__btn"
        :class="{ 'tabs__btn--on': tab === 'recibir' }"
        :aria-selected="tab === 'recibir'"
        @click="tab = 'recibir'"
      >
        <Icon name="inbox" :size="14" />
        Recibir
        <span v-if="receivedList.length" class="tabs__count">{{ receivedList.length }}</span>
      </button>
      <button
        type="button"
        role="tab"
        class="tabs__btn"
        :class="{ 'tabs__btn--on': tab === 'retiros' }"
        :aria-selected="tab === 'retiros'"
        @click="tab = 'retiros'"
      >
        <Icon name="warehouse" :size="14" />
        Retiros
        <span v-if="parkedOps.length" class="tabs__count">{{ parkedOps.length }}</span>
      </button>
      <button
        type="button"
        role="tab"
        class="tabs__btn"
        :class="{ 'tabs__btn--on': tab === 'entregas' }"
        :aria-selected="tab === 'entregas'"
        @click="tab = 'entregas'"
      >
        <Icon name="circle-dollar" :size="14" />
        Entregas
        <span v-if="deliverable.length" class="tabs__count">{{ deliverable.length }}</span>
      </button>
      <button
        type="button"
        role="tab"
        class="tabs__btn"
        :class="{ 'tabs__btn--on': tab === 'novedades' }"
        :aria-selected="tab === 'novedades'"
        @click="tab = 'novedades'"
      >
        <Icon name="warning" :size="14" />
        Novedades
      </button>
      <button
        type="button"
        role="tab"
        class="tabs__btn"
        :class="{ 'tabs__btn--on': tab === 'bitacora' }"
        :aria-selected="tab === 'bitacora'"
        @click="tab = 'bitacora'"
      >
        <Icon name="pin" :size="14" />
        Bitácora
        <span v-if="tracking.length" class="tabs__count">{{ tracking.length }}</span>
      </button>
    </div>

    <p v-if="!store.live" class="banner banner--info">
      Las acciones operativas requieren el modo live (Supabase configurado).
    </p>
    <p v-if="error" class="banner banner--error">{{ error }}</p>
    <p v-else-if="notice" class="banner banner--ok">{{ notice }}</p>

    <div v-show="tab === 'recibir'" class="stack receipt-scope">
    <Card v-if="receipt" class="receipt" icon="receipt" title="Recibo de entrega" :hint="receipt.orderNumber">
      <dl class="receipt__grid">
        <div><dt>Cliente</dt><dd>{{ receipt.client }}</dd></div>
        <div><dt>Celular</dt><dd class="mono">{{ receipt.phone }}</dd></div>
        <div><dt>Placa</dt><dd class="plate">{{ receipt.plate }}</dd></div>
        <div><dt>Servicio</dt><dd>{{ receipt.service }}</dd></div>
        <div><dt>Total</dt><dd class="mono">{{ money(receipt.total) }}</dd></div>
        <div><dt>Estación</dt><dd>{{ receipt.station }}</dd></div>
        <div><dt>Recibe</dt><dd>{{ receipt.receiver }}</dd></div>
        <div><dt>Recibido</dt><dd>{{ dateTime(receipt.receivedAt) }}</dd></div>
        <div>
          <dt>Conformidad</dt>
          <dd>
            <StatusBadge
              :status="receipt.signed ? 'CONFIRMED' : 'PENDING'"
              :label="receipt.signed ? 'Firmada' : 'Pendiente'"
            />
          </dd>
        </div>
      </dl>
      <p class="receipt__note">
        Conserve este recibo. El vehículo sera trasladado al parqueadero y entregado contra
        presentacion del mismo.
      </p>
      <template #footer>
        <div class="receipt__actions">
          <UiButton variant="primary" size="lg" icon="file" @click="printReceipt">Imprimir</UiButton>
          <UiButton variant="secondary" size="lg" icon="x" @click="receipt = null">Cerrar</UiButton>
        </div>
      </template>
    </Card>

    <Card
      v-else
      class="phase phase--recepcion"
      icon="inbox"
      title="Recibir vehículo"
      hint="Paso 1 · Registra, evidencia y firma en un solo paso"
    >
      <div class="block">
        <h3 class="subhead"><Icon name="user" :size="14" /> Cliente</h3>
        <div class="form-grid">
          <label class="field" :class="{ 'field--invalid': invalidKeys.includes('name') }">
            <span class="field__label">Nombre *</span>
            <input v-model="form.name" class="input" type="text" placeholder="Nombre" />
          </label>
          <label class="field">
            <span class="field__label">Apellido</span>
            <input v-model="form.lastName" class="input" type="text" placeholder="Apellido" />
          </label>
          <label class="field" :class="{ 'field--invalid': invalidKeys.includes('phone') }">
            <span class="field__label">Celular *</span>
            <div class="field__row">
              <select v-model="form.countryCode" class="input input--code" aria-label="Indicativo de país">
                <option value="+57">+57 Colombia</option>
                <option value="+54">+54 Argentina</option>
                <option value="+51">+51 Perú</option>
                <option value="+593">+593 Ecuador</option>
                <option value="+52">+52 México</option>
                <option value="+58">+58 Venezuela</option>
                <option value="+55">+55 Brasil</option>
                <option value="+56">+56 Chile</option>
                <option value="+507">+507 Panamá</option>
                <option value="+1">+1 EE. UU./Canadá</option>
                <option value="+34">+34 España</option>
                <option value="+44">+44 Reino Unido</option>
                <option value="+49">+49 Alemania</option>
                <option value="+33">+33 Francia</option>
                <option value="+39">+39 Italia</option>
                <option value="+351">+351 Portugal</option>
                <option value="+31">+31 Países Bajos</option>
                <option value="+32">+32 Bélgica</option>
                <option value="+41">+41 Suiza</option>
                <option value="+43">+43 Austria</option>
                <option value="+46">+46 Suecia</option>
                <option value="+45">+45 Dinamarca</option>
                <option value="+47">+47 Noruega</option>
                <option value="+358">+358 Finlandia</option>
                <option value="+40">+40 Rumanía</option>
                <option value="+48">+48 Polonia</option>
                <option value="+420">+420 Chequia</option>
                <option value="+385">+385 Croacia</option>
                <option value="+30">+30 Grecia</option>
                <option value="+36">+36 Hungría</option>
                <option value="+90">+90 Turquía</option>
                <option value="+20">+20 Egipto</option>
                <option value="+27">+27 Sudáfrica</option>
                <option value="+7">+7 Rusia</option>
                <option value="+93">+93 Afganistán</option>
                <option value="+91">+91 India</option>
                <option value="+86">+86 China</option>
                <option value="+81">+81 Japón</option>
                <option value="+65">+65 Singapur</option>
                <option value="+62">+62 Indonesia</option>
                <option value="+63">+63 Filipinas</option>
                <option value="+64">+64 Nueva Zelanda</option>
                <option value="+61">+61 Australia</option>
                <option value="+353">+353 Irlanda</option>
                <option value="+972">+972 Israel</option>
                <option value="+355">+355 Albania</option>
              </select>
              <input v-model="form.phone" class="input" type="tel" placeholder="3001234567" />
              <UiButton size="sm" variant="outline" icon="search" :disabled="busy" @click="lookup">
                Buscar
              </UiButton>
            </div>
          </label>
          <div class="plate-control">
            <label class="field field--grow" :class="{ 'field--invalid': invalidKeys.includes('plate') }">
              <span class="field__label">Placa *</span>
              <input
                v-model="form.plate"
                class="input input--plate"
                type="text"
                placeholder="ABC123"
              />
            </label>
            <UiButton
              size="sm"
              variant="outline"
              icon="scan"
              :disabled="busy"
              aria-label="Leer placa con la cámara"
              @click="openPlateScan"
            >
              Leer placa
            </UiButton>
          </div>
          <label class="field">
            <span class="field__label">Marca</span>
            <select v-model="form.brandId" class="input">
              <option value="">Seleccione marca</option>
              <option v-for="b in VEHICLE_BRANDS" :key="b.id" :value="b.id">{{ b.name }}</option>
            </select>
          </label>
          <label class="field">
            <span class="field__label">Modelo</span>
            <select v-model="form.model" class="input" :disabled="!form.brandId || (form.brandId !== 'otro' && modelOptions.length === 0)">
              <option value="">Seleccione modelo</option>
              <option v-for="m in modelOptions" :key="m" :value="m">{{ m }}</option>
              <option v-if="form.brandId === 'otro'" value="Otro">Otro</option>
            </select>
            <input v-if="form.brandId === 'otro'" v-model="form.model" class="input" type="text" placeholder="Especifique modelo" style="margin-top:8px" />
          </label>
          <label class="field">
            <span class="field__label">Color</span>
            <select v-model="form.color" class="input">
              <option value="">Seleccione color</option>
              <option v-for="c in VEHICLE_COLORS" :key="c" :value="c">{{ c }}</option>
            </select>
            <input v-if="form.color === 'Otro'" v-model="form.color" class="input" type="text" placeholder="Especifique color" style="margin-top:8px" />
          </label>
          <label class="field" :class="{ 'field--invalid': invalidKeys.includes('serviceId') }">
            <span class="field__label">Servicio *</span>
            <select v-model="form.serviceId" class="input">
              <option v-for="s in services" :key="s.id" :value="s.id">
                {{ s.name }} · {{ money(s.price) }}
              </option>
            </select>
          </label>
        </div>
      </div>

      <div class="block">
        <h3 class="subhead"><Icon name="package" :size="14" /> Objetos de valor</h3>
        <label class="field field--check">
          <input v-model="hasValuables" type="checkbox" />
          <span>El cliente porta objetos de valor en el vehículo</span>
        </label>
        <div v-if="hasValuables" class="media-list">
          <div v-for="(item, index) in valuables" :key="item.id" class="media-row">
            <div class="media-row__head">
              <span class="media-row__index">Objeto {{ index + 1 }}</span>
              <span class="media-row__tag">{{ item.mediaType === 'VIDEO' ? 'Video' : 'Foto' }}</span>
              <UiButton
                variant="ghost"
                size="sm"
                icon="trash"
                :aria-label="`Quitar objeto ${index + 1} de valor`"
                @click="removeValuable(item.id)"
              />
            </div>
            <input
              v-model="item.description"
              class="input"
              type="text"
              placeholder="Descripcion (ej. iPad en la silla trasera)"
            />
            <div class="media-row__file">
              <label class="pick">
                <Icon name="camera" :size="14" /> Adjuntar foto o video
                <input
                  class="hidden-input"
                  type="file"
                  accept="image/*,video/*"
                  capture="environment"
                  @change="onMediaChange(item, $event)"
                />
              </label>
              <a
                v-if="item.previewUrl && item.mediaType === 'VIDEO'"
                :href="item.previewUrl"
                target="_blank"
                class="link"
                >Ver video</a
              >
              <img v-else-if="item.previewUrl" :src="item.previewUrl" class="thumb" alt="Evidencia" />
            </div>
          </div>
          <UiButton variant="outline" size="sm" icon="plus" @click="addValuable">
            + Anadir otro objeto
          </UiButton>
          <p class="hint">Solo se aceptan foto o video. Puedes grabar un video con todo.</p>
        </div>
      </div>

      <div class="block" :class="{ 'field--invalid': invalidKeys.includes('vehicleMedia') }">
        <h3 class="subhead"><Icon name="camera" :size="14" /> Evidencia visual del vehículo</h3>
        <div class="capture-row">
          <label class="pick pick--primary">
            <Icon name="camera" :size="14" /> Grabar video
            <input
              class="hidden-input"
              type="file"
              accept="video/*"
              capture="environment"
              @change="captureVehicleMedia($event, 'VIDEO')"
            />
          </label>
          <label class="pick">
            <Icon name="image" :size="14" /> Subir foto
            <input
              class="hidden-input"
              type="file"
              accept="image/*"
              capture="environment"
              @change="captureVehicleMedia($event, 'PHOTO')"
            />
          </label>
          <span class="hint">El video del vehículo es obligatorio (1–120 s). La foto es opcional y para enfocar algo puntual.</span>
        </div>
        <div v-if="vehicleMedia.length" class="media-list">
          <div v-for="(item, index) in vehicleMedia" :key="item.id" class="media-row">
            <div class="media-row__head">
              <span class="media-row__index">Evidencia {{ index + 1 }}</span>
              <span class="media-row__tag">{{ item.mediaType === 'VIDEO' ? 'Video' : 'Foto' }}</span>
              <UiButton
                variant="ghost"
                size="sm"
                icon="trash"
                :aria-label="`Quitar evidencia ${index + 1} del vehículo`"
                @click="removeVehicleMedia(item.id)"
              />
            </div>
            <input
              v-model="item.description"
              class="input"
              type="text"
              placeholder="Comentario (opcional)"
            />
            <div class="media-row__file">
              <a
                v-if="item.mediaType === 'VIDEO' && item.previewUrl"
                :href="item.previewUrl"
                target="_blank"
                class="link"
                >Ver video</a
              >
              <img v-else-if="item.previewUrl" :src="item.previewUrl" class="thumb" alt="Evidencia" />
            </div>
          </div>
        </div>
      </div>

      <div class="block">
        <h3 class="subhead"><Icon name="file" :size="14" /> Estado del vehículo al recibir</h3>
        <div class="form-grid">
          <label class="field field--span">
            <span class="field__label">Comentarios / observaciones</span>
            <input
              v-model="form.observations"
              class="input"
              type="text"
              placeholder="Rayón lateral, espejo, estado general..."
            />
          </label>
        </div>
        <label class="field field--check">
          <input v-model="form.hasDamage" type="checkbox" />
          <span>Presenta daños visibles (si activas esto, adjunta foto/video del daño)</span>
        </label>
      </div>

      <div class="block">
        <h3 class="subhead"><Icon name="signature" :size="14" /> Firma del cliente</h3>
        <SignaturePad
          ref="signaturePad"
          :class="{ 'field--invalid': invalidKeys.includes('signature') }"
        />
      </div>

      <template #footer>
        <UiButton
          variant="primary"
          size="lg"
          icon="check"
          :loading="busy"
          :disabled="!store.live"
          @click="receive"
        >
          Recibir vehículo
        </UiButton>
        <p class="foot-note">Nombre, celular, placa, video y firma son obligatorios.</p>
      </template>
    </Card>

    <Card
      class="phase phase--recepcion"
      icon="clipboard-check"
      title="Vehículos recibidos"
      hint="Paso 1 · En operación en tu estación"
      flush
    >
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Orden</th>
              <th>Cliente</th>
              <th>Vehículo</th>
              <th>Recibe</th>
              <th>Recibida</th>
              <th>Acciones</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="o in receivedList" :key="o.id">
              <td class="mono">{{ o.orderNumber }}</td>
              <td>{{ clientOf(o.id) }}</td>
              <td><span class="plate">{{ plateOf(o.id) }}</span></td>
              <td>{{ receiverName(o.receivedBy ?? null) }}</td>
              <td :title="dateTime(o.createdAt)">{{ dateTime(o.createdAt) }}</td>
              <td>
                <UiButton variant="ghost" size="xs" icon="file" @click="openOrderDetails(o.id)">
                  Detalles
                </UiButton>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <EmptyState
        v-if="receivedList.length === 0"
        class="flush-state"
        compact
        icon="inbox"
        title="Aún no hay vehículos recibidos."
        hint="Registra el vehículo en el paso 1 y aparece aquí con su placa y hora de ingreso."
      />
    </Card>
    </div>

    <div v-show="tab === 'retiros'" class="stack">
    <Card
      id="fase-patio"
      class="phase phase--patio"
      icon="warehouse"
      title="Solicitar retiro"
      hint="Paso 2 · Destino, conductor y aviso al patio"
    >
      <div
        v-if="restaurants.length > 0 || sectors.length > 0 || conductorOptions.length > 0"
        class="block"
      >
        <h3 class="subhead"><Icon name="pin" :size="14" /> Destino y conductor</h3>
        <div class="form-grid">
          <label
            v-if="restaurants.length > 0"
            class="field"
            :class="{ 'field--invalid': invalidKeys.includes('retiroRestaurant') }"
          >
            <span class="field__label">Restaurante *</span>
            <select v-model="retiro.destinationStationId" class="input">
              <option value="" disabled>Seleccione...</option>
              <option v-for="r in restaurants" :key="r.id" :value="r.id">{{ r.name }}</option>
            </select>
          </label>
          <label
            v-if="sectors.length > 0"
            class="field"
            :class="{ 'field--invalid': invalidKeys.includes('retiroSector') }"
          >
            <span class="field__label">Sector *</span>
            <select v-model="retiro.sectorId" class="input">
              <option value="" disabled>Seleccione...</option>
              <option v-for="sec in sectors" :key="sec.id" :value="sec.id">{{ sec.name }}</option>
            </select>
          </label>
          <label
            v-if="conductorOptions.length > 0"
            class="field"
            :class="{ 'field--invalid': invalidKeys.includes('retiroConductor') }"
          >
            <span class="field__label">Conductor *</span>
            <SearchSelect
              v-model="retiro.conductorId"
              :options="conductorSelectOptions"
              placeholder="Buscar conductor…"
              aria-label="Conductor"
            />
          </label>
        </div>
        <p class="hint">Se pregunta cuando el cliente pide su vehículo: el conductor lo trae de vuelta.</p>
      </div>

      <form class="plate-form" novalidate @submit.prevent="manualRequestExit">
        <label class="field" :class="{ 'field--invalid': invalidKeys.includes('manualPlate') }">
          <span class="field__label">Placa del vehículo</span>
          <span class="field__row">
            <input
              v-model="manualPlate"
              class="input input--plate"
              type="text"
              placeholder="ABC123"
            />
            <UiButton type="submit" variant="primary" size="lg" icon="send" :disabled="busy || !store.live">
              Solicitar por placa
            </UiButton>
          </span>
        </label>
      </form>

      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Orden</th>
              <th>Vehículo</th>
              <th>Parqueado</th>
              <th>Acción</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in parkedOps" :key="row.opId">
              <td class="mono">{{ row.orderNumber }}</td>
              <td><span class="plate">{{ row.plate }}</span></td>
              <td :title="dateTime(row.since)">{{ dateTime(row.since) }}</td>
              <td>
                <div class="row-actions">
                  <UiButton
                    variant="primary"
                    size="md"
                    icon="send"
                    :disabled="busy || !store.live"
                    @click="requestExit(row)"
                  >
                    Solicitar retiro
                  </UiButton>
                  <a
                    class="wa"
                    :href="waLink(waMessage(row))"
                    target="_blank"
                    rel="noopener"
                    :aria-label="`Avisar al encargado por WhatsApp el retiro de ${row.plate}`"
                  >
                    <Icon name="phone" :size="14" /> WhatsApp
                  </a>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <EmptyState
        v-if="parkedOps.length === 0"
        compact
        icon="parking"
        title="No hay vehículos estacionados."
        hint="Cuando el patio estacione un vehículo aparece aquí para solicitar su retiro por placa."
      />

      <template #footer>
        <p v-if="waitingExit.length" class="foot-note">
          <Icon name="clock" :size="13" />
          {{ waitingExit.length }} retiro(s) avisado(s) al patio, esperando estar listo(s).
        </p>
        <p v-else class="foot-note">
          <Icon name="clock" :size="13" />
          Ningún retiro avisado al patio.
        </p>
      </template>
    </Card>
    </div>

    <div v-show="tab === 'entregas'" class="stack">
    <Card
      class="phase phase--entrega"
      icon="circle-dollar"
      title="Entregar y cobrar"
      hint="Paso 3 · Vehículos listos para entregar al cliente"
    >
      <p class="rule-note">
        <Icon name="info" :size="14" />
        <span>
          La entrega se cobra solo en efectivo o transferencia. No se pide firma: la evidencia si
          queda, en foto o video.
        </span>
      </p>

      <ul v-if="deliverable.length" class="job-list">
        <li v-for="row in deliverable" :key="row.opId" class="job">
          <div class="job__top">
            <div class="job__ident">
              <p class="plate plate--lg">{{ row.plate }}</p>
              <p class="job__order">Orden {{ row.orderNumber }} · {{ row.client }}</p>
            </div>
            <div class="job__money">
              <p class="job__due">{{ money(row.due) }}</p>
              <p class="job__paid">Abonado {{ money(row.paid) }}</p>
              <StatusBadge
                :status="row.due === 0 ? 'PAID' : 'PENDING'"
                :label="row.due === 0 ? 'Sin saldo' : 'Saldo pendiente'"
              />
            </div>
          </div>

          <div class="delegate">
            <span class="delegate__who">
              <Icon name="user" :size="13" />
              Delegada a {{ assigneeName(row.orderId) }}
            </span>
            <div class="delegate__controls">
              <SearchSelect
                :model-value="delegatee[row.opId] ?? ''"
                :options="staffSelectOptions"
                :disabled="busy || !store.live"
                placeholder="Buscar personal…"
                empty-label="Delegar a…"
                :aria-label="`Delegar la entrega de ${row.plate}`"
                @update:model-value="delegatee[row.opId] = $event"
              />
              <UiButton
                variant="outline"
                size="sm"
                icon="user-cog"
                :disabled="busy || !store.live"
                @click="delegate(row)"
              >
                Delegar
              </UiButton>
            </div>
          </div>

          <div class="job__actions">
            <UiButton
              class="tap"
              variant="primary"
              size="lg"
              icon="circle-check"
              :disabled="busy || !store.live || !!delivering"
              @click="openDelivery(row)"
            >
              Entregar y cobrar
            </UiButton>
          </div>
        </li>
      </ul>

      <EmptyState
        v-else
        icon="circle-check"
        tone="neutral"
        title="No hay vehículos listos para entrega."
        hint="Solicita el retiro en el paso 2: cuando el patio los marque listos vuelven a esta lista con su saldo."
      >
        <button type="button" class="jump" @click="tab = 'retiros'">Ir a solicitar retiro</button>
      </EmptyState>
    </Card>
    </div>

    <div v-show="tab === 'novedades'" class="stack">
    <Card
      class="phase phase--novedad"
      icon="warning"
      title="Novedades"
      hint="Paso 4 · Daños reportados en entregas de tu estación"
    >
      <ul v-if="dataset.damageClaims.filter(opInScope).length" class="claim-list">
        <li v-for="claim in dataset.damageClaims.filter(opInScope)" :key="claim.id" class="claim">
          <div class="claim__top">
            <span class="plate">{{ plateOf(claim.orderId) }}</span>
            <StatusBadge
              :status="claim.status"
              :label="
                claim.status === 'OPEN'
                  ? 'Abierta'
                  : claim.status === 'IN_REVIEW'
                    ? 'En revision'
                    : claim.status === 'APPROVED'
                      ? 'Aprobada'
                      : claim.status === 'PAID'
                        ? 'Pagada'
                        : 'Rechazada'
              "
            />
          </div>
          <p class="claim__note">{{ claim.description }}</p>
          <dl class="facts">
            <div class="facts__item">
              <dt class="facts__label">Orden</dt>
              <dd class="facts__value">{{ orderOfId(claim.orderId)?.orderNumber ?? '—' }}</dd>
            </div>
            <div class="facts__item">
              <dt class="facts__label">Cliente</dt>
              <dd class="facts__value">{{ clientOf(claim.orderId) }}</dd>
            </div>
            <div class="facts__item">
              <dt class="facts__label">Abierta</dt>
              <dd class="facts__value">{{ dateTime(claim.openedAt) }}</dd>
            </div>
          </dl>
        </li>
      </ul>
      <EmptyState
        v-else
        compact
        icon="shield"
        tone="neutral"
        title="Sin novedades registradas."
        hint="La novedad se reporta durante el paso 3, al entregar el vehículo: queda en el historial de esa orden."
      />
    </Card>
    </div>

    <div v-show="tab === 'bitacora'" class="stack">
    <Card
      icon="pin"
      title="Bitácora de seguimiento"
      hint="Entradas y salidas de parqueadero registradas por GPS"
    >
      <template #actions>
        <UiButton size="xs" icon="refresh" :loading="trackingBusy" @click="loadTracking">
          Actualizar
        </UiButton>
      </template>
      <ol v-if="tracking.length" class="tracking-list">
        <li v-for="ev in tracking" :key="ev.id" class="tracking">
          <span
            class="tracking__dot"
            :class="ev.eventType === 'ENTER' ? 'tracking__dot--in' : 'tracking__dot--out'"
          />
          <div class="tracking__body">
            <div class="tracking__top">
              <span class="tracking__what">{{ trackingEventLabel(ev.eventType) }}</span>
              <time class="tracking__when">{{ dateTime(ev.occurredAt) }}</time>
            </div>
            <div class="tracking__meta">
              <span class="plate">{{ plateOf(ev.orderId ?? '') }}</span>
              <span class="tracking__sep">·</span>
              <span>{{ orderNumberOf(ev.orderId) }}</span>
              <span class="tracking__sep">·</span>
              <span>{{ lotName(ev.parkingLotId) }}</span>
              <template v-if="ev.distanceM !== null">
                <span class="tracking__sep">·</span>
                <span>{{ Math.round(ev.distanceM) }} m</span>
              </template>
            </div>
          </div>
        </li>
      </ol>
      <EmptyState
        v-else-if="!trackingBusy"
        compact
        icon="pin"
        tone="neutral"
        title="Sin eventos de seguimiento."
        hint="El valet registra la entrada y salida del parqueadero automáticamente por GPS cuando tiene una orden activa."
      />
      <EmptyState v-else compact icon="loader" tone="info" title="Cargando bitácora." />
    </Card>
    </div>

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

    <PlateScannerModal
      v-if="showPlateScanner"
      @detected="onPlateDetected"
      @cancel="showPlateScanner = false"
    />
  </section>
    <Card
      v-if="showOrderDetails"
      class="phase"
      icon="file"
      :title="`Detalles de la orden`"
      :hint="selectedOrderId ? orderOfId(selectedOrderId)?.orderNumber || selectedOrderId : ''"
      flush
    >
      <template #header-actions>
        <UiButton variant="ghost" size="xs" icon="x" @click="showOrderDetails=false;selectedOrderId=null;selectedOrderMedia=[]">Cerrar</UiButton>
      </template>
      <div v-if="selectedOrderLoading" class="loading">Cargando evidencia...</div>
      <EvidenceSections v-else :items="selectedOrderMedia" />
    </Card>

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
  display: flex;
  align-items: center;
  gap: 0.35rem;
  margin-right: auto;
  font-size: 0.72rem;
  color: var(--muted);
}

/* Cada fase lleva su color de borde: de un vistazo se sabe en que punto esta. */
.phase {
  border-left: 3px solid var(--border-strong);
}

.phase--recepcion {
  border-left-color: var(--accent);
}

.phase--patio {
  border-left-color: var(--info);
}

.phase--entrega {
  border-left-color: var(--good);
}

.phase--novedad {
  border-left-color: var(--warn);
}

.block {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.subhead {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.72rem;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-2);
}

.field--span {
  grid-column: 1 / -1;
}

.field--check {
  flex-direction: row;
  align-items: center;
  gap: 0.45rem;
}

.field__row {
  display: flex;
  gap: 0.35rem;
}

.field__row > .input {
  flex: 1 1 auto;
  min-width: 0;
}

/* La placa se teclea contra un papel: mono, grande y en mayusculas. */
.input--plate {
  font-family: var(--mono);
  font-size: 1rem;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
}

/* Leer placa: el input de placa crece y el boton de OCR cierra la fila. */
.plate-control {
  display: flex;
  align-items: flex-end;
  gap: 0.4rem;
}

.plate-control .field--grow {
  flex: 1 1 auto;
  min-width: 0;
}

.hint {
  font-size: 0.68rem;
  color: var(--muted);
}

/* Etiqueta que abre el selector de archivo: no puede ser un boton real. */
.pick {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  min-height: 32px;
  padding: 0 0.6rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--surface-2);
  color: var(--text);
  font-size: 0.76rem;
  cursor: pointer;
}

.pick:hover {
  background: var(--surface-3);
}

.pick--primary {
  background: var(--accent-soft);
  border-color: var(--accent-line);
  color: var(--accent);
}

.hidden-input {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
  pointer-events: none;
}

.capture-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
}

.media-list {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.media-row {
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  padding: 0.55rem 0.6rem;
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  background: var(--surface-2);
}

.media-row__head {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.media-row__index {
  font-size: 0.72rem;
  font-weight: 600;
}

.media-row__tag {
  font-size: 0.62rem;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--accent);
  border: 1px solid var(--accent-line);
  border-radius: 999px;
  padding: 0.05rem 0.4rem;
}

/* El boton de quitar es solo icono, asi que el margen lo pone el contenedor. */
.media-row__head > :last-child {
  margin-left: auto;
}

.media-row__file {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  flex-wrap: wrap;
  font-size: 0.7rem;
}

.thumb {
  width: 48px;
  height: 48px;
  object-fit: cover;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
}

.link {
  font-size: 0.72rem;
}

/* Placa en mono y con peso: es el dato que se compara con el papel. */
.plate {
  font-family: var(--mono);
  font-size: 0.95rem;
  font-weight: 700;
  letter-spacing: 0.08em;
  color: var(--text);
}

.plate--lg {
  display: inline-block;
  font-size: 1.15rem;
  padding: 0.1rem 0.5rem;
  border-radius: var(--radius-sm);
  background: var(--accent-soft);
  border: 1px solid var(--accent-line);
}

.plate-form {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}

.plate-form .field__row .input {
  max-width: 16rem;
}

.row-actions {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  flex-wrap: wrap;
}

.wa {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  min-height: 32px;
  padding: 0 0.55rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--surface-2);
  color: var(--text-2);
  font-size: 0.74rem;
  text-decoration: none;
}

.wa:hover {
  background: var(--surface-3);
  color: var(--text);
  text-decoration: none;
}

/* Regla de la entrega (solo efectivo o transferencia), legible sin abrir el modal. */
.rule-note {
  display: flex;
  align-items: flex-start;
  gap: 0.4rem;
  padding: 0.5rem 0.6rem;
  border: 1px solid var(--info-line);
  border-radius: var(--radius-md);
  background: var(--info-soft);
  color: var(--text-2);
  font-size: 0.74rem;
}

.rule-note > :first-child {
  color: var(--info);
  margin-top: 0.1rem;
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
  gap: 0.6rem;
  padding: 0.7rem 0.75rem;
  border: 1px solid var(--good-line);
  border-radius: var(--radius-lg);
  background: var(--surface-2);
}

.job__top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.6rem;
  flex-wrap: wrap;
}

.job__ident {
  min-width: 0;
}

.job__order {
  margin-top: 0.25rem;
  font-family: var(--mono);
  font-size: 0.72rem;
  color: var(--muted);
}

.job__money {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 0.25rem;
}

.job__due {
  font-family: var(--mono);
  font-size: 1.05rem;
  font-weight: 600;
  color: var(--text);
}

.job__paid {
  font-family: var(--mono);
  font-size: 0.7rem;
  color: var(--muted);
}

.job__actions {
  display: flex;
  gap: 0.5rem;
}

/* Objetivo tactil: 44px en la accion que cobra y entrega. */
.tap {
  min-height: 44px;
  flex: 1 1 auto;
}

.delegate {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}

.delegate__who {
  display: flex;
  align-items: center;
  gap: 0.3rem;
  font-size: 0.72rem;
  color: var(--muted);
}

.delegate__controls {
  display: flex;
  align-items: center;
  gap: 0.35rem;
}

.delegate__controls select {
  max-width: 12rem;
}

.claim-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
}

.claim {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  padding: 0.6rem 0.7rem;
  border: 1px solid var(--warn-line);
  border-radius: var(--radius-lg);
  background: var(--surface-2);
}

.claim__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}

.claim__note {
  font-size: 0.8rem;
  color: var(--text);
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
  font-size: 0.64rem;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
}

.facts__value {
  margin: 0;
  font-family: var(--mono);
  font-size: 0.8rem;
  color: var(--text-2);
}

/* Bitácora de seguimiento: linea de tiempo de entradas/salidas del parqueadero. */
.tracking-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.tracking {
  display: flex;
  align-items: flex-start;
  gap: 0.6rem;
  padding: 0.55rem 0.7rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--surface-2);
}

.tracking__dot {
  flex: none;
  width: 0.6rem;
  height: 0.6rem;
  margin-top: 0.35rem;
  border-radius: 50%;
  background: var(--muted);
}

.tracking__dot--in {
  background: var(--good);
  box-shadow: 0 0 0 3px var(--good-soft);
}

.tracking__dot--out {
  background: var(--warn);
  box-shadow: 0 0 0 3px var(--warn-soft);
}

.tracking__body {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  min-width: 0;
}

.tracking__top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.5rem;
}

.tracking__what {
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--text);
}

.tracking__when {
  flex: none;
  font-size: 0.7rem;
  color: var(--muted);
}

.tracking__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.3rem;
  font-size: 0.75rem;
  color: var(--text-2);
}

.tracking__sep {
  color: var(--muted);
}

/* Enlace interno del estado vacio: lleva al paso que desbloquea la lista. */
.jump {
  display: inline-flex;
  align-items: center;
  min-height: 32px;
  padding: 0 0.6rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--surface-3);
  color: var(--text);
  font-family: inherit;
  font-size: 0.76rem;
  cursor: pointer;
  text-decoration: none;
}

.jump:hover {
  border-color: var(--accent-line);
  color: var(--accent);
  text-decoration: none;
}

.receipt__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 0.3rem 1rem;
  margin: 0;
}

.receipt__grid > div {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.6rem;
  border-bottom: 1px dashed var(--border);
  padding: 0.25rem 0;
}

.receipt__grid dt {
  font-size: 0.68rem;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
}

.receipt__grid dd {
  margin: 0;
  font-size: 0.82rem;
  color: var(--text);
  text-align: right;
}

.receipt__note {
  font-size: 0.72rem;
  color: var(--muted);
}

.receipt__actions {
  display: flex;
  gap: 0.5rem;
  flex-wrap: wrap;
}

/* En una Card flush el estado vacio necesita el aireo que el Card ya no da. */
.flush-state {
  margin: 0.85rem 1.05rem 1.05rem;
}

/* Al imprimir solo sale el recibo: el resto de la pantalla es operacion. */
@media print {
  .stack > *:not(.receipt-scope),
  .receipt-scope > *:not(.receipt),
  .receipt__actions {
    display: none !important;
  }
}

@media (min-width: 48rem) {
  .job__actions {
    justify-content: flex-end;
  }

  .tap {
    flex: 0 0 auto;
    min-width: 15rem;
  }
}
/* Tabs de fase: mismo lenguaje que la consola de administracion. */
.tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem;
  padding: 0.22rem;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}

.tabs__btn {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  min-height: 2.2rem;
  padding: 0 0.7rem;
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  color: var(--text-2);
  font-family: inherit;
  font-size: 0.8rem;
  cursor: pointer;
  transition:
    background-color 0.15s ease,
    color 0.15s ease;
}

.tabs__btn:hover {
  background: var(--surface-3);
  color: var(--text);
}

.tabs__btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.tabs__btn--on {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--on-accent);
  font-weight: 600;
}

.tabs__count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 1.2rem;
  height: 1.2rem;
  padding: 0 0.3rem;
  border-radius: 999px;
  background: var(--surface-3);
  color: var(--text-2);
  font-size: 0.68rem;
  font-variant-numeric: tabular-nums;
}

.tabs__btn--on .tabs__count {
  background: color-mix(in srgb, var(--on-accent) 22%, transparent);
  color: var(--on-accent);
}









</style>

    
