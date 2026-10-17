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

import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch, watchEffect } from 'vue';
import { storeToRefs } from 'pinia';
import { useAuthStore } from '@/stores/auth';
import { useDataStore } from '@/stores/data';
import { useOpsAction } from '@/composables/useOpsAction';
import { usePager } from '@/composables/usePager';
import SignaturePad from '@/components/SignaturePad.vue';
import DeliveryModal from '@/components/DeliveryModal.vue';
import PlateScannerModal from '@/components/PlateScannerModal.vue';
import BottomSheet from '@/components/ui/BottomSheet.vue';
import Pager from '@/components/ui/Pager.vue';
import Icon from '@/components/Icon.vue';
import StatusBadge from '@/components/StatusBadge.vue';
import PlateTag from '@/components/PlateTag.vue';
import TrackingProgress from '@/components/TrackingProgress.vue';
import TrackingStepper from '@/components/TrackingStepper.vue';
import { sectionCounts, useSection } from '@/lib/role-nav';
import CarTop from '@/components/CarTop.vue';
import UiButton from '@/components/ui/Button.vue';
import Card from '@/components/ui/Card.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import SearchSelect from '@/components/SearchSelect.vue';
import StatTile from '@/components/ui/StatTile.vue';
import StatRail from '@/components/ui/StatRail.vue';
import { useDeliveryCheckout, type DeliveryTarget } from '@/composables/useDeliveryCheckout';
import { activeShift, shiftWindow } from '@/lib/shifts';
import {
  createCustomer,
  createInspection,
  createOrder,
  createVehicle,
  discardPendingOrder,
  findCustomerByPhone,
  findOpenOrderForVehicle,
  findVehicleByPlate,
  listVehiclesForUser,
  listServiceOptions,
  listStaffOptions,
  listUserStations,
  listSectors,
  listStations,
  saveSignature,
  sendWhatsAppMessage,
  listWhatsappMessages,
  setOrderDeliveryAssignment,
  setOrderDeliveryLocation,
  setOrderDestination,
  setOrderReceivedBy,
  setOrderStatus,
  revertOrder,
  cancelParkingExitRequest,
  setParkingOperationStatus,
  uploadOrderMedia,
  listOrderMedia,
  type MediaType,
  type OrderMediaItem,
  type SectorOption,
  type ServiceOption,
  type StaffOption,
  type StationOption,
  type WhatsappMessage,
} from '@/core/operations';
import { dateTime, money } from '@/lib/format';
import { canRevert, revertTier } from '@/lib/revert';
import type { OrderStatus, ParkingOperationStatus } from '@valetparking/shared';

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
  serviceId: '',
  // Restaurante donde se recibe el vehiculo: un mismo operario puede cubrir
  // mas de uno, asi que se elige en cada recepcion (no se asume la estacion).
  receivedStationId: '',
  hasDamage: false,
  observations: '',
});

/** Modelos del catalogo para la marca elegida (`otro` = texto libre). */
// (marca, modelo y color fueron eliminados del formulario de recepción)

/**
 * Formulario de recepción plegado por defecto: así la lista de vehículos
 * recibidos queda a la vista sin tener que pasar el formulario completo.
 */
const formOpen = ref(false);

/** Al abrir el formulario, lleva el foco al primer campo (un toque menos). */
const nameInput = ref<HTMLInputElement | null>(null);
watch(formOpen, (open) => {
  if (open) void nextTick(() => nameInput.value?.focus());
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
  autofilledPlate = false;
  showPlateScanner.value = false;
  schedulePlateCheck();
}

/** El operador escribió o leyó la placa: ya no la puso el autocompletado. */
function onPlateTyped(): void {
  // Normaliza mientras se escribe: mayúsculas, sin guiones ni espacios y tope
  // de 10 (la placa se guarda como ABC123, así que evita duplicados por formato).
  form.plate = form.plate.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
  autofilledPlate = false;
  schedulePlateCheck();
}

/** Destino (restaurante/sector/lugar libre): se pide al solicitar el retiro. */
const retiro = reactive({
  destinationStationId: '',
  sectorId: '',
  /** Lugar de entrega en texto libre cuando el destino es "Otro". */
  deliveryLocation: '',
});

/**
 * Destino por defecto del retiro en esta sesion: el sector de la estacion
 * asignada y el unico restaurante de la sede si solo hay uno. Se usa tanto al
 * montar como al abrir cada retiro, para que el destino del retiro anterior no
 * se arrastre al siguiente en silencio.
 */
function defaultRetiro(): {
  destinationStationId: string;
  sectorId: string;
  deliveryLocation: string;
} {
  const single = restaurants.value.length === 1 ? restaurants.value[0] : undefined;
  return {
    destinationStationId: single?.id ?? '',
    sectorId: assignedStation.value?.defaultSectorId ?? '',
    deliveryLocation: '',
  };
}

/**
 * Restaurante de recogida por defecto: el que tenga asignado el operario si es
 * un restaurante valido, o el unico de la sede (para no obligar a elegir cuando
 * no hay con que comparar). Con varios siempre arranca en la estacion asignada.
 */
function defaultReceivedStation(): string {
  const assigned = restaurants.value.find((r) => r.id === assignedStation.value?.id);
  if (assigned) return assigned.id;
  return restaurants.value.length === 1 ? restaurants.value[0]?.id ?? '' : '';
}

/** Cambio de fase visible: recibe, pide retiro o entrega. */
const tab = useSection(['recibir', 'retiros', 'entregas', 'historial'] as const, 'recibir');

/**
 * Acordeón de recepción: cada sección se pliega al completarse y abre la
 * siguiente, para que el formulario no sea un scroll de dos pantallas. Arranca
 * con Cliente abierto y el resto plegado (el botón "Recibir" queda a la vista).
 */
type SectionKey = 'cliente' | 'vehiculo' | 'objetos' | 'evidencia' | 'estado' | 'firma';

const openSections = reactive<Record<SectionKey, boolean>>({
  cliente: true,
  vehiculo: false,
  objetos: false,
  evidencia: false,
  estado: false,
  firma: false,
});

function toggleSection(key: SectionKey): void {
  openSections[key] = !openSections[key];
}

/* ------------------ Layout configurable desde DESARROLLADOR ---------------- */

/**
 * Cómo se muestra el formulario de recepción. Lo elige DEVELOPER desde su panel
 * (`app_settings.reception_layout`) y llega en el dataset, así que cambia en
 * vivo para todos los dispositivos:
 *  - `steps`: asistente de 4 pasos con barra de progreso.
 *  - `page`: todo el formulario en una sola pantalla.
 *  - `accordion`: secciones plegables que avanzan al completarse.
 */
type LayoutMode = 'steps' | 'page' | 'accordion';
const LAYOUT_VALUES: readonly LayoutMode[] = ['steps', 'page', 'accordion'];
const layout = computed<LayoutMode>(() => {
  const value = store.dataset.settings?.reception_layout ?? '';
  return (LAYOUT_VALUES as readonly string[]).includes(value) ? (value as LayoutMode) : 'steps';
});
const isSteps = computed(() => layout.value === 'steps');
const isAccordion = computed(() => layout.value === 'accordion');

/** Cada sección pertenece a un paso del asistente (pasos 2 y 3 agrupan dos). */
const STEP_OF_SECTION: Record<SectionKey, number> = {
  cliente: 1,
  vehiculo: 2,
  objetos: 2,
  evidencia: 3,
  estado: 3,
  firma: 4,
};

const STEPS = [
  { n: 1, title: 'Cliente', hint: 'Quién entrega el vehículo' },
  { n: 2, title: 'Vehículo', hint: 'Placa, servicio y objetos de valor' },
  { n: 3, title: 'Evidencia', hint: 'Video del estado de ingreso' },
  { n: 4, title: 'Firma', hint: 'Conformidad del cliente' },
] as const;
const step = ref(1);
const lastStep = STEPS.length;
const currentStep = computed(() => STEPS[step.value - 1] ?? STEPS[0]);

/** Si el cuerpo de una sección se ve según el layout activo. */
function sectionOpen(key: SectionKey): boolean {
  if (layout.value === 'page') return true;
  if (layout.value === 'steps') return STEP_OF_SECTION[key] === step.value;
  return openSections[key];
}

/**
 * Si el bloque completo (cabecera incluida) se muestra. En modo pasos solo se
 * ve el bloque del paso actual: así no quedan las seis cabeceras del acordeón
 * asomando junto a la barra de progreso (mezcla de los tres estilos).
 */
function sectionVisible(key: SectionKey): boolean {
  return !isSteps.value || STEP_OF_SECTION[key] === step.value;
}

/** Orden de las secciones tal como aparecen en el formulario. */
const SECTION_ORDER: SectionKey[] = ['cliente', 'vehiculo', 'objetos', 'evidencia', 'estado', 'firma'];

/** Primera sección de cada paso: la que ya nombra el título del encabezado. */
const primarySection = computed<SectionKey>(
  () => SECTION_ORDER.find((key) => STEP_OF_SECTION[key] === step.value) ?? 'cliente',
);

/**
 * Si se ve la subcabecera del bloque. En modo pasos el paso ya tiene su título
 * en el encabezado, así que la primera sección no repite el rótulo; las
 * secciones extra del mismo paso (objetos, estado) conservan la suya.
 */
function showSubhead(key: SectionKey): boolean {
  return !isSteps.value || key !== primarySection.value;
}

/** En modo pasos el formulario siempre está desplegado (no hay plegado). */
const bodyVisible = computed(() => isSteps.value || formOpen.value);

function goStep(n: number): void {
  step.value = Math.min(Math.max(n, 1), lastStep);
}

function prevStep(): void {
  clear();
  goStep(step.value - 1);
}

/** En modo pasos el formulario no se pliega: enfoca al entrar al paso 1. */
watch([isSteps, step], ([steps, n]) => {
  if (steps && n === 1) void nextTick(() => nameInput.value?.focus());
});

/**
 * Firma en pantalla dedicada: en vez de un lienzo dentro del formulario, el
 * operario pasa el celular al cliente y firma a pantalla completa.
 */
const signOpen = ref(false);

/** Daños frecuentes: un toque añade el texto a las observaciones (sin teclear). */
const DAMAGE_CHIPS = ['Rayón', 'Golpe', 'Vidrio roto', 'Espejo', 'Llanta', 'Óxido'] as const;
const chipsOn = ref<string[]>([]);

function syncChips(): void {
  const free = form.observations
    .split(' · ')
    .map((s) => s.trim())
    .filter((s) => s && !(DAMAGE_CHIPS as readonly string[]).includes(s));
  form.observations = [...chipsOn.value, ...free].join(' · ');
}

function toggleDamageChip(label: string): void {
  const i = chipsOn.value.indexOf(label);
  if (i >= 0) chipsOn.value.splice(i, 1);
  else chipsOn.value.push(label);
  if (chipsOn.value.length) form.hasDamage = true;
  syncChips();
}
const FIELD_SECTION: Record<string, SectionKey> = {
  name: 'cliente',
  phone: 'cliente',
  plate: 'vehiculo',
  serviceId: 'vehiculo',
  receivedStationId: 'vehiculo',
  vehicleMedia: 'evidencia',
  signature: 'firma',
};

/**
 * Recepción en un solo flujo: si la validación falla, abre la sección del
 * primer campo inválido y lleva al operario hasta él.
 */
watch(
  () => invalidKeys.value.length,
  (len) => {
    if (!len) return;
    const section = FIELD_SECTION[invalidKeys.value[0] ?? ''];
    if (section) {
      openSections[section] = true;
      if (isSteps.value) step.value = STEP_OF_SECTION[section];
    }
    void nextTick(() => {
      document
        .querySelector('.field--invalid')
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  },
);

const selectedService = computed(() => services.value.find((s) => s.id === form.serviceId) ?? null);

/** Destino: los restaurantes de la sede, que es a donde va el cliente. */
const restaurants = computed(() =>
  stations.value.filter((s) => s.type === 'RESTAURANT' && s.isActive),
);

/** Restaurante elegido en el formulario de recepcion (donde se recibe el carro). */
const receivedStation = computed(
  () => restaurants.value.find((r) => r.id === form.receivedStationId) ?? null,
);

const staffSelectOptions = computed(() =>
  staff.value.map((s) => ({
    value: s.id,
    label: `${s.name} ${s.lastName ?? ''}`.trim(),
    hint: s.roles.join(' + '),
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
  resize: () => void;
}

const signaturePad = ref<SignaturePadExposed | null>(null);
const vehicleMedia = ref<MediaDraft[]>([]);

/* ------------------------- Acordeón: completado --------------------------- */

/** Secciones completas: al completarse se pliegan y abren la siguiente. */
const clienteDone = computed(() => form.name.trim().length >= 2 && form.phone.trim().length >= 7);
const vehiculoDone = computed(
  () =>
    form.plate.trim().length >= 5 &&
    Boolean(form.serviceId) &&
    (restaurants.value.length === 0 || Boolean(form.receivedStationId)),
);
const evidenciaDone = computed(() => vehicleMedia.value.some((v) => v.file && v.mediaType === 'VIDEO'));
/** La firma no se puede inferir del formulario: la avisa el pad. */
const firmaDone = ref(false);

/** Avanza al siguiente paso validando solo los obligatorios del actual. */
function nextStep(): void {
  if (step.value === 1) {
    if (
      !validate([
        required('name', 'Nombre', form.name),
        required('phone', 'Celular', form.phone),
      ])
    ) {
      return;
    }
  } else if (step.value === 2) {
    if (
      !validate([
        required('plate', 'Placa', form.plate),
        required('serviceId', 'Servicio', form.serviceId),
        ...(restaurants.value.length > 0
          ? [required('receivedStationId', 'Restaurante de recogida', form.receivedStationId)]
          : []),
      ])
    ) {
      return;
    }
  } else if (step.value === 3 && !evidenciaDone.value) {
    reject('El video del vehículo es obligatorio.', 'vehicleMedia');
    return;
  }
  clear();
  goStep(step.value + 1);
}

/**
 * Avanza a la siguiente sección al SALIR de una completa, no mientras se
 * escribe: el operario termina de teclear el celular o la placa sin que el
 * formulario salte solo. Si el foco sigue dentro de la misma sección, espera.
 */
function advanceOnBlur(
  event: FocusEvent,
  from: SectionKey,
  to: SectionKey,
  done: boolean,
): void {
  const next = event.relatedTarget as Node | null;
  const block = (event.currentTarget as Element | null)?.closest('.block.acc');
  if (block && next && block.contains(next)) return;
  if (!done) return;
  openSections[from] = false;
  openSections[to] = true;
}

function blurCliente(event: FocusEvent): void {
  advanceOnBlur(event, 'cliente', 'vehiculo', clienteDone.value);
}

function blurVehiculo(event: FocusEvent): void {
  advanceOnBlur(event, 'vehiculo', 'evidencia', vehiculoDone.value);
}

// La evidencia es una acción discreta (elegir el video): ahí sí avanza solo.
watch(evidenciaDone, (done) => {
  if (!done) return;
  openSections.evidencia = false;
  openSections.firma = true;
});

/** El pad vive oculto (mide 1px); al abrir la pantalla de firma se reajusta. */
watch(signOpen, (open) => {
  if (open) void nextTick(() => signaturePad.value?.resize());
});

/** El video abre la camara directo; la foto es para enfocar algo puntual. */
function captureVehicleMedia(event: Event, kind: 'PHOTO' | 'VIDEO'): void {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0] ?? null;
  input.value = '';
  if (!file) return;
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
    form.receivedStationId = defaultReceivedStation();
    const parking = services.value.find((s) => s.serviceType === 'PARKING');
    form.serviceId = (parking ?? services.value[0])?.id ?? '';
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  }
  void loadWaMessages();
});

onBeforeUnmount(() => {
  if (lookupTimer) clearTimeout(lookupTimer);
  if (plateCheckTimer) clearTimeout(plateCheckTimer);
  if (receiptTimer) clearTimeout(receiptTimer);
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
  form.serviceId = '';
  form.receivedStationId = defaultReceivedStation();
  form.hasDamage = false;
  form.observations = '';
  hasValuables.value = false;
  valuables.value = [];
  vehicleMedia.value = [];
  if (lookupTimer) clearTimeout(lookupTimer);
  if (plateCheckTimer) clearTimeout(plateCheckTimer);
  autofilled = false;
  autofilledPlate = false;
  lookupState.value = 'idle';
  plateAlert.value = null;
  signaturePad.value?.clear();
  firmaDone.value = false;
  signOpen.value = false;
  step.value = 1;
  chipsOn.value = [];
  // El acordeón vuelve a empezar por Cliente en el siguiente ingreso.
  openSections.cliente = true;
  openSections.vehiculo = false;
  openSections.objetos = false;
  openSections.evidencia = false;
  openSections.estado = false;
  openSections.firma = false;
}

const lookupState = ref<'idle' | 'found' | 'new'>('idle');
let lookupTimer: ReturnType<typeof setTimeout> | undefined;
/** El nombre en pantalla vino del autocompletado (no lo escribio el operador). */
let autofilled = false;
/** La placa en pantalla vino del autocompletado (no la escribio el operador). */
let autofilledPlate = false;

/** Aviso cuando la placa ya tiene un registro abierto (carro todavia adentro). */
const plateAlert = ref<string | null>(null);
let plateCheckTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Busca el cliente apenas el operador termina de escribir el celular.
 *
 * La coincidencia es exacta (`findCustomerByPhone` compara el numero completo),
 * asi que un numero a medias nunca autocompleta: solo cuando lo escrito iguala
 * un telefono ya registrado. El debounce evita consultar en cada tecla.
 */
function scheduleLookup(): void {
  if (lookupTimer) clearTimeout(lookupTimer);
  if (form.phone.replace(/\D/g, '').length < 7) {
    lookupState.value = 'idle';
    return;
  }
  lookupTimer = setTimeout(() => void runLookup(), 450);
}

async function runLookup(): Promise<void> {
  const phone = `${form.countryCode}${form.phone.trim()}`;
  let found: Awaited<ReturnType<typeof findCustomerByPhone>> = null;
  try {
    found = await findCustomerByPhone(phone);
  } catch {
    lookupState.value = 'idle';
    return;
  }
  // Una respuesta lenta no debe pisar un numero que ya cambio.
  if (`${form.countryCode}${form.phone.trim()}` !== phone) return;
  if (found) {
    form.name = found.name;
    form.lastName = found.lastName;
    autofilled = true;
    // Rellena la placa con el vehiculo mas reciente del cliente, si aun no hay
    // una escrita a mano. Si el cliente tiene varios, el operador la ajusta.
    if (!form.plate.trim()) {
      try {
        const vehicles = await listVehiclesForUser(found.id);
        const plate = vehicles[0]?.plate;
        if (plate && `${form.countryCode}${form.phone.trim()}` === phone) {
          form.plate = plate;
          autofilledPlate = true;
          schedulePlateCheck();
        }
      } catch {
        /* sin red: la placa se escribe a mano */
      }
    }
    lookupState.value = 'found';
  } else {
    // Si el nombre o la placa los habia puesto el autocompletado, se limpian.
    if (autofilled) {
      form.name = '';
      form.lastName = '';
      autofilled = false;
    }
    if (autofilledPlate) {
      form.plate = '';
      autofilledPlate = false;
    }
    lookupState.value = 'new';
  }
}

/** El operador escribio el nombre a mano: ya no es un autocompletado. */
function onCustomerTyped(): void {
  autofilled = false;
}

watch(() => [form.countryCode, form.phone] as const, () => {
  scheduleLookup();
  schedulePlateCheck();
});

/* --------------------- Placa ya registrada (duplicado) -------------------- */
/**
 * Avisa si la placa ya tiene una orden abierta: no puede estar dos veces
 * adentro del parqueadero. Si la orden ya se cerro (vino otro dia), se permite.
 */
function schedulePlateCheck(): void {
  if (plateCheckTimer) clearTimeout(plateCheckTimer);
  plateAlert.value = null;
  const plate = form.plate.trim();
  if (plate.replace(/[^A-Za-z0-9]/g, '').length < 5) return;
  plateCheckTimer = setTimeout(() => void checkPlate(), 450);
}

async function checkPlate(): Promise<void> {
  const plate = form.plate.trim();
  if (!plate) {
    plateAlert.value = null;
    return;
  }
  const phone = `${form.countryCode}${form.phone.trim()}`;
  try {
    const known = await findVehicleByPlate(plate);
    // Una respuesta lenta no debe pisar una placa que ya cambio.
    if (form.plate.trim() !== plate) return;
    if (!known) {
      plateAlert.value = null;
      return;
    }
    const open = await findOpenOrderForVehicle(known.id);
    if (form.plate.trim() !== plate) return;
    if (open) {
      plateAlert.value = `Ya existe un registro con esta placa (${open.orderNumber}).`;
      return;
    }
    // La placa ya pertenece a otro cliente: no se puede reingresar a otro nombre.
    if (known.customerId && lookupState.value !== 'idle') {
      const owner = await findCustomerByPhone(phone);
      if (form.plate.trim() !== plate) return;
      if (!owner || owner.id !== known.customerId) {
        plateAlert.value = 'Esta placa ya está registrada a otro cliente.';
        return;
      }
    }
    plateAlert.value = null;
  } catch {
    /* sin red: el alta vuelve a validar antes de crear la orden */
  }
}

/* ------------------------------- Recepcion -------------------------------- */

interface Receipt {
  orderNumber: string;
  orderId: string;
  customerId: string;
  client: string;
  phone: string;
  plate: string;
  service: string;
  total: number;
  station: string;
  receiver: string;
  receivedAt: string;
  signed: boolean;
  /** Estado del aviso de recepcion por WhatsApp (se actualiza al enviarlo). */
  wa?: WaSendState;
}
const receipt = ref<Receipt | null>(null);

/**
 * El recibo se muestra un momento y se cierra solo, para dejar el formulario
 * listo para el siguiente vehiculo sin que el operario tenga que pulsar nada.
 */
const RECEIPT_AUTO_CLOSE_MS = 10_000;
let receiptTimer: ReturnType<typeof setTimeout> | undefined;

function closeReceipt(): void {
  if (receiptTimer) clearTimeout(receiptTimer);
  receiptTimer = undefined;
  receipt.value = null;
}

function showReceipt(next: Receipt): void {
  receipt.value = next;
  if (receiptTimer) clearTimeout(receiptTimer);
  receiptTimer = setTimeout(closeReceipt, RECEIPT_AUTO_CLOSE_MS);
}

function receiverName(receiver: string | null): string {
  if (!receiver || receiver === auth.profile?.id) return auth.displayName || 'Yo';
  const person = dataset.value.users.find((u) => u.id === receiver);
  return person ? `${person.name} ${person.lastName}`.trim() : 'Otra persona';
}

function waReceptionText(r: Receipt): string {
  return (
    `Hola ${r.client}, recibimos tu vehículo ${r.plate} (orden ${r.orderNumber}) en ${r.station}. ` +
    'Responde "retiro" por aquí cuando quieras que lo traigamos a la recepción.'
  );
}

/** Avisa al cliente que su vehiculo quedo registrado (reintentable). */
async function sendReceptionWhatsApp(r: Receipt): Promise<void> {
  r.wa = { state: 'sending', at: new Date().toISOString() };
  try {
    await sendWhatsAppMessage({
      customerId: r.customerId,
      orderId: r.orderId,
      branchId: branchId.value ?? undefined,
      text: waReceptionText(r),
    });
    r.wa = { state: 'ok', at: new Date().toISOString() };
  } catch (cause) {
    r.wa = {
      state: 'error',
      at: new Date().toISOString(),
      error: cause instanceof Error ? cause.message : String(cause),
    };
  }
}

async function receive(): Promise<void> {
  if (
    !validate([
      required('name', 'Nombre', form.name),
      required('phone', 'Celular', form.phone),
      required('plate', 'Placa', form.plate),
      required('serviceId', 'Servicio', form.serviceId),
      ...(restaurants.value.length > 0
        ? [required('receivedStationId', 'Restaurante de recogida', form.receivedStationId)]
        : []),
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

  // El video es la prueba del estado con el que entra el carro: es OBLIGATORIO.
  // La foto es opcional y sirve para enfocar un detalle.
  const vehicleItems = vehicleMedia.value.filter((v) => v.file);
  if (!vehicleItems.some((item) => item.mediaType === 'VIDEO')) {
    reject('El video del vehículo es obligatorio.', 'vehicleMedia');
    return;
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

  // Un mismo carro no puede estar dos veces en el sistema: si la placa ya
  // tiene una orden sin cerrar (PENDING/IN_PROGRESS), se avisa y no se recibe.
  // Se comprueba contra el servidor para cubrir el caso de otro dispositivo;
  // si la comprobacion falla (offline) se intenta recibir igual.
  try {
    const knownVehicle = await findVehicleByPlate(form.plate);
    if (knownVehicle) {
      const openOrder = await findOpenOrderForVehicle(knownVehicle.id);
      if (openOrder) {
        const message = `Ya existe un registro con esta placa (${openOrder.orderNumber}).`;
        plateAlert.value = message;
        reject(message, 'plate');
        return;
      }
      // La placa ya es de otro cliente: no se puede registrar a otro nombre.
      if (knownVehicle.customerId) {
        const owner = await findCustomerByPhone(phone);
        if (!owner || owner.id !== knownVehicle.customerId) {
          const message = 'Esta placa ya está registrada a otro cliente.';
          plateAlert.value = message;
          reject(message, 'plate');
          return;
        }
      }
    }
  } catch {
    // Sin red: el alta valida igual y el numero de orden no se pierde.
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
    brand: undefined,
    model: undefined,
    color: undefined,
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
      stationId: form.receivedStationId || assignedStationId.value,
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

    const station =
      receivedStation.value?.name ?? assignedStation.value?.name ?? branchName.value;
    showReceipt({
      orderNumber: created.orderNumber,
      orderId: created.id,
      customerId: customer.id,
      client: `${form.name} ${form.lastName}`.trim(),
      phone: phone,
      plate: form.plate.toUpperCase(),
      service: service.name,
      total: service.price,
      station,
      receiver: receiverName(receiver),
      receivedAt: new Date().toISOString(),
      signed: Boolean(signature),
    });

    // Aviso al cliente por WhatsApp (best-effort: no debe romper la recepcion).
    // El recibo muestra si se envio o no, con opcion de reintentar.
    if (receipt.value) void sendReceptionWhatsApp(receipt.value);

    return created;
  }, 'Vehículo recibido', {
    action: 'order.create',
    module: 'orders',
    entityType: 'order',
    entityId: null,
    detail: { source: 'WALK_IN', plate: form.plate.toUpperCase() },
    kind: 'user_action',
    status: 'success',
  });

  // Limpieza automatica al terminar: el formulario queda listo para el siguiente
  // vehiculo sin que el operador tenga que pulsar nada.
  if (ok) {
    resetForm();
    formOpen.value = false;
  }
}

/* ------------------------------- Listados --------------------------------- */

/**
 * Alcance del BANCO: su sede completa.
 *
 * Un mismo operario puede cubrir varios restaurantes de la sede y elige en
 * cada recepcion desde cual recibe, asi que la vista no se limita a una sola
 * estacion. Sin sede el filtro no se relaja en live (en demo se ve todo).
 */
function inScope(order: { branchId: string }): boolean {
  if (branchId.value) return order.branchId === branchId.value;
  return !store.live;
}

/** Buscador por placa, cliente u orden: filtra la lista de la pestaña activa. */
const search = ref('');

/**
 * El vehiculo sigue "adentro" mientras no se le haya pedido el retiro: recien
 * recibido (sin operacion), tomado por el valet o ya parqueado. Al solicitar el
 * retiro deja de aparecer aqui y pasa a "Retiros": un vehiculo vive en una sola
 * pestaña a la vez.
 */
function stillInside(orderId: string): boolean {
  const op = opOf(orderId);
  return !op || op.status === 'RECEIVED' || op.status === 'PARKED';
}

/** Coincide con el buscador por placa, cliente u orden (vacio = todo). */
function matchesSearch(orderId: string, plate: string): boolean {
  const q = search.value.trim().toLowerCase();
  if (!q) return true;
  const client = clientOf(orderId).toLowerCase();
  const orderNumber = orderOfId(orderId)?.orderNumber.toLowerCase() ?? '';
  return plate.toLowerCase().includes(q) || client.includes(q) || orderNumber.includes(q);
}

/** Vehiculos adentro (aun sin retiro pedido) de la sede. */
const receivedList = computed(() =>
  dataset.value.orders
    .filter(
      (o) =>
        o.status === 'IN_PROGRESS' && inScope(o) && stillInside(o.id) && matchesSearch(o.id, plateOf(o.id)),
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 30),
);

/** Vehiculos recibidos, de 3 en 3 para no llenar la pantalla del telefono. */
const {
  page: recibidosPage,
  pageCount: recibidosPageCount,
  paged: recibidosRows,
  next: recibidosNext,
  prev: recibidosPrev,
} = usePager(receivedList, 3);

/** Operacion de parqueo de una orden. */
function opOf(orderId: string) {
  return dataset.value.parkingOperations.find((p) => p.orderId === orderId);
}

/** Estado crudo de la operacion de parqueo de una orden (para el carrito). */
function opStatusOf(orderId: string): ParkingOperationStatus | null {
  return opOf(orderId)?.status ?? null;
}

/**
 * Estado del vehiculo recibido segun su operacion de parqueo:
 *   sin operacion -> en espera de que el valet recoja las llaves;
 *   RECEIVED      -> llaves tomadas, va hacia el parqueadero;
 *   PARKED        -> confirmado en el parqueadero;
 *   EXIT_REQUESTED-> lo piden, se esta alistando;
 *   READY_FOR_DELIVERY -> listo y en camino a la entrega.
 */
function receivedStatus(orderId: string): { status: string; label: string } {
  const status = dataset.value.parkingOperations.find((p) => p.orderId === orderId)?.status;
  switch (status) {
    case undefined:
      return { status: 'PENDING', label: 'En espera de recogida' };
    case 'RECEIVED':
      return { status: 'IN_PROGRESS', label: 'En movimiento' };
    case 'PARKED':
      return { status: 'PARKED', label: 'Parqueado' };
    case 'EXIT_REQUESTED':
      return { status: 'EXIT_REQUESTED', label: 'Alistando' };
    case 'READY_FOR_DELIVERY':
      return { status: 'READY_FOR_DELIVERY', label: 'En camino' };
    default:
      return { status: 'DELIVERED', label: 'Entregado' };
  }
}

function plateOf(orderId: string): string {
  const order = dataset.value.orders.find((o) => o.id === orderId);
  return dataset.value.vehicles.find((v) => v.id === order?.vehicleId)?.plate ?? '—';
}

function customerOf(orderId: string) {
  const order = dataset.value.orders.find((o) => o.id === orderId);
  return dataset.value.customers.find((c) => c.id === order?.userId) ?? null;
}

function clientOf(orderId: string): string {
  const customer = customerOf(orderId);
  return customer ? `${customer.name} ${customer.lastName}`.trim() : '—';
}

function printReceipt(): void {
  window.print();
}

/* --------------------- 3b. Anular / corregir placa ---------------------- */

function approvedPaidOf(orderId: string): number {
  return dataset.value.payments
    .filter((p) => p.orderId === orderId && p.status === 'APPROVED')
    .reduce((sum, p) => sum + (p.amount - p.refundedAmount), 0);
}

function tierOfOrder(orderId: string) {
  const order = dataset.value.orders.find((o) => o.id === orderId);
  return revertTier({
    orderStatus: (order?.status ?? 'PENDING') as OrderStatus,
    parkingStatus: dataset.value.parkingOperations.find((p) => p.orderId === orderId)?.status ?? null,
    approvedPaid: approvedPaidOf(orderId),
  });
}

function canAnnullOrder(orderId: string): boolean {
  return canRevert(auth.role, tierOfOrder(orderId));
}

/* --------------------- 3c. Detalle del vehículo ------------------------- */

/**
 * Detalle de un vehículo recibido: se abre al tocar su placa en la lista.
 * Reúne en un solo lugar los datos que antes pedían dos botones en la tarjeta
 * (corregir placa y anular); aquí solo se conserva la anulación, que ahora vive
 * en el pie de la hoja para no saturar la tarjeta.
 */
const detailsTarget = ref<string | null>(null);
const detailsOpen = computed({
  get: () => detailsTarget.value !== null,
  set: (v: boolean) => {
    if (!v) detailsTarget.value = null;
  },
});
const detailsOrder = computed(() =>
  detailsTarget.value ? orderOfId(detailsTarget.value) ?? null : null,
);

/** Evidencia (fotos y videos) de la orden, cargada solo al abrir el detalle. */
const detailMedia = ref<OrderMediaItem[]>([]);
const detailMediaLoading = ref(false);
const detailMediaError = ref('');

async function loadDetailMedia(orderId: string): Promise<void> {
  detailMedia.value = [];
  detailMediaError.value = '';
  if (!store.live) return;
  detailMediaLoading.value = true;
  try {
    detailMedia.value = await listOrderMedia(orderId);
  } catch (e) {
    detailMediaError.value = e instanceof Error ? e.message : 'No se pudo cargar la evidencia.';
  } finally {
    detailMediaLoading.value = false;
  }
}

const detailVehicleMedia = computed(() =>
  detailMedia.value.filter((m) => m.kind === 'VEHICLE' || m.kind === 'DAMAGE'),
);
const detailValuableMedia = computed(() =>
  detailMedia.value.filter((m) => m.kind === 'VALUABLE'),
);
const detailSignatureMedia = computed(() =>
  detailMedia.value.filter((m) => m.kind === 'SIGNATURE'),
);
const detailMediaCount = computed(
  () =>
    detailVehicleMedia.value.length +
    detailValuableMedia.value.length +
    detailSignatureMedia.value.length,
);

function openDetails(orderId: string): void {
  detailsTarget.value = orderId;
  void loadDetailMedia(orderId);
}

function openRevertFromDetails(orderId: string): void {
  detailsTarget.value = null;
  openRevert(orderId);
}

/** Teléfono del cliente de la orden (para contactarlo desde el detalle). */
function customerPhone(orderId: string): string {
  return customerOf(orderId)?.phone ?? '';
}

/** Servicios contratados, p. ej. "Parqueadero día ×2". */
function serviceSummary(orderId: string): string {
  const order = orderOfId(orderId);
  if (!order) return '—';
  const names = order.items
    .filter((i) => i.status !== 'CANCELLED')
    .map((i) => {
      const name = dataset.value.services.find((s) => s.id === i.serviceId)?.name ?? 'Servicio';
      return i.quantity > 1 ? `${name} ×${i.quantity}` : name;
    });
  return names.length ? names.join(', ') : '—';
}

/** Daños y observaciones de la inspección de entrada. */
function inspectionNote(orderId: string): string {
  const inspection = dataset.value.inspections.find((i) => i.orderId === orderId);
  if (!inspection) return 'Sin inspección registrada';
  const parts = [inspection.hasDamage ? 'Con daños reportados' : 'Sin daños'];
  if (inspection.observations) parts.push(inspection.observations);
  return parts.join(' · ');
}

const revertTarget = ref<string | null>(null);
const revertReason = ref('');
const revertOpen = computed({
  get: () => revertTarget.value !== null,
  set: (v: boolean) => {
    if (!v) revertTarget.value = null;
  },
});
const REVERT_REASONS = [
  'Registro equivocado',
  'El cliente desistió',
  'Vehículo no se presentó',
  'Error de digitación',
];

function openRevert(orderId: string): void {
  revertReason.value = '';
  revertTarget.value = orderId;
}

async function confirmRevert(): Promise<void> {
  const id = revertTarget.value;
  const reason = revertReason.value.trim();
  if (!id) return;
  if (!reason) {
    reject('Escribe el motivo de la anulación.');
    return;
  }
  revertTarget.value = null;
  await run(() => revertOrder(id, reason), 'Operación anulada', {
    action: 'order.revert',
    module: 'orders',
    entityType: 'order',
    entityId: id,
    detail: { reason },
    kind: 'user_action',
    status: 'success',
  });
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
  plate: string;
  orderNumber: string;
  since: string | null;
  /** Ya se aviso al patio: el boton queda desactivado y se marca "solicitado". */
  requested: boolean;
  requestedAt: string | null;
}

function toExitRow(op: {
  id: string;
  orderId: string;
  vehicleId: string;
  parkedAt: string | null;
  status: ParkingOperationStatus;
  exitRequestedAt?: string | null;
}): ExitRow {
  return {
    opId: op.id,
    orderId: op.orderId,
    vehicleId: op.vehicleId,
    plate: vehiclePlateOf(op.vehicleId),
    orderNumber: orderOfId(op.orderId)?.orderNumber ?? '—',
    since: op.parkedAt,
    requested: op.status === 'EXIT_REQUESTED',
    requestedAt: op.exitRequestedAt ?? null,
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

/** Los retiros ya solicitados tambien se listan, con el boton apagado. */
const requestedRows = computed<ExitRow[]>(() =>
  waitingExit.value
    .map(toExitRow)
    .sort((a, b) => a.orderNumber.localeCompare(b.orderNumber)),
);

/**
 * Solicitudes en curso: el vehiculo ya salio de "Recibidos" y espera que el
 * patio lo traiga. Filtrado por el buscador.
 */
const retiroRows = computed<ExitRow[]>(() =>
  requestedRows.value.filter((row) => matchesSearch(row.orderId, row.plate)),
);

/** Retiros en camino: la fase mas densa, de 5 en 5. */
const {
  page: retirosPage,
  pageCount: retirosPageCount,
  paged: retirosRows,
  next: retirosNext,
  prev: retirosPrev,
} = usePager(retiroRows, 5);

/**
 * Reglas del destino al solicitar el retiro. Solo se exige si la sede tiene de
 * donde escoger: sin restaurantes ni sectores cargados no habria nada que
 * preguntar.
 */
function validRetiro(): boolean {
  const isOther = retiro.destinationStationId === 'OTHER';
  return validate([
    ...(restaurants.value.length > 0
      ? [required('retiroRestaurant', 'Destino', retiro.destinationStationId)]
      : []),
    ...(isOther ? [required('retiroLocation', 'Lugar de entrega', retiro.deliveryLocation)] : []),
    ...(sectors.value.length > 0
      ? [required('retiroSector', 'Sector', retiro.sectorId)]
      : []),
  ]);
}

async function requestExit(row: ExitRow): Promise<boolean> {
  // El destino (restaurante/sector/lugar) se pide aqui, cuando el cliente
  // solicita su carro, no al recibirlo. El valet que lo trae de vuelta se
  // asigna en el KEY.
  if (!validRetiro()) return false;

  const isOther = retiro.destinationStationId === 'OTHER';
  const ok = await run(async () => {
    if (restaurants.value.length > 0 || sectors.value.length > 0 || isOther) {
      await setOrderDestination(
        row.orderId,
        retiro.destinationStationId && !isOther ? retiro.destinationStationId : null,
        retiro.sectorId || null,
      );
    }
    await setOrderDeliveryLocation(
      row.orderId,
      isOther ? retiro.deliveryLocation.trim() || null : null,
    );
    await setParkingOperationStatus(row.opId, 'EXIT_REQUESTED');
    return true;
  }, `Retiro solicitado · ${row.plate}`);

  // No dejar el destino pegado al siguiente retiro.
  if (ok) {
    Object.assign(retiro, defaultRetiro());
    // El cliente pidio su carro: se le confirma por WhatsApp (best-effort);
    // el estado del envio queda visible en la tarjeta por si hay que reenviar.
    void sendRetiroWhatsApp(row);
  }

  return ok === true;
}

/**
 * Retiro en curso: se abre una hoja para elegir el destino (restaurante, sector
 * o un lugar libre con "Otro") y solo al confirmar se avisa al patio.
 */
const requesting = ref<ExitRow | null>(null);

function openRequestExit(row: ExitRow): void {
  clear();
  Object.assign(retiro, defaultRetiro());
  requesting.value = row;
}

async function confirmRequestExit(): Promise<void> {
  const row = requesting.value;
  if (!row) return;
  const ok = await requestExit(row);
  if (ok) requesting.value = null;
}

/**
 * Deshacer una solicitud de retiro pedida por equivocacion. Pide confirmacion
 * (un toque accidental no debe mover el vehiculo) y devuelve el auto a
 * "Recibidos" sin tocar la orden.
 */
const cancelTarget = ref<ExitRow | null>(null);
const cancelOpen = computed({
  get: () => cancelTarget.value !== null,
  set: (v: boolean) => {
    if (!v) cancelTarget.value = null;
  },
});

function openCancelRequest(row: ExitRow): void {
  clear();
  cancelTarget.value = row;
}

async function confirmCancelRequest(): Promise<void> {
  const row = cancelTarget.value;
  if (!row) return;
  const ok = await run(async () => {
    await cancelParkingExitRequest(row.opId);
    return true;
  }, `Solicitud cancelada · ${row.plate}`);
  if (ok) cancelTarget.value = null;
}

/** Se puede pedir el retiro solo cuando el valet ya dejo el auto parqueado. */
function canRequestRetiro(orderId: string): boolean {
  return opOf(orderId)?.status === 'PARKED';
}

/** Abre la hoja de retiro desde la lista de "Recibidos". */
function openRequestExitForOrder(orderId: string): void {
  const op = opOf(orderId);
  if (!op || op.status !== 'PARKED') return;
  openRequestExit(toExitRow(op));
}

/** Nota cuando el vehiculo aun no puede pedir retiro (sin parquear). */
function patioNote(orderId: string): string {
  const op = opOf(orderId);
  if (!op) return 'Aún en recepción: el patio lo registra al estacionarlo.';
  if (op.status === 'RECEIVED') return 'El valet lo lleva al parqueadero.';
  return '';
}

/** Tiempo transcurrido desde que se pidio el retiro, en formato corto. */
function waitedLabel(iso: string | null): string {
  if (!iso) return '—';
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (mins < 1) return 'menos de 1 min';
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** Telefono del cliente dueno de la orden (para el enlace de WhatsApp). */
function customerPhoneOf(orderId: string): string | null {
  const order = orderOfId(orderId);
  const customer = dataset.value.customers.find((c) => c.id === order?.userId);
  return customer?.phone ?? null;
}

function waMessage(row: ExitRow): string {
  return `Estamos trayendo tu vehículo ${row.plate} a la recepción (orden ${row.orderNumber}).`;
}

/* ------------------------------- WhatsApp --------------------------------- */

/**
 * Bitacora de WhatsApp de la sede: sirve para mostrar el estado del ultimo
 * aviso al cliente, permitir reenviarlo (o a otro numero) y detectar si el
 * retiro entro por WhatsApp.
 */
const waMessages = ref<WhatsappMessage[]>([]);

interface WaSendState {
  state: 'sending' | 'ok' | 'error';
  at: string;
  error?: string;
}

/** Estado del ultimo envio hecho en esta sesion (por orden). */
const waSendState = reactive<Record<string, WaSendState>>({});

const waPhoneFor = ref<string | null>(null);
const waPhone = ref('');

async function loadWaMessages(): Promise<void> {
  try {
    waMessages.value = await listWhatsappMessages(branchId.value);
  } catch {
    // La bitacora es informativa: si falla no rompe la operacion.
  }
}

/** Ultimo mensaje saliente de la orden (para mostrar el estado persistido). */
function waOutOf(orderId: string): WhatsappMessage | undefined {
  return waMessages.value.find((m) => m.orderId === orderId && m.direction === 'OUT');
}

/** El cliente pidio el retiro por WhatsApp (mensaje entrante de la orden). */
function waRequestedByClient(orderId: string): boolean {
  return waMessages.value.some((m) => m.orderId === orderId && m.direction === 'IN');
}

/** Estado combinado (sesion > bitacora) del aviso al cliente. */
function waStateOf(row: ExitRow): WaSendState | null {
  const local = waSendState[row.orderId];
  if (local) return local;
  const last = waOutOf(row.orderId);
  if (!last) return null;
  return {
    state: last.status === 'failed' ? 'error' : 'ok',
    at: last.createdAt,
    error: last.error ?? undefined,
  };
}

function waLabel(row: ExitRow): string {
  const s = waStateOf(row);
  if (!s) return '';
  if (s.state === 'sending') return 'Enviando…';
  const when = s.at ? dateTime(s.at) : '';
  return s.state === 'ok' ? `Aviso enviado · ${when}` : `No se pudo enviar · ${when}`;
}

function toggleWaPhone(row: ExitRow): void {
  if (waPhoneFor.value === row.opId) {
    waPhoneFor.value = null;
    return;
  }
  waPhoneFor.value = row.opId;
  waPhone.value = customerPhoneOf(row.orderId) ?? '';
}

/** Envia (o reenvia) el aviso de retiro al cliente; `to` permite otro numero. */
async function sendRetiroWhatsApp(row: ExitRow, to?: string): Promise<void> {
  const order = orderOfId(row.orderId);
  const custom = (to ?? '').trim();
  waSendState[row.orderId] = { state: 'sending', at: new Date().toISOString() };
  try {
    await sendWhatsAppMessage({
      to: custom || undefined,
      customerId: custom ? undefined : order?.userId,
      orderId: row.orderId,
      branchId: order?.branchId,
      text: waMessage(row),
    });
    waSendState[row.orderId] = { state: 'ok', at: new Date().toISOString() };
    waPhoneFor.value = null;
    waPhone.value = '';
  } catch (cause) {
    waSendState[row.orderId] = {
      state: 'error',
      at: new Date().toISOString(),
      error: cause instanceof Error ? cause.message : String(cause),
    };
  }
  void loadWaMessages();
}

const { delivering, valetOptions, openDelivery, confirmDelivery, buildTarget, paidFor } =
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
  return rows
    .filter((row) => matchesSearch(row.orderId, row.plate))
    .sort((a, b) => a.orderNumber.localeCompare(b.orderNumber));
});

/** Entregas pendientes, de 3 en 3. */
const {
  page: entregasPage,
  pageCount: entregasPageCount,
  paged: entregasRows,
  next: entregasNext,
  prev: entregasPrev,
} = usePager(deliverable, 3);

/* ------------------------------- 5. Historial ------------------------------ */

function isFinished(order: { id: string; status: OrderStatus }): boolean {
  if (order.status === 'COMPLETED') return true;
  const status = opStatusOf(order.id);
  return status === 'DELIVERED' || status === 'COMPLETED';
}

interface HistoryRow {
  orderId: string;
  orderNumber: string;
  plate: string;
  client: string;
  finishedAt: string | null;
  opStatus: ParkingOperationStatus | null;
  orderStatus: OrderStatus;
}

/** Vehiculos ya entregados o completados de la sede, del mas reciente al mas viejo. */
const historyAll = computed<HistoryRow[]>(() =>
  dataset.value.orders
    .filter((o) => inScope(o) && isFinished(o))
    .sort((a, b) => (b.completedAt ?? b.createdAt).localeCompare(a.completedAt ?? a.createdAt))
    .map((o) => ({
      orderId: o.id,
      orderNumber: o.orderNumber,
      plate: plateOf(o.id),
      client: clientOf(o.id),
      finishedAt: o.completedAt ?? opOf(o.id)?.exitAt ?? o.createdAt,
      opStatus: opStatusOf(o.id),
      orderStatus: o.status,
    })),
);

/** Historial filtrado por el buscador (placa, cliente u orden). */
const historyList = computed<HistoryRow[]>(() =>
  historyAll.value.filter((row) => matchesSearch(row.orderId, row.plate)),
);

/** Historial, de 3 en 3. */
const {
  page: historialPage,
  pageCount: historialPageCount,
  paged: historialRows,
  next: historialNext,
  prev: historialPrev,
} = usePager(historyList, 3);

/** Al cambiar el buscador, cada lista vuelve a la primera pagina. */
watch(search, () => {
  recibidosPage.value = 1;
  retirosPage.value = 1;
  entregasPage.value = 1;
  historialPage.value = 1;
});

/**
 * Saldo por cobrar de todas las ordenes en curso de la estacion/sede, no solo
 * las listas para entregar: un vehiculo parqueado o con retiro solicitado ya
 * debe su tarifa, asi que el contador lo refleja antes de que pida el carro.
 */
const outstanding = computed(() =>
  dataset.value.orders
    .filter((o) => o.status !== 'CANCELLED' && inScope(o))
    .reduce((sum, o) => sum + Math.max(0, o.total - paidFor(o.id)), 0),
);

/** Turno en curso segun los horarios configurados (null en los huecos). */
const currentShift = computed(() => activeShift(dataset.value.shifts));

/**
 * Cobrado del turno en curso: los pagos aprobados (menos reembolsos) cuya hora
 * de pago cae dentro de la ventana del turno y pertenecen a ordenes de esta
 * estacion/sede. Asi el total persiste aunque la orden ya se haya entregado y
 * se reinicia solo al empezar el siguiente turno.
 */
const collected = computed(() => {
  const shift = currentShift.value;
  if (!shift) return 0;
  const { from, to } = shiftWindow(shift);
  return dataset.value.payments
    .filter((p) => {
      if (p.status !== 'APPROVED' && p.status !== 'REFUNDED') return false;
      if (!p.paidAt) return false;
      const paidAt = new Date(p.paidAt);
      if (paidAt < from || paidAt >= to) return false;
      const order = orderOfId(p.orderId);
      return order ? inScope(order) : false;
    })
    .reduce((sum, p) => sum + p.amount - p.refundedAmount, 0);
});

/** Texto de apoyo del turno (o el hueco entre turnos). */
const shiftHint = computed(() => {
  const shift = currentShift.value;
  return shift ? `${shift.code} · ${shift.startTime}–${shift.endTime}` : 'Sin turno en curso';
});

/* ------------------------------- Bitácora ---------------------------------- */

interface TimelineStep {
  key: string;
  label: string;
  hint: string;
  at: string | null;
  done: boolean;
  now: boolean;
}

interface TimelineItem {
  orderId: string;
  orderNumber: string;
  plate: string;
  client: string;
  currentLabel: string;
  steps: TimelineStep[];
}

/** Cuando el valet tomó el vehículo (su primera asignación de la orden). */
function pickupAt(orderId: string): string | null {
  const assignment = dataset.value.assignments
    .filter((a) => a.orderId === orderId)
    .sort((a, b) => (a.assignedAt ?? '').localeCompare(b.assignedAt ?? ''))[0];
  return assignment?.acceptedAt ?? assignment?.startedAt ?? assignment?.assignedAt ?? null;
}

/** Descripcion del espacio (punto B) cuando el vehiculo ya esta parqueado. */
function spaceLabel(spaceId: string | null): string {
  if (!spaceId) return 'En el parqueadero';
  const space = dataset.value.spaces.find((s) => s.id === spaceId);
  return space ? `Espacio ${space.code} · ${space.zone}` : 'En el parqueadero';
}

/** Nombre del punto de referencia (estacion) al que corresponde un evento GPS. */
function stationNameOf(stationId: string | null): string {
  if (!stationId) return 'Punto de referencia';
  return stations.value.find((s) => s.id === stationId)?.name ?? 'Punto de referencia';
}

type TimelinePhase = 'ingreso' | 'retiro';

/**
 * Fase de seguimiento activa de una orden (o `null` si no debe listarse). Solo
 * hay dos casos en los que el vehiculo aparece en la bitacora:
 *   `ingreso`: se recibio en el banco y va hacia el parqueadero (sin llaves o
 *              en camino, hasta que queda parqueado);
 *   `retiro`:  el banco lo pidio y va hacia el destino (alistando / en camino).
 * Ya parqueado (esperando) o ya entregado/cerrado, sale de la bitacora.
 */
function timelinePhase(orderId: string): TimelinePhase | null {
  const status = dataset.value.parkingOperations.find((p) => p.orderId === orderId)?.status;
  if (status === undefined || status === 'RECEIVED') return 'ingreso';
  if (status === 'EXIT_REQUESTED' || status === 'READY_FOR_DELIVERY') return 'retiro';
  return null; // PARKED (en espera), DELIVERED/COMPLETED/CANCELLED (cerrado)
}

/**
 * Paso a paso de cada vehiculo en seguimiento. Al ingresar se ve la llegada y
 * el parqueo; una vez confirmado el parqueo desaparece y solo vuelve cuando el
 * cliente pide el carro, mostrando la salida del parqueadero y la entrega.
 */
const timeline = computed<TimelineItem[]>(() =>
  dataset.value.orders
    .filter((o) => o.status !== 'CANCELLED' && inScope(o) && timelinePhase(o.id) !== null)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 30)
    .map((order) => {
      const op = dataset.value.parkingOperations.find((p) => p.orderId === order.id);
      const station = stations.value.find((s) => s.id === order.stationId);

      // La ruta se arma sola con los eventos GPS de la orden: cuando el valet
      // sale del parqueadero (inicio de ruta) y cada vez que cruza un punto de
      // referencia, sin que tenga que marcar nada a mano. Si el retiro ya se
      // pidio, se ignoran los eventos del ingreso (recien recibido el carro).
      const after = op?.exitRequestedAt ?? null;
      const events = (dataset.value.tracking ?? [])
        .filter((e) => e.orderId === order.id)
        .filter((e) => after == null || e.occurredAt >= after);
      const gpsExitAt =
        events
          .filter((e) => e.eventType === 'EXIT' && e.parkingLotId != null)
          .map((e) => e.occurredAt)
          .sort()[0] ?? null;
      const seenStations = new Set<string>();
      const pointSteps: Omit<TimelineStep, 'done' | 'now'>[] = [];
      for (const e of events
        .filter((e) => e.eventType === 'ENTER' && e.stationId != null)
        .sort((a, b) => a.occurredAt.localeCompare(b.occurredAt))) {
        const sid = e.stationId as string;
        if (seenStations.has(sid)) continue;
        seenStations.add(sid);
        pointSteps.push({
          key: `punto-${sid}`,
          label: `Paso por ${stationNameOf(sid)}`,
          hint: 'Detectado por ubicación',
          at: e.occurredAt,
        });
      }

      const raw: Omit<TimelineStep, 'done' | 'now'>[] =
        timelinePhase(order.id) === 'retiro'
          ? [
              {
                key: 'retiro',
                label: 'Retiro solicitado',
                hint: 'El cliente pidió su vehículo',
                at: op?.exitRequestedAt ?? null,
              },
              {
                key: 'ruta',
                label: 'En ruta al destino',
                hint: gpsExitAt
                  ? 'Salida del parqueadero detectada por ubicación'
                  : spaceLabel(op?.parkingSpaceId ?? null),
                at: gpsExitAt ?? op?.readyAt ?? op?.exitAt ?? null,
              },
              ...pointSteps,
              {
                key: 'entrega',
                label: 'Entregado',
                hint: order.deliveryLocation
                  ? `Punto: ${order.deliveryLocation}`
                  : 'Llegó al punto de entrega',
                at: op?.exitAt ?? null,
              },
            ]
          : [
              {
                key: 'recibido',
                label: 'Recibido · punto A',
                hint: `${station?.name ?? 'Recepción'} · ${receiverName(order.receivedBy ?? null)}`,
                at: order.createdAt,
              },
              {
                key: 'llaves',
                label: 'Llaves tomadas',
                hint: 'El valet se lleva el vehículo',
                at: op?.entryAt ?? pickupAt(order.id),
              },
              {
                key: 'parqueado',
                label: 'Parqueado · punto B',
                hint: spaceLabel(op?.parkingSpaceId ?? null),
                at: op?.parkedAt ?? null,
              },
            ];
      const firstPending = raw.findIndex((step) => !step.at);
      const steps: TimelineStep[] = raw.map((step, index) => ({
        ...step,
        done: step.at !== null,
        now: index === firstPending,
      }));
      const lastDone = [...steps].reverse().find((step) => step.done);
      return {
        orderId: order.id,
        orderNumber: order.orderNumber,
        plate: plateOf(order.id),
        client: clientOf(order.id),
        currentLabel: lastDone?.label ?? 'Reportado',
        steps,
      };
    }),
);

const trackOpen = ref<string | null>(null);
watchEffect(() => {
  sectionCounts.recibir = receivedList.value.length;
  sectionCounts.retiros = waitingExit.value.length;
  sectionCounts.entregas = deliverable.value.length;
});
onBeforeUnmount(() => {
  for (const k of ['recibir', 'retiros', 'entregas']) delete sectionCounts[k];
});
const trackItem = computed(() => timeline.value.find((t) => t.orderId === trackOpen.value) ?? null);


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
    <header class="hero">
      <div class="hero__top">
        <span class="hero__eyebrow">Banco · {{ assignedStation?.name ?? branchName }}</span>
      </div>
      <h1 class="hero__title">
        <span class="hero__count">{{ receivedList.length }}</span>
        {{ receivedList.length === 1 ? 'vehículo en operación' : 'vehículos en operación' }}
      </h1>
      <p class="hero__line">
        {{ assignedStation ? 'Tu estación asignada' : 'Sin estación asignada' }} · se recibe, se entrega y se cobra aquí
      </p>
      <StatRail>
        <StatTile
          label="Estacionados"
          :value="parkedOps.length"
          icon="parking"
          :tone="parkedOps.length ? 'warn' : 'neutral'"
        />
        <StatTile
          label="Retiros avisados"
          :value="waitingExit.length"
          icon="send"
          :tone="waitingExit.length ? 'warn' : 'neutral'"
        />
        <StatTile
          label="Listos para entregar"
          :value="deliverable.length"
          icon="circle-check"
          :tone="deliverable.length ? 'good' : 'neutral'"
        />
        <StatTile
          label="Cobrado"
          :value="money(collected)"
          icon="banknote"
          tone="good"
          :hint="shiftHint"
        />
        <StatTile
          label="Por cobrar"
          :value="money(outstanding)"
          icon="circle-dollar"
          hint="Órdenes en curso"
          :tone="outstanding > 0 ? 'bad' : 'neutral'"
        />
      </StatRail>
    </header>

    <p v-if="!store.live" class="banner banner--info">
      Las acciones operativas requieren el modo live (Supabase configurado).
    </p>
    <p v-if="error" class="banner banner--error">{{ error }}</p>
    <p v-else-if="notice" class="banner banner--ok">{{ notice }}</p>

    <div v-if="timeline.length" class="stack">
    <header class="seg__head">
      <h2 class="seg__title">Seguimiento</h2>
      <p class="seg__sub">Por dónde va cada vehículo, del punto A hasta la entrega.</p>
    </header>

    <ul class="seg">
      <li v-for="item in timeline" :key="item.orderId" class="seg__card">
        <button type="button" class="seg__tap" @click="trackOpen = item.orderId">
          <div class="seg__top">
            <PlateTag :plate="item.plate" size="md" />
            <span class="seg__meta">
              <strong>{{ item.client }}</strong>
              <small>{{ item.orderNumber }}</small>
            </span>
            <Icon name="chevron-right" :size="18" />
          </div>
          <TrackingProgress :steps="item.steps" />
        </button>
      </li>
    </ul>
    </div>

    <BottomSheet
      :model-value="trackOpen !== null"
      :title="trackItem ? trackItem.plate : 'Seguimiento'"
      @update:model-value="(v: boolean) => { if (!v) trackOpen = null; }"
    >
      <template v-if="trackItem">
        <div class="seg__sheethead">
          <PlateTag :plate="trackItem.plate" size="lg" />
          <p>{{ trackItem.client }} · {{ trackItem.orderNumber }}</p>
          <p class="seg__now">{{ trackItem.currentLabel }}</p>
        </div>
        <TrackingStepper :steps="trackItem.steps" />
      </template>
    </BottomSheet>

    <nav class="tabs" role="tablist" aria-label="Fases del turno del banco">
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
        <span v-if="waitingExit.length" class="tabs__count">{{ waitingExit.length }}</span>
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
        :class="{ 'tabs__btn--on': tab === 'historial' }"
        :aria-selected="tab === 'historial'"
        @click="tab = 'historial'"
      >
        <Icon name="clock" :size="14" />
        Historial
      </button>
    </nav>

    <div v-show="tab === 'recibir'" class="stack receipt-scope">
    <Card v-if="receipt" class="receipt" icon="receipt" title="Recibo de entrega" :hint="receipt.orderNumber">
      <dl class="receipt__grid">
        <div><dt>Cliente</dt><dd>{{ receipt.client }}</dd></div>
        <div><dt>Celular</dt><dd class="mono">{{ receipt.phone }}</dd></div>
        <div><dt>Placa</dt><dd><PlateTag :plate="receipt.plate" size="md" /></dd></div>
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
        <div v-if="receipt.wa">
          <dt>Aviso WhatsApp</dt>
          <dd :class="`receipt__wa receipt__wa--${receipt.wa.state}`">
            {{
              receipt.wa.state === 'sending'
                ? 'Enviando…'
                : receipt.wa.state === 'ok'
                  ? 'Enviado'
                  : `No se pudo enviar`
            }}
          </dd>
        </div>
      </dl>
      <p class="receipt__note">
        Conserve este recibo. El vehículo sera trasladado al parqueadero y entregado contra
        presentacion del mismo.
      </p>
      <p class="receipt__auto">Se cerrará solo en unos segundos para el siguiente registro.</p>
      <template #footer>
        <div class="receipt__actions">
          <UiButton variant="primary" size="lg" icon="file" @click="printReceipt">Imprimir</UiButton>
          <UiButton
            v-if="receipt.wa?.state === 'error'"
            variant="secondary"
            size="lg"
            icon="send"
            @click="sendReceptionWhatsApp(receipt)"
          >
            Reintentar aviso
          </UiButton>
          <UiButton variant="secondary" size="lg" icon="x" @click="closeReceipt">Cerrar</UiButton>
        </div>
      </template>
    </Card>

    <section v-else class="wizard" aria-label="Recibir vehículo">
      <div v-if="isSteps" class="wizard__head">
        <ol class="progress" aria-label="Progreso de la recepción">
          <li
            v-for="st in STEPS"
            :key="st.n"
            class="progress__step"
            :class="{ 'progress__step--on': step === st.n, 'progress__step--done': step > st.n }"
            :aria-current="step === st.n ? 'step' : undefined"
          >
            <button
              type="button"
              class="progress__dot"
              :disabled="st.n > step"
              :aria-label="`Paso ${st.n}: ${st.title}`"
              @click="goStep(st.n)"
            >
              <Icon v-if="step > st.n" name="check" :size="14" />
              <template v-else>{{ st.n }}</template>
            </button>
            <span class="progress__label">{{ st.title }}</span>
          </li>
        </ol>
        <p class="wizard__count">Paso {{ step }} de {{ lastStep }}</p>
        <div class="wizard__intro">
          <h2 class="wizard__title">{{ currentStep.title }}</h2>
          <p class="wizard__hint">{{ currentStep.hint }}</p>
        </div>
      </div>

      <button
        v-else
        type="button"
        class="wizard__head wizard__head--toggle"
        :aria-expanded="formOpen"
        aria-controls="recibir-form"
        @click="formOpen = !formOpen"
      >
        <span class="wizard__headtext">
          <span class="wizard__title">Recibir vehículo</span>
          <span class="wizard__hint">{{ isAccordion ? 'Secciones plegables que avanzan al completarse.' : 'Datos del cliente, vehículo, evidencia y firma en una sola pantalla.' }}</span>
        </span>
        <Icon :name="formOpen ? 'chevron-up' : 'chevron-down'" :size="20" />
      </button>

      <div
        v-if="bodyVisible"
        id="recibir-form"
        class="wizard__body"
        :class="{ 'wizard__body--steps': isSteps }"
      >

      <div v-if="sectionVisible('cliente')" class="block acc">
        <button
          v-if="showSubhead('cliente')"
          type="button"
          class="subhead subhead--btn"
          :class="{ 'subhead--static': !isAccordion }"
          :disabled="!isAccordion"
          :aria-expanded="isAccordion ? openSections.cliente : undefined"
          @click="toggleSection('cliente')"
        >
          <Icon name="user" :size="14" /> Cliente
          <span class="acc__state">
            <Icon v-if="clienteDone" name="check" :size="16" class="acc__check" />
            <Icon v-if="isAccordion" :name="openSections.cliente ? 'chevron-up' : 'chevron-down'" :size="16" />
          </span>
        </button>
        <div v-if="sectionOpen('cliente')" class="acc__body">
        <div class="form-grid">
          <label class="field" :class="{ 'field--invalid': invalidKeys.includes('name') }">
            <span class="field__label">Nombre *</span>
            <input
              ref="nameInput"
              v-model="form.name"
              class="input"
              type="text"
              placeholder="Nombre"
              @input="onCustomerTyped"
              @blur="blurCliente"
            />
          </label>
          <label class="field">
            <span class="field__label">Apellido</span>
            <input
              v-model="form.lastName"
              class="input"
              type="text"
              placeholder="Apellido"
              @input="onCustomerTyped"
              @blur="blurCliente"
            />
          </label>
          <label class="field" :class="{ 'field--invalid': invalidKeys.includes('phone') }">
            <span class="field__label">Celular *</span>
            <div class="field__row">
              <select
                v-model="form.countryCode"
                class="input input--code"
                aria-label="Indicativo de país"
                @blur="blurCliente"
              >
                <option value="+57">+57 CO</option>
                <option value="+54">+54 AR</option>
                <option value="+51">+51 PE</option>
                <option value="+593">+593 EC</option>
                <option value="+52">+52 MX</option>
                <option value="+58">+58 VE</option>
                <option value="+55">+55 BR</option>
                <option value="+56">+56 CL</option>
                <option value="+507">+507 PA</option>
                <option value="+1">+1 US/CA</option>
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
              <input
                v-model="form.phone"
                class="input input--phone"
                type="tel"
                placeholder="3001234567"
                @blur="blurCliente"
              />
            </div>
            <p
              v-if="lookupState === 'found'"
              class="field__lookup field__lookup--found"
              role="status"
            >
              <Icon name="check" :size="13" /> Cliente encontrado
            </p>
            <p v-else-if="lookupState === 'new'" class="field__lookup" role="status">
              Cliente nuevo: se creará al recibir
            </p>
          </label>
        </div>
        </div>
      </div>

      <div v-if="sectionVisible('vehiculo')" class="block acc">
        <button
          v-if="showSubhead('vehiculo')"
          type="button"
          class="subhead subhead--btn"
          :class="{ 'subhead--static': !isAccordion }"
          :disabled="!isAccordion"
          :aria-expanded="isAccordion ? openSections.vehiculo : undefined"
          @click="toggleSection('vehiculo')"
        >
          <Icon name="car" :size="14" /> Vehículo y servicio
          <span class="acc__state">
            <Icon v-if="vehiculoDone" name="check" :size="16" class="acc__check" />
            <Icon v-if="isAccordion" :name="openSections.vehiculo ? 'chevron-up' : 'chevron-down'" :size="16" />
          </span>
        </button>
        <div v-if="sectionOpen('vehiculo')" class="acc__body">
        <div class="form-grid">
          <div class="plate-control">
            <label class="field field--grow" :class="{ 'field--invalid': invalidKeys.includes('plate') }">
              <span class="field__label">Placa *</span>
              <input
                v-model="form.plate"
                class="input input--plate"
                type="text"
                placeholder="ABC123"
                @input="onPlateTyped"
                @blur="blurVehiculo"
              />
              <p v-if="plateAlert" class="field__lookup field__lookup--alert" role="alert">
                <Icon name="circle-alert" :size="13" /> {{ plateAlert }}
              </p>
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
          <label class="field" :class="{ 'field--invalid': invalidKeys.includes('serviceId') }">
            <span class="field__label">Servicio *</span>
            <select v-model="form.serviceId" class="input" @blur="blurVehiculo">
              <option v-for="s in services" :key="s.id" :value="s.id">
                {{ s.name }} · {{ money(s.price) }}
              </option>
            </select>
          </label>
          <label
            v-if="restaurants.length > 0"
            class="field field--span"
            :class="{ 'field--invalid': invalidKeys.includes('receivedStationId') }"
          >
            <span class="field__label">Restaurante de recogida *</span>
            <select v-model="form.receivedStationId" class="input" @blur="blurVehiculo">
              <option value="" disabled>Seleccione...</option>
              <option v-for="r in restaurants" :key="r.id" :value="r.id">{{ r.name }}</option>
            </select>
          </label>
        </div>
        </div>
      </div>

      <div v-if="sectionVisible('objetos')" class="block acc">
        <button
          v-if="showSubhead('objetos')"
          type="button"
          class="subhead subhead--btn"
          :class="{ 'subhead--static': !isAccordion }"
          :disabled="!isAccordion"
          :aria-expanded="isAccordion ? openSections.objetos : undefined"
          @click="toggleSection('objetos')"
        >
          <Icon name="package" :size="14" /> Objetos de valor
          <span class="acc__state">
            <Icon v-if="isAccordion" :name="openSections.objetos ? 'chevron-up' : 'chevron-down'" :size="16" />
          </span>
        </button>
        <div v-if="sectionOpen('objetos')" class="acc__body">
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
      </div>

      <div
        v-if="sectionVisible('evidencia')"
        class="block acc"
        :class="{ 'field--invalid': invalidKeys.includes('vehicleMedia') }"
      >
        <button
          v-if="showSubhead('evidencia')"
          type="button"
          class="subhead subhead--btn"
          :class="{ 'subhead--static': !isAccordion }"
          :disabled="!isAccordion"
          :aria-expanded="isAccordion ? openSections.evidencia : undefined"
          @click="toggleSection('evidencia')"
        >
          <Icon name="camera" :size="14" /> Evidencia visual del vehículo
          <span class="acc__state">
            <Icon v-if="evidenciaDone" name="check" :size="16" class="acc__check" />
            <Icon v-if="isAccordion" :name="openSections.evidencia ? 'chevron-up' : 'chevron-down'" :size="16" />
          </span>
        </button>
        <div v-if="sectionOpen('evidencia')" class="acc__body">
        <p class="capture-callout">
          <Icon name="camera" :size="18" />
          El video del vehículo es <strong>OBLIGATORIO</strong>. La foto es opcional.
        </p>
        <div class="capture-row capture-row--highlight">
          <label class="pick pick--primary pick--large">
            <Icon name="camera" :size="18" /> Grabar video (obligatorio)
            <input
              class="hidden-input"
              type="file"
              accept="video/*"
              capture="environment"
              @change="captureVehicleMedia($event, 'VIDEO')"
            />
          </label>
          <label class="pick">
            <Icon name="image" :size="16" /> Subir foto (opcional)
            <input
              class="hidden-input"
              type="file"
              accept="image/*"
              capture="environment"
              @change="captureVehicleMedia($event, 'PHOTO')"
            />
          </label>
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
      </div>

      <div v-if="sectionVisible('estado')" class="block acc">
        <button
          v-if="showSubhead('estado')"
          type="button"
          class="subhead subhead--btn"
          :class="{ 'subhead--static': !isAccordion }"
          :disabled="!isAccordion"
          :aria-expanded="isAccordion ? openSections.estado : undefined"
          @click="toggleSection('estado')"
        >
          <Icon name="file" :size="14" /> Estado del ingreso
          <span class="acc__state">
            <Icon v-if="isAccordion" :name="openSections.estado ? 'chevron-up' : 'chevron-down'" :size="16" />
          </span>
        </button>
        <div v-if="sectionOpen('estado')" class="acc__body">
        <div class="chips" role="group" aria-label="Daños a la vista">
          <button
            v-for="c in DAMAGE_CHIPS"
            :key="c"
            type="button"
            class="chip"
            :class="{ 'chip--on': chipsOn.includes(c) }"
            :aria-pressed="chipsOn.includes(c)"
            @click="toggleDamageChip(c)"
          >
            {{ c }}
          </button>
        </div>
        <div class="form-grid">
          <label class="field field--span">
            <span class="field__label">Comentarios / observaciones</span>
            <textarea
              v-model="form.observations"
              class="input"
              rows="3"
              placeholder="Rayón lateral, espejo, estado general..."
            ></textarea>
          </label>
        </div>
        <label class="field field--check">
          <input v-model="form.hasDamage" type="checkbox" />
          <span>Presenta daños visibles</span>
        </label>
        </div>
      </div>

      <div v-if="sectionVisible('firma')" class="block acc">
        <button
          v-if="showSubhead('firma')"
          type="button"
          class="subhead subhead--btn"
          :class="{ 'subhead--static': !isAccordion }"
          :disabled="!isAccordion"
          :aria-expanded="isAccordion ? openSections.firma : undefined"
          @click="toggleSection('firma')"
        >
          <Icon name="signature" :size="14" /> Firma del cliente
          <span class="acc__state">
            <Icon v-if="firmaDone" name="check" :size="16" class="acc__check" />
            <Icon v-if="isAccordion" :name="openSections.firma ? 'chevron-up' : 'chevron-down'" :size="16" />
          </span>
        </button>
        <div v-if="sectionOpen('firma')" class="acc__body">
        <p class="hint">
          {{ `${form.name} ${form.lastName}`.trim() || 'Cliente' }} · {{ form.plate.toUpperCase() || 'sin placa' }}
          · {{ selectedService?.name ?? 'sin servicio' }}
        </p>
        <div class="sign-card" :class="{ 'field--invalid': invalidKeys.includes('signature') }">
          <template v-if="firmaDone">
            <p class="sign-card__ok"><Icon name="check" :size="16" /> Firma registrada</p>
            <UiButton variant="outline" size="sm" icon="signature" @click="signOpen = true">
              Volver a firmar
            </UiButton>
          </template>
          <template v-else>
            <p class="sign-card__hint">Pasa el celular al cliente cuando estés listo.</p>
            <UiButton variant="primary" size="lg" icon="signature" @click="signOpen = true">
              Firmar con el cliente
            </UiButton>
          </template>
        </div>
        </div>
      </div>

      <div class="wizard__bar" :class="{ 'wizard__bar--steps': isSteps }">
        <p v-if="!store.live" class="wizard__offline" role="alert">
          <Icon name="circle-alert" :size="14" /> Sin conexión: no puedes registrar el ingreso ahora.
        </p>
        <UiButton
          v-if="isSteps && step > 1"
          class="wizard__back"
          variant="outline"
          size="lg"
          icon="chevron-left"
          :disabled="busy"
          @click="prevStep"
        >
          Atrás
        </UiButton>
        <div class="wizard__submit">
          <UiButton
            v-if="isSteps && step < lastStep"
            class="wizard__next"
            variant="primary"
            size="lg"
            icon="chevron-right"
            icon-position="right"
            @click="nextStep"
          >
            Siguiente
          </UiButton>
          <UiButton
            v-else
            class="wizard__next"
            variant="primary"
            size="lg"
            icon="check"
            :loading="busy"
            :disabled="!store.live"
            @click="receive"
          >
            Recibir vehículo
          </UiButton>
        </div>
      </div>
      </div>

      <div
        v-show="signOpen"
        class="signature-screen"
        role="dialog"
        aria-modal="true"
        aria-label="Firma del cliente"
      >
        <header class="signature-screen__head">
          <div>
            <h3>Firma del cliente</h3>
            <p>Pasa el celular al cliente para que firme.</p>
          </div>
          <button type="button" class="signature-screen__x" aria-label="Cerrar" @click="signOpen = false">
            ×
          </button>
        </header>
        <SignaturePad ref="signaturePad" @signed="firmaDone = $event" />
        <footer class="signature-screen__foot">
          <UiButton variant="primary" size="lg" icon="check" @click="signOpen = false">Listo</UiButton>
        </footer>
      </div>
    </section>

    <section class="list-section">
      <h2 class="list-title">Vehículos recibidos <span class="list-title__n">{{ receivedList.length }}</span></h2>
      <label class="field">
        <span class="field__label">Buscar</span>
        <input
          v-model="search"
          class="input"
          type="search"
          placeholder="Placa, cliente u orden"
          autocomplete="off"
        />
      </label>
      <ul v-if="receivedList.length" class="task-list">
        <li v-for="o in recibidosRows" :key="o.id" class="task">
          <div class="task__top">
            <div class="task__car"><CarTop :status="opStatusOf(o.id)" /></div>
            <div class="task__ident">
              <button
                type="button"
                class="task__plate"
                aria-label="Ver detalle del vehículo"
                @click="openDetails(o.id)"
              >
                <PlateTag :plate="plateOf(o.id)" size="lg" />
                <Icon name="chevron-right" :size="20" />
              </button>
              <p class="task__sub">Orden {{ o.orderNumber }}</p>
            </div>
            <StatusBadge
              :status="receivedStatus(o.id).status"
              :label="receivedStatus(o.id).label"
            />
          </div>
          <dl class="facts">
            <div class="facts__item">
              <dt class="facts__label">Cliente</dt>
              <dd class="facts__value">{{ clientOf(o.id) }}</dd>
            </div>
            <div class="facts__item">
              <dt class="facts__label">Recibe</dt>
              <dd class="facts__value">{{ receiverName(o.receivedBy ?? null) }}</dd>
            </div>
            <div class="facts__item">
              <dt class="facts__label">Recibida</dt>
              <dd class="facts__value">{{ dateTime(o.createdAt) }}</dd>
            </div>
          </dl>
          <UiButton
            v-if="canRequestRetiro(o.id)"
            class="task__cta"
            variant="primary"
            size="lg"
            icon="send"
            full-width
            :disabled="busy || !store.live"
            @click="openRequestExitForOrder(o.id)"
          >
            Solicitar retiro
          </UiButton>
          <p v-else class="task__note">{{ patioNote(o.id) }}</p>
        </li>
      </ul>
      <Pager
        v-if="receivedList.length"
        :page="recibidosPage"
        :page-count="recibidosPageCount"
        @prev="recibidosPrev"
        @next="recibidosNext"
      />
      <EmptyState
        v-else
        compact
        icon="inbox"
        title="Aún no hay vehículos recibidos."
        hint="Registra el vehículo arriba y aparece aquí con su placa y hora de ingreso."
      />
    </section>
    </div>

    <div v-show="tab === 'retiros'" class="stack">
    <Card
      id="fase-patio"
      class="phase phase--patio"
      icon="warehouse"
      title="Retiros en camino"
      hint="Los que ya pediste: el patio los trae a la recepción"
    >
      <label class="field">
        <span class="field__label">Buscar</span>
        <input
          v-model="search"
          class="input"
          type="search"
          placeholder="Placa, cliente u orden"
          autocomplete="off"
        />
      </label>

      <ul v-if="retiroRows.length" class="task-list">
        <li v-for="row in retirosRows" :key="row.opId" class="task task--requested">
          <div class="task__top">
            <div class="task__car"><CarTop status="EXIT_REQUESTED" /></div>
            <div class="task__ident">
              <PlateTag :plate="row.plate" size="lg" />
              <p class="task__sub">Orden {{ row.orderNumber }}</p>
            </div>
            <StatusBadge status="EXIT_REQUESTED" />
          </div>
          <dl class="facts">
            <div class="facts__item">
              <dt class="facts__label">En camino</dt>
              <dd class="facts__value">{{ waitedLabel(row.requestedAt) }}</dd>
            </div>
            <div class="facts__item">
              <dt class="facts__label">Solicitado</dt>
              <dd class="facts__value">{{ dateTime(row.requestedAt) }}</dd>
            </div>
          </dl>
          <div class="wa-block">
            <div class="wa-block__head">
              <Icon name="phone" :size="14" />
              <span class="wa-block__title">Aviso al cliente</span>
              <span v-if="waRequestedByClient(row.orderId)" class="wa-block__pill">
                Pidió por WhatsApp
              </span>
            </div>
            <p
              v-if="waLabel(row)"
              class="wa-block__state"
              :class="`wa-block__state--${waStateOf(row)?.state}`"
            >
              {{ waLabel(row) }}
            </p>
            <p v-if="waStateOf(row)?.error" class="wa-block__err">{{ waStateOf(row)?.error }}</p>
            <div class="wa-block__actions">
              <UiButton
                size="sm"
                variant="outline"
                icon="send"
                :disabled="busy || !store.live || waStateOf(row)?.state === 'sending'"
                @click="sendRetiroWhatsApp(row)"
              >
                {{ waStateOf(row) ? 'Reenviar aviso' : 'Avisar por WhatsApp' }}
              </UiButton>
              <button type="button" class="wa-block__link" @click="toggleWaPhone(row)">
                {{ waPhoneFor === row.opId ? 'Cancelar' : 'Otro número' }}
              </button>
            </div>
            <div v-if="waPhoneFor === row.opId" class="wa-block__phone">
              <input
                v-model="waPhone"
                class="input"
                type="tel"
                inputmode="tel"
                placeholder="+57 300 000 0000"
              />
              <UiButton
                size="sm"
                variant="primary"
                icon="send"
                :disabled="busy || !store.live || !waPhone.trim()"
                @click="sendRetiroWhatsApp(row, waPhone)"
              >
                Enviar
              </UiButton>
            </div>
          </div>
          <button
            type="button"
            class="task__undo"
            :disabled="busy || !store.live"
            @click="openCancelRequest(row)"
          >
            <Icon name="undo" :size="14" />
            Cancelar solicitud
          </button>
        </li>
      </ul>

      <Pager
        v-if="retiroRows.length"
        :page="retirosPage"
        :page-count="retirosPageCount"
        @prev="retirosPrev"
        @next="retirosNext"
      />

      <EmptyState
        v-if="retiroRows.length === 0"
        compact
        icon="warehouse"
        :title="search ? 'Sin resultados.' : 'No hay retiros en camino.'"
        :hint="
          search
            ? 'Prueba con otra placa, cliente u orden.'
            : 'Solicita el retiro desde Recibidos: aquí verás los que pediste y cuánto llevan.'
        "
      >
        <button v-if="!search" type="button" class="jump" @click="tab = 'recibir'">
          Ir a Recibidos
        </button>
      </EmptyState>

      <template #footer>
        <p v-if="waitingExit.length" class="foot-note">
          <Icon name="clock" :size="13" />
          {{ waitingExit.length }} retiro(s) en camino a la recepción.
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

      <label class="field">
        <span class="field__label">Buscar</span>
        <input
          v-model="search"
          class="input"
          type="search"
          placeholder="Placa, cliente u orden"
          autocomplete="off"
        />
      </label>

      <ul v-if="deliverable.length" class="job-list">
        <li v-for="row in entregasRows" :key="row.opId" class="job task">
          <div class="task__top">
            <div class="task__car"><CarTop :status="row.status" /></div>
            <div class="job__ident">
              <PlateTag :plate="row.plate" size="lg" />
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
              full-width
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

      <Pager
        v-if="deliverable.length"
        :page="entregasPage"
        :page-count="entregasPageCount"
        @prev="entregasPrev"
        @next="entregasNext"
      />

      <EmptyState
        v-if="deliverable.length === 0"
        icon="circle-check"
        tone="neutral"
        title="No hay vehículos listos para entrega."
        hint="Solicita el retiro en el paso 2: cuando el patio los marque listos vuelven a esta lista con su saldo."
      >
        <button type="button" class="jump" @click="tab = 'retiros'">Ir a solicitar retiro</button>
      </EmptyState>
    </Card>
    </div>

    <div v-show="tab === 'historial'" class="stack">
      <Card icon="clock" title="Historial" hint="Vehículos entregados y órdenes completadas">
        <label class="field">
          <span class="field__label">Buscar</span>
          <input
            v-model="search"
            class="input"
            type="search"
            placeholder="Placa, cliente u orden"
            autocomplete="off"
          />
        </label>

        <ul v-if="historyList.length" class="task-list">
          <li v-for="row in historialRows" :key="row.orderId" class="task">
            <div class="task__top">
              <div class="task__car">
                <CarTop :status="row.opStatus ?? 'DELIVERED'" />
              </div>
              <div class="task__ident">
                <button
                  type="button"
                  class="task__plate"
                  aria-label="Ver detalle del vehículo"
                  @click="openDetails(row.orderId)"
                >
                  <PlateTag :plate="row.plate" size="lg" />
                  <Icon name="chevron-right" :size="20" />
                </button>
                <p class="task__sub">Orden {{ row.orderNumber }}</p>
              </div>
              <StatusBadge
                :status="row.orderStatus === 'COMPLETED' ? 'COMPLETED' : 'DELIVERED'"
                :label="row.orderStatus === 'COMPLETED' ? 'Completado' : 'Entregado'"
              />
            </div>
            <dl class="facts">
              <div class="facts__item">
                <dt class="facts__label">Cliente</dt>
                <dd class="facts__value">{{ row.client }}</dd>
              </div>
              <div class="facts__item">
                <dt class="facts__label">Cerrado</dt>
                <dd class="facts__value">{{ dateTime(row.finishedAt) }}</dd>
              </div>
            </dl>
          </li>
        </ul>

        <Pager
          v-if="historyList.length"
          :page="historialPage"
          :page-count="historialPageCount"
          @prev="historialPrev"
          @next="historialNext"
        />

        <EmptyState
          v-if="historyList.length === 0"
          compact
          icon="clock"
          :title="search ? 'Sin resultados.' : 'Aún no hay vehículos en el historial.'"
          :hint="
            search
              ? 'Prueba con otra placa, cliente u orden.'
              : 'Aquí quedan los vehículos entregados y las órdenes completadas.'
          "
        >
          <button v-if="!search" type="button" class="jump" @click="tab = 'recibir'">
            Ir a recibir un vehículo
          </button>
        </EmptyState>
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
      :staff="valetOptions"
      delegatable
      :server-error="error"
      @confirm="confirmDelivery"
      @cancel="delivering = null"
    />

    <PlateScannerModal
      v-if="showPlateScanner"
      @detected="onPlateDetected"
      @cancel="showPlateScanner = false"
    />

    <BottomSheet
      :model-value="requesting !== null"
      title="Solicitar retiro"
      @update:model-value="(v: boolean) => { if (!v) requesting = null; }"
    >
      <p class="hint">
        {{ requesting?.plate }} · orden {{ requesting?.orderNumber }} — a dónde va el vehículo.
      </p>
      <div class="form-grid">
        <label
          class="field"
          :class="{ 'field--invalid': invalidKeys.includes('retiroRestaurant') }"
        >
          <span class="field__label">Destino{{ restaurants.length > 0 ? ' *' : '' }}</span>
          <select v-model="retiro.destinationStationId" class="input">
            <option value="">Seleccione...</option>
            <option v-for="r in restaurants" :key="r.id" :value="r.id">{{ r.name }}</option>
            <option value="OTHER">Otro (escribir el lugar)</option>
          </select>
        </label>
        <label
          v-if="retiro.destinationStationId === 'OTHER'"
          class="field field--span"
          :class="{ 'field--invalid': invalidKeys.includes('retiroLocation') }"
        >
          <span class="field__label">Lugar de entrega *</span>
          <input
            v-model="retiro.deliveryLocation"
            class="input"
            type="text"
            placeholder="Ej. entrada principal, restaurante X, parqueadero…"
          />
        </label>
        <label
          v-if="sectors.length > 0"
          class="field"
          :class="{ 'field--invalid': invalidKeys.includes('retiroSector') }"
        >
          <span class="field__label">Sector *</span>
          <select v-model="retiro.sectorId" class="input">
            <option value="" disabled>Seleccione...</option>
            <option v-for="s in sectors" :key="s.id" :value="s.id">{{ s.name }}</option>
          </select>
        </label>
      </div>
      <p class="hint">El valet que lo trae de vuelta se asigna desde el key.</p>
      <template #footer>
        <UiButton
          variant="primary"
          size="lg"
          icon="send"
          full-width
          :loading="busy"
          :disabled="!store.live"
          @click="confirmRequestExit"
        >
          Solicitar retiro
        </UiButton>
      </template>
    </BottomSheet>

    <BottomSheet v-model="cancelOpen" title="Cancelar solicitud de retiro">
      <p class="hint">
        El vehículo <strong>{{ cancelTarget?.plate }}</strong> vuelve a "Recibidos" y se borra el
        destino elegido. La orden sigue en curso: esto solo deshace la solicitud de retiro.
      </p>
      <template #footer>
        <UiButton
          variant="danger"
          size="lg"
          icon="undo"
          full-width
          :loading="busy"
          :disabled="!store.live"
          @click="confirmCancelRequest"
        >
          Sí, cancelar solicitud
        </UiButton>
        <UiButton
          variant="ghost"
          size="lg"
          full-width
          :disabled="busy"
          @click="cancelTarget = null"
        >
          Volver
        </UiButton>
      </template>
    </BottomSheet>

    <BottomSheet v-model="revertOpen" title="Anular operación">
      <p class="hint">Elige o escribe el motivo. La operación se anula pero no se borra: queda en el historial y la auditoría.</p>
      <div class="revert-chips">
        <button
          v-for="r in REVERT_REASONS"
          :key="r"
          type="button"
          class="pill"
          :class="{ 'pill--on': revertReason === r }"
          @click="revertReason = r"
        >
          {{ r }}
        </button>
      </div>
      <textarea v-model="revertReason" class="input" rows="3" placeholder="Motivo de la anulación" aria-label="Motivo de la anulación" />
      <template #footer>
        <UiButton variant="danger" size="lg" full-width icon="circle-x" :disabled="busy || !revertReason.trim()" @click="confirmRevert">
          Confirmar anulación
        </UiButton>
      </template>
    </BottomSheet>

    <BottomSheet v-model="detailsOpen" title="Detalle del vehículo">
      <div v-if="detailsOrder" class="detail">
        <div class="detail__top">
          <PlateTag :plate="plateOf(detailsOrder.id)" size="lg" />
          <StatusBadge
            :status="receivedStatus(detailsOrder.id).status"
            :label="receivedStatus(detailsOrder.id).label"
          />
        </div>
        <dl class="facts">
          <div class="facts__item">
            <dt class="facts__label">Orden</dt>
            <dd class="facts__value">{{ detailsOrder.orderNumber }}</dd>
          </div>
          <div class="facts__item">
            <dt class="facts__label">Cliente</dt>
            <dd class="facts__value">{{ clientOf(detailsOrder.id) }}</dd>
          </div>
          <div v-if="customerPhone(detailsOrder.id)" class="facts__item">
            <dt class="facts__label">Teléfono</dt>
            <dd class="facts__value">{{ customerPhone(detailsOrder.id) }}</dd>
          </div>
          <div class="facts__item">
            <dt class="facts__label">Servicio</dt>
            <dd class="facts__value">{{ serviceSummary(detailsOrder.id) }}</dd>
          </div>
          <div class="facts__item">
            <dt class="facts__label">Total</dt>
            <dd class="facts__value">{{ money(detailsOrder.total) }}</dd>
          </div>
          <div class="facts__item">
            <dt class="facts__label">Recibe</dt>
            <dd class="facts__value">{{ receiverName(detailsOrder.receivedBy ?? null) }}</dd>
          </div>
          <div class="facts__item">
            <dt class="facts__label">Recibida</dt>
            <dd class="facts__value">{{ dateTime(detailsOrder.createdAt) }}</dd>
          </div>
          <div class="facts__item">
            <dt class="facts__label">Estación</dt>
            <dd class="facts__value">
              {{ detailsOrder.stationId ? stationNameOf(detailsOrder.stationId) : '—' }}
            </dd>
          </div>
          <div class="facts__item">
            <dt class="facts__label">Novedades</dt>
            <dd class="facts__value">{{ inspectionNote(detailsOrder.id) }}</dd>
          </div>
        </dl>

        <div class="detail__media">
          <p v-if="detailMediaLoading" class="hint">Cargando evidencia…</p>
          <p v-else-if="detailMediaError" class="hint">{{ detailMediaError }}</p>
          <p v-else-if="!detailMediaCount" class="hint">Sin fotos ni videos registrados.</p>
          <template v-else>
            <section v-if="detailSignatureMedia.length" class="detail__group">
              <h4 class="detail__grouptitle">
                <Icon name="signature" :size="14" /> Firma del cliente
              </h4>
              <div class="media-grid">
                <a
                  v-for="m in detailSignatureMedia"
                  :key="m.id"
                  :href="m.url"
                  target="_blank"
                  rel="noopener"
                  class="media-cell"
                >
                  <img :src="m.url" alt="Firma del cliente" loading="lazy" />
                </a>
              </div>
            </section>
            <section v-if="detailVehicleMedia.length" class="detail__group">
              <h4 class="detail__grouptitle"><Icon name="camera" :size="14" /> Evidencia del vehículo</h4>
              <div class="media-grid">
                <template v-for="m in detailVehicleMedia" :key="m.id">
                  <video
                    v-if="m.mediaType === 'VIDEO'"
                    class="media-cell"
                    :src="m.url"
                    controls
                    preload="metadata"
                  />
                  <a v-else :href="m.url" target="_blank" rel="noopener" class="media-cell">
                    <img :src="m.url" alt="Evidencia del vehículo" loading="lazy" />
                  </a>
                </template>
              </div>
            </section>
            <section v-if="detailValuableMedia.length" class="detail__group">
              <h4 class="detail__grouptitle"><Icon name="package" :size="14" /> Objetos de valor</h4>
              <div class="media-grid">
                <template v-for="m in detailValuableMedia" :key="m.id">
                  <video
                    v-if="m.mediaType === 'VIDEO'"
                    class="media-cell"
                    :src="m.url"
                    controls
                    preload="metadata"
                  />
                  <a v-else :href="m.url" target="_blank" rel="noopener" class="media-cell">
                    <img :src="m.url" alt="Objeto de valor" loading="lazy" />
                  </a>
                </template>
              </div>
            </section>
          </template>
        </div>
      </div>
      <template #footer>
        <UiButton
          v-if="detailsOrder && canAnnullOrder(detailsOrder.id)"
          variant="danger"
          size="lg"
          full-width
          icon="circle-x"
          :disabled="busy || !store.live"
          @click="openRevertFromDetails(detailsOrder.id)"
        >
          Anular operación
        </UiButton>
      </template>
    </BottomSheet>
  </section>
</template>

<style scoped>
.stack {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

/* StatTile a dos columnas: en el telefono cabe la fila de turno sin-scroll. */
.stats {
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
}

.role-tag {
  margin-left: 0.5rem;
  padding: 0.2rem 0.65rem;
  font-size: 0.66rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.1em;
  color: var(--accent-text);
  background: var(--accent-soft);
  border-radius: var(--radius-pill);
  vertical-align: middle;
}

.foot-note {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  margin-right: auto;
  font-size: 0.75rem;
  color: var(--muted);
}

/* Las fases ya no llevan borde: el segmentado de arriba indica en que paso se esta. */
.phase {
  border-left: 0;
}

.block {
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
  padding: 1rem;
  border-radius: var(--radius-lg);
  background: var(--surface-2);
}

.subhead {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  font-size: 0.74rem;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-2);
}

/* Al plegarse, el bloque se aprieta: 6 cabeceras ocupan poco y el botón
   "Recibir" queda a la vista sin recorrer el formulario entero. */
.block.acc {
  padding: 0.5rem 1rem;
  gap: 0.6rem;
}

/* Acordeón de recepción: cabecera pulsable que pliega cada sección. */
.subhead--btn {
  width: 100%;
  min-height: var(--tap);
  padding: 0;
  border: 0;
  background: none;
  font: inherit;
  font-size: 0.74rem;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-2);
  text-align: left;
  cursor: pointer;
}

/* En modo "de corrido" o "pasos" la cabecera no pliega: es solo un título. */
.subhead--btn.subhead--static,
.subhead--btn.subhead--static:disabled {
  cursor: default;
  opacity: 1;
  color: var(--text-2);
}

.acc__state {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  margin-left: auto;
  color: var(--muted);
}

.acc__check {
  color: var(--good);
}

.acc__body {
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
}

.field--span {
  grid-column: 1 / -1;
}

.field--check {
  flex-direction: row;
  align-items: center;
  gap: 0.6rem;
  min-height: var(--tap);
}

.field--check input {
  width: 1.25rem;
  height: 1.25rem;
  flex: none;
  accent-color: var(--accent);
}

.field__row {
  display: flex;
  gap: 0.5rem;
  align-items: center;
}

.field__row > .input {
  flex: 1 1 auto;
  min-width: 0;
}

.field__row > .input--code {
  flex: 0 0 7.6rem;
}

.field__row > .input--phone {
  flex: 1 1 12rem;
  min-width: 8rem;
}

/* Resultado del autocompletado del cliente por celular. */
.field__lookup {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  margin-top: 0.4rem;
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--text-2);
}

.field__lookup--found {
  color: var(--good);
}

.field__lookup--alert {
  color: var(--bad);
}

.block .input {
  min-height: var(--tap);
  border-radius: var(--radius-pill);
  background: var(--surface);
  border-color: transparent;
}

/* La placa se teclea contra un papel: mono, grande y en mayusculas. */
.input--plate {
  font-family: var(--mono);
  font-size: 1.05rem;
  font-weight: 800;
  letter-spacing: 0.1em;
  text-transform: uppercase;
}

/* Leer placa: el input de placa crece y el boton de OCR cierra la fila. */
.plate-control {
  display: flex;
  align-items: flex-end;
  gap: 0.5rem;
}

.plate-control .field--grow {
  flex: 1 1 auto;
  min-width: 0;
}

.hint {
  font-size: 0.78rem;
  color: var(--muted);
}

/* Etiqueta que abre el selector de archivo: no puede ser un boton real. */
.pick {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  min-height: var(--tap);
  padding: 0 1.1rem;
  border-radius: var(--radius-pill);
  background: var(--surface-3);
  color: var(--text);
  font-size: 0.85rem;
  font-weight: 700;
  cursor: pointer;
}

.pick:hover {
  background: var(--border);
}

.pick--primary {
  background: var(--accent);
  color: var(--on-accent);
}

.pick--primary:hover {
  background: var(--accent);
  filter: brightness(1.08);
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
  gap: 0.6rem;
  flex-wrap: wrap;
}

.capture-row--highlight {
  background: color-mix(in srgb, var(--accent) 10%, var(--surface));
  border: 2px dashed color-mix(in srgb, var(--accent) 40%, transparent);
  border-radius: var(--radius-lg);
  padding: 0.75rem;
}

.capture-callout {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  margin: 0 0 0.5rem;
  padding: 0.4rem 0.75rem;
  border-radius: var(--radius-pill);
  background: color-mix(in srgb, var(--accent) 14%, transparent);
  color: var(--accent-text);
  font-size: 0.88rem;
  font-weight: 600;
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 30%, transparent);
}

.pick--large {
  min-height: calc(var(--tap) + 4px);
  padding: 0 1.25rem;
  font-size: 0.95rem;
}

.media-list {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}

.media-row {
  border-radius: var(--radius-md);
  padding: 0.75rem;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  background: var(--surface);
}

.media-row__head {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.media-row__index {
  font-size: 0.82rem;
  font-weight: 700;
}

.media-row__tag {
  font-size: 0.68rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--accent-text);
  background: var(--accent-soft);
  border-radius: var(--radius-pill);
  padding: 0.2rem 0.6rem;
}

/* El boton de quitar es solo icono, asi que el margen lo pone el contenedor. */
.media-row__head > :last-child {
  margin-left: auto;
  min-width: var(--tap);
  min-height: var(--tap);
}

.media-row__file {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  flex-wrap: wrap;
  font-size: 0.8rem;
}

.thumb {
  width: 56px;
  height: 56px;
  object-fit: cover;
  border-radius: var(--radius-sm);
}

.link {
  font-size: 0.82rem;
  font-weight: 700;
}

.row-actions {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
}

/* Aviso al cliente por WhatsApp: estado del envio, reenvio y otro numero. */
.wa-block {
  display: grid;
  gap: 0.5rem;
  width: 100%;
  padding: 0.7rem 0.8rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--surface-2);
}

.wa-block__head {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  font-size: 0.78rem;
  font-weight: 700;
  color: var(--text-2);
}

.wa-block__pill {
  margin-left: auto;
  padding: 0.1rem 0.5rem;
  border-radius: var(--radius-pill);
  background: var(--info-soft);
  color: var(--info);
  font-size: 0.68rem;
  font-weight: 700;
  white-space: nowrap;
}

.wa-block__state {
  margin: 0;
  font-size: 0.76rem;
  font-weight: 600;
  color: var(--text-2);
}

.wa-block__state--ok {
  color: var(--good);
}

.wa-block__state--error {
  color: var(--bad);
}

.wa-block__err {
  margin: 0;
  font-size: 0.72rem;
  color: var(--bad);
}

.wa-block__actions {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  flex-wrap: wrap;
}

.wa-block__link {
  min-height: var(--tap);
  padding: 0;
  border: 0;
  background: none;
  color: var(--text-2);
  font: inherit;
  font-size: 0.76rem;
  font-weight: 700;
  text-decoration: underline;
  cursor: pointer;
}

.wa-block__phone {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.wa-block__phone .input {
  flex: 1;
  min-width: 0;
}

/* Regla de la entrega (solo efectivo o transferencia), legible sin abrir el modal. */
.rule-note {
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
  padding: 0.8rem 1rem;
  border-radius: var(--radius-md);
  background: var(--info-soft);
  color: var(--text-2);
  font-size: 0.82rem;
}

.rule-note > :first-child {
  color: var(--info);
  margin-top: 0.1rem;
  flex: none;
}

.job-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.job {
  display: flex;
  flex-direction: column;
  gap: 0.8rem;
  padding: 1rem;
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
  margin-top: 0.5rem;
  font-family: var(--mono);
  font-size: 0.78rem;
  font-variant-numeric: tabular-nums;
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
  font-size: 1.3rem;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  color: var(--text);
}

.job__paid {
  font-family: var(--mono);
  font-size: 0.74rem;
  font-variant-numeric: tabular-nums;
  color: var(--muted);
}

.job__actions {
  display: flex;
  gap: 0.6rem;
}

/* Objetivo tactil: la accion que cobra y entrega ocupa 52px. */
.tap {
  min-height: var(--control-h);
  flex: 1 1 auto;
}

.delegate {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}

.delegate__who {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.8rem;
  color: var(--muted);
}

.delegate__controls {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.delegate__controls select {
  max-width: 12rem;
}

.facts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(110px, 1fr));
  gap: 0.6rem;
  margin: 0;
}

.facts__item {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  min-width: 0;
}

.facts__label {
  font-size: 0.68rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
}

.facts__value {
  margin: 0;
  font-family: var(--mono);
  font-size: 0.85rem;
  font-weight: 700;
  color: var(--text);
}

/* Enlace interno del estado vacio: lleva al paso que desbloquea la lista. */
.jump {
  display: inline-flex;
  align-items: center;
  min-height: var(--tap);
  padding: 0 1.1rem;
  border: 0;
  border-radius: var(--radius-pill);
  background: var(--surface-3);
  color: var(--text);
  font-family: inherit;
  font-size: 0.85rem;
  font-weight: 700;
  cursor: pointer;
  text-decoration: none;
}

.jump:hover {
  color: var(--accent-text);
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
  align-items: center;
  justify-content: space-between;
  gap: 0.6rem;
  border-bottom: 1px dashed var(--border-strong);
  padding: 0.5rem 0;
}

.receipt__grid dt {
  font-size: 0.72rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
}

.receipt__grid dd {
  margin: 0;
  font-size: 0.9rem;
  font-weight: 600;
  color: var(--text);
  text-align: right;
}

.receipt__note {
  font-size: 0.8rem;
  color: var(--muted);
}

.receipt__wa {
  font-weight: 700;
}

.receipt__wa--ok {
  color: var(--good);
}

.receipt__wa--error {
  color: var(--bad);
}

.receipt__auto {
  font-size: 0.78rem;
  font-weight: 700;
  color: var(--accent-text);
}

.receipt__actions {
  display: flex;
  gap: 0.6rem;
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

/* Tabs de fase: segmentado en pildora; los 4 botones se reparten el ancho. */
.tabs {
  display: flex;
  gap: 0.25rem;
  padding: 0.3rem;
  background: var(--surface-3);
  border-radius: var(--radius-pill);
  overflow: hidden;
}

.tabs__btn {
  flex: 1 1 0;
  min-width: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.35rem;
  min-height: var(--tap);
  padding: 0 0.5rem;
  background: transparent;
  border: 0;
  border-radius: var(--radius-pill);
  color: var(--text-2);
  font-family: inherit;
  font-size: 0.85rem;
  font-weight: 700;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color 0.15s ease,
    color 0.15s ease;
}

/* Con 4 fases el ancho se aprieta: se cae el icono y la letra para que quepan. */
@media (max-width: 30rem) {
  .tabs__btn {
    gap: 0.2rem;
    padding: 0 0.35rem;
    font-size: 0.78rem;
  }

  .tabs__btn > svg {
    display: none;
  }
}

.tabs__btn:hover {
  color: var(--text);
}

.tabs__btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.tabs__btn--on {
  background: var(--accent);
  color: var(--on-accent);
  box-shadow: var(--shadow-soft);
}

.tabs__btn--on:hover {
  color: var(--on-accent);
}

.tabs__count {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 1.35rem;
  height: 1.35rem;
  padding: 0 0.4rem;
  border-radius: var(--radius-pill);
  background: var(--surface);
  color: var(--text-2);
  font-size: 0.72rem;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
}

.tabs__btn--on .tabs__count {
  background: color-mix(in srgb, var(--on-accent) 25%, transparent);
  color: var(--on-accent);
}
/* ------------------------------ Hero oscuro ------------------------------- */
.hero {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  padding: 1.1rem 1.2rem 0.5rem;
  border-radius: var(--radius-lg);
  background: var(--ink);
  color: var(--on-ink);
  box-shadow: var(--shadow-soft);
  min-width: 0;
}

.hero__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}

.hero__eyebrow {
  font-size: 0.68rem;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: 0.1em;
  color: var(--on-ink-muted);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hero :deep(.btn-base--ghost) {
  color: var(--on-ink-muted);
}

.hero__title {
  display: flex;
  align-items: baseline;
  gap: 0.5rem;
  font-size: 1rem;
  font-weight: 700;
  color: var(--on-ink);
}

.hero__count {
  font-size: 2.6rem;
  font-weight: 800;
  line-height: 1;
  letter-spacing: -0.03em;
  font-variant-numeric: tabular-nums;
  color: var(--accent);
}

.hero__line {
  font-size: 0.78rem;
  color: var(--on-ink-muted);
  margin-bottom: 0.4rem;
}

/* ------------------------------- Asistente -------------------------------- */
.wizard {
  display: flex;
  flex-direction: column;
  gap: 0.9rem;
  min-width: 0;
}

.wizard__head {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  padding: 1rem 1.1rem;
  border: 1px solid transparent;
  border-radius: var(--radius-lg);
  background: var(--surface);
  box-shadow: var(--shadow-soft);
}

:global(:root[data-theme='dark']) .wizard__head {
  border-color: var(--border);
}

/* Cabecera plegable: al tocarla se abre/cierra el formulario de recepción. */
.wizard__head--toggle {
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  width: 100%;
  text-align: left;
  font: inherit;
  color: inherit;
  cursor: pointer;
}

.wizard__headtext {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  min-width: 0;
}

/* Modo "4 pasos": barra de progreso arriba de la cabecera. */
.progress {
  list-style: none;
  margin: 0 0 0.6rem;
  padding: 0;
  display: flex;
  align-items: flex-start;
}

.progress__step {
  position: relative;
  flex: 1 1 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.3rem;
  min-width: 0;
}

.progress__step + .progress__step::before {
  content: '';
  position: absolute;
  top: 17px;
  right: 50%;
  width: 100%;
  height: 3px;
  background: var(--surface-3);
  z-index: 0;
}

.progress__step--done + .progress__step::before,
.progress__step--on::before {
  background: var(--accent);
}

.progress__dot {
  position: relative;
  z-index: 1;
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border: 0;
  border-radius: var(--radius-pill);
  background: var(--surface-3);
  color: var(--text-2);
  font-family: inherit;
  font-size: 0.85rem;
  font-weight: 800;
  cursor: pointer;
}

.progress__dot:disabled {
  cursor: default;
}

.progress__step--on .progress__dot {
  background: var(--accent);
  color: var(--on-accent);
  box-shadow: 0 0 0 4px var(--accent-soft);
}

.progress__step--done .progress__dot {
  background: var(--accent-soft);
  color: var(--accent-text);
}

.progress__label {
  font-size: 0.68rem;
  font-weight: 700;
  color: var(--muted);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.progress__step--on .progress__label {
  color: var(--text);
}

.wizard__intro {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  margin-top: 0;
}

.wizard__count {
  font-size: 0.68rem;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--muted);
}

.wizard__body {
  display: flex;
  flex-direction: column;
  gap: 0.9rem;
  min-width: 0;
}

/* En pasos hay pocos bloques: el contenido respira como el formulario original. */
.wizard__body--steps .block.acc {
  padding: 1rem;
}

.wizard__title {
  margin: 0;
  font-size: 1.6rem;
  font-weight: 800;
  letter-spacing: -0.02em;
  line-height: 1.15;
}

.wizard__hint {
  margin: 0;
  font-size: 0.82rem;
  color: var(--muted);
}

/* Acción de cierre del formulario: acompaña al contenido, sin flotar. */
.wizard__bar {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
  margin-top: 0.2rem;
}

.wizard__submit {
  display: flex;
  align-items: center;
  gap: 0.8rem;
}

.wizard__offline {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  margin: 0;
  font-size: 0.82rem;
  font-weight: 700;
  color: var(--accent-text);
}

.wizard__bar > :deep(.btn-base) {
  min-height: var(--control-h);
}

.wizard__next {
  flex: 1 1 auto;
}

/* Modo pasos: Atrás a la izquierda y la acción a la derecha, en una fila. */
.wizard__bar--steps {
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
}

.wizard__bar--steps .wizard__offline {
  flex: 1 1 100%;
}

.wizard__bar--steps .wizard__submit {
  flex: 1 1 auto;
}

.wizard__back {
  flex: 0 0 auto;
  min-width: 6.5rem;
}

/* Chips de daños: un toque añade el texto sin teclear. */
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}

.chip {
  min-height: var(--tap);
  padding: 0 0.9rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-pill);
  background: var(--surface);
  color: var(--text-2);
  font-family: inherit;
  font-size: 0.82rem;
  font-weight: 700;
  cursor: pointer;
}

.chip--on {
  border-color: var(--accent-line);
  background: var(--accent-soft);
  color: var(--accent-text);
}

/* Tarjeta de firma: abre la pantalla dedicada para firmar. */
.sign-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.6rem;
  padding: 1rem;
  border: 2px dashed var(--border-strong);
  border-radius: var(--radius-lg);
  background: var(--surface);
}

.sign-card__hint {
  margin: 0;
  font-size: 0.85rem;
  color: var(--muted);
}

.sign-card__ok {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  margin: 0;
  font-size: 0.9rem;
  font-weight: 800;
  color: var(--good);
}

/* Pantalla completa de firma: el cliente firma sin scroll ni ruido. */
.signature-screen {
  position: fixed;
  inset: 0;
  z-index: 70;
  display: flex;
  flex-direction: column;
  gap: 1rem;
  padding: 1.1rem 1.1rem calc(1.1rem + var(--safe-bottom));
  background: var(--surface);
}

.signature-screen__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.8rem;
}

.signature-screen__head h3 {
  margin: 0;
  font-size: 1.15rem;
  font-weight: 800;
}

.signature-screen__head p {
  margin: 0.2rem 0 0;
  font-size: 0.82rem;
  color: var(--muted);
}

.signature-screen__x {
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

.signature-screen :deep(.pad) {
  flex: 1 1 auto;
  min-height: 0;
}

.signature-screen :deep(.pad__canvas) {
  flex: 1 1 auto;
  height: auto;
}

.signature-screen__foot {
  display: flex;
  gap: 0.6rem;
}

.signature-screen__foot > :deep(.btn-base) {
  flex: 1;
  min-height: var(--control-h);
}

/* ------------------------------ Tarjetas de tarea ------------------------- */
.list-section {
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
}

.list-title {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-size: 1rem;
  font-weight: 800;
}

.list-title__n {
  min-width: 1.5rem;
  padding: 0.1rem 0.5rem;
  border-radius: var(--radius-pill);
  background: var(--surface-3);
  color: var(--text-2);
  font-size: 0.75rem;
  text-align: center;
}

.task-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.task {
  display: flex;
  flex-direction: column;
  gap: 0.8rem;
  padding: 1rem;
  border: 1px solid transparent;
  border-radius: var(--radius-lg);
  background: var(--surface);
  box-shadow: var(--shadow-soft);
  min-width: 0;
}

:global(:root[data-theme='dark']) .task {
  border-color: var(--border);
}

/* Retiro ya avisado al patio: fila apagada para distinguirla de las pendientes. */
.task--requested {
  background: var(--surface-2);
  border-color: var(--border);
  box-shadow: none;
}

.task__top {
  display: flex;
  align-items: center;
  gap: 0.7rem;
  min-width: 0;
}

.task__car {
  flex: none;
  width: 22px;
  height: 42px;
}

.task__ident {
  flex: 1 1 auto;
  min-width: 0;
}

/* La placa es el boton que abre el detalle: affordance de "tocar para ver". */
.task__plate {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  padding: 0;
  border: 0;
  background: none;
  color: var(--muted);
  cursor: pointer;
}

.task__plate:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
  border-radius: 12px;
}

.task__sub {
  margin-top: 0.4rem;
  font-family: var(--mono);
  font-size: 0.78rem;
  color: var(--muted);
}

.detail__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  margin-bottom: 1rem;
}

.detail__media {
  margin-top: 1rem;
  display: flex;
  flex-direction: column;
  gap: 0.9rem;
}

.detail__group {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.detail__grouptitle {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.72rem;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--text-2);
}

.media-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(120px, 1fr));
  gap: 0.5rem;
}

.media-cell {
  display: block;
  width: 100%;
  aspect-ratio: 4 / 3;
  object-fit: cover;
  border-radius: var(--radius-md);
  background: var(--surface-2);
  border: 1px solid transparent;
  overflow: hidden;
}

.media-cell img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.task__cta {
  min-height: var(--control-h);
}

.task__note {
  margin: 0.5rem 0 0;
  color: var(--text-2);
  font-size: 0.85rem;
}

/* Deshacer una solicitud de retiro: accion secundaria, discreta. */
.task__undo {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  align-self: flex-start;
  margin-top: 0.6rem;
  padding: 0.35rem 0.2rem;
  border: 0;
  background: none;
  color: var(--text-2);
  font-size: 0.85rem;
  font-weight: 600;
  cursor: pointer;
}

.task__undo:hover:not(:disabled) {
  color: var(--text);
  text-decoration: underline;
}

.task__undo:disabled {
  opacity: 0.5;
  cursor: default;
}

.revert-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin: 0.5rem 0 0.75rem;
}

.revert-chips .pill {
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 0.4rem 0.8rem;
  background: var(--surface);
  color: var(--text);
  font-size: 0.82rem;
  cursor: pointer;
}

.revert-chips .pill--on {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 15%, transparent);
  color: var(--accent);
}

.job.task {
  background: var(--surface);
}

.job__top {
  align-items: center;
}

.hero :deep(.stat) {
  box-shadow: none;
}

/* Bitácora: paso a paso de cada vehículo. */
.tl-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}

.tl {
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--surface-2);
  overflow: hidden;
}

.tl__head {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  width: 100%;
  padding: 0.7rem 0.8rem;
  background: none;
  border: none;
  color: inherit;
  text-align: left;
  cursor: pointer;
}

.tl__meta {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
  min-width: 0;
  flex: 1;
}

.tl__order {
  font-family: var(--mono);
  font-size: 0.78rem;
  color: var(--muted);
}

.tl__client {
  font-size: 0.82rem;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tl__now {
  flex: none;
  font-size: 0.68rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--accent-text);
  background: var(--accent-soft);
  border-radius: var(--radius-pill);
  padding: 0.2rem 0.55rem;
}

.tl__steps {
  list-style: none;
  margin: 0;
  padding: 0 0.9rem 0.8rem 0.8rem;
  display: flex;
  flex-direction: column;
}

.tlstep {
  position: relative;
  display: grid;
  grid-template-columns: 1.1rem 1fr auto;
  align-items: start;
  gap: 0.6rem;
  padding: 0.45rem 0;
}

/* Línea vertical que conecta los hitos. */
.tlstep::before {
  content: '';
  position: absolute;
  left: 0.52rem;
  top: 1.5rem;
  bottom: -0.45rem;
  width: 2px;
  background: var(--border);
}

.tlstep:last-child::before {
  display: none;
}

.tlstep__dot {
  grid-column: 1;
  display: grid;
  place-items: center;
  width: 1.1rem;
  height: 1.1rem;
  margin-top: 0.1rem;
  border-radius: 50%;
  border: 2px solid var(--border);
  background: var(--surface);
  color: var(--on-accent);
  z-index: 1;
}

.tlstep--done .tlstep__dot {
  background: var(--good);
  border-color: var(--good);
}

.tlstep--now .tlstep__dot {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft);
}

.tlstep__body {
  grid-column: 2;
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
  min-width: 0;
}

.tlstep__label {
  font-size: 0.85rem;
  font-weight: 600;
  color: var(--text);
}

.tlstep--now .tlstep__label {
  color: var(--accent-text);
}

.tlstep__hint {
  font-size: 0.75rem;
  color: var(--muted);
}

.tlstep__when {
  grid-column: 3;
  flex: none;
  font-size: 0.72rem;
  color: var(--muted);
  white-space: nowrap;
}

.tlstep__when--pending {
  font-style: italic;
  opacity: 0.7;
}

.seg__head {
  margin-bottom: 0.2rem;
}

.seg__title {
  margin: 0;
  font-size: 1.25rem;
  font-weight: 800;
}

.seg__sub {
  margin: 0.15rem 0 0;
  color: var(--muted);
  font-size: 0.86rem;
}

.seg {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 0.6rem;
}

.seg__card {
  background: var(--surface);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-soft);
}

:root[data-theme='dark'] .seg__card {
  border: 1px solid var(--border);
}

.seg__tap {
  display: grid;
  gap: 0.8rem;
  width: 100%;
  padding: 0.9rem 1rem;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.seg__top {
  display: flex;
  align-items: center;
  gap: 0.7rem;
}

.seg__meta {
  flex: 1;
  min-width: 0;
  display: grid;
}

.seg__meta small {
  color: var(--muted);
  font-family: var(--mono);
  font-size: 0.72rem;
}

.seg__sheethead {
  display: grid;
  justify-items: start;
  gap: 0.3rem;
  margin-bottom: 1.2rem;
}

.seg__sheethead p {
  margin: 0;
  color: var(--muted);
  font-size: 0.88rem;
}

.seg__now {
  color: var(--good) !important;
  font-weight: 800;
  font-size: 1rem !important;
}
</style>
