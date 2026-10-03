<script setup lang="ts">
/**
 * Estacion de trabajo del BANCO.
 *
 * Flujo unico: se recibe el vehiculo en un solo formulario. Se registran los
 * datos del cliente, la placa, el servicio, los objetos de valor (foto/video),
 * la evidencia visual del vehiculo (video directo + foto opcional) y la firma
 * del cliente. Al confirmar, la orden nace recibida (IN_PROGRESS) con su recibo.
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
import { useDeliveryCheckout, type DeliveryTarget } from '@/composables/useDeliveryCheckout';
import {
  createCustomer,
  createInspection,
  createOrder,
  createVehicle,
  findCustomerByPhone,
  findVehicleByPlate,
  listServiceOptions,
  listStaffOptions,
  listUserStations,
  listStations,
  saveSignature,
  setOrderDeliveryAssignment,
  setOrderReceivedBy,
  setOrderStatus,
  setParkingOperationStatus,
  uploadOrderMedia,
  type MediaType,
  type ServiceOption,
  type StaffOption,
  type StationOption,
} from '@/core/operations';
import { dateTime, money } from '@/lib/format';
import { notifyPush } from '@/lib/notifications';

const auth = useAuthStore();
const store = useDataStore();
const { dataset } = storeToRefs(store);
const { busy, error, notice, run, clear } = useOpsAction();

const services = ref<ServiceOption[]>([]);
const staff = ref<StaffOption[]>([]);
const stations = ref<StationOption[]>([]);
const assignedStation = ref<StationOption | null>(null);
const assignedStationId = computed(() => assignedStation.value?.id ?? null);

const branchId = computed(() => auth.profile?.branchId ?? assignedStation.value?.branchId ?? null);
const branchName = computed(
  () => dataset.value.branches.find((b) => b.id === branchId.value)?.name ?? 'Todas las sedes',
);

const form = reactive({
  name: '',
  lastName: '',
  phone: '',
  plate: '',
  brand: '',
  model: '',
  color: '',
  serviceId: '',
  hasDamage: false,
  observations: '',
});

const receiverId = ref('');

const selectedService = computed(() => services.value.find((s) => s.id === form.serviceId) ?? null);

const otherStaff = computed(() =>
  staff.value
    .filter((s) => s.id !== auth.profile?.id)
    .map((s) => ({ id: s.id, name: s.name, lastName: s.lastName, role: s.role })),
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
    [services.value, stations.value, staff.value] = await Promise.all([
      listServiceOptions(),
      listStations(branchId.value),
      listStaffOptions(auth.profile?.branchId ?? null),
    ]);
    const links = await listUserStations();
    const mine = links.find((l) => l.userId === auth.profile?.id);
    assignedStation.value = mine
      ? stations.value.find((w) => w.id === mine.stationId) ?? null
      : null;
    receiverId.value = auth.profile?.id ?? '';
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
  form.plate = '';
  form.brand = '';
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
  if (!form.phone.trim()) return;
  const found = await findCustomerByPhone(form.phone);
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
  if (!form.name.trim() || !form.phone.trim() || !form.plate.trim()) {
    error.value = 'Nombre, celular y placa son obligatorios.';
    return;
  }
  if (!form.serviceId) {
    error.value = 'Selecciona el servicio contratado.';
    return;
  }
  if (!branchId.value) {
    error.value = 'No hay sede asociada. Pide al administrador que asigne una estacion.';
    return;
  }
  const signature = signaturePad.value?.toDataUrl() ?? null;
  if (!signature) {
    error.value = 'La firma del cliente es obligatoria.';
    return;
  }

  const valuableItems = hasValuables.value ? valuables.value.filter((v) => v.file) : [];
  const vehicleItems = vehicleMedia.value.filter((v) => v.file);
  const receiver = receiverId.value || auth.profile?.id || null;

  const ok = await run(async () => {
    let customer = await findCustomerByPhone(form.phone);
    if (!customer) {
      customer = await createCustomer({
        name: form.name,
        lastName: form.lastName,
        phone: form.phone,
        branchId: branchId.value,
      });
    }

    let vehicle = await findVehicleByPlate(form.plate);
    if (!vehicle) {
      const vehicleId = await createVehicle({
        userId: customer.id,
        plate: form.plate,
        brand: form.brand || undefined,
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
      source: 'WALK_IN',
      items: [{ serviceId: service.id, quantity: 1, unitPrice: service.price }],
    });

    const inspectionId = await createInspection({
      orderId: created.id,
      vehicleId: vehicle.id,
      inspectionType: 'ENTRY',
      hasDamage: form.hasDamage,
      observations: form.observations || null,
      inspectedBy: auth.profile?.id ?? null,
    });

    if (signature) await saveSignature(created.id, signature);
    await setOrderReceivedBy(created.id, receiver);

    for (const item of valuableItems) {
      await uploadOrderMedia({
        orderId: created.id,
        inspectionId,
        kind: 'VALUABLE',
        file: item.file as File,
        mediaType: item.mediaType,
        description: item.description || null,
      });
    }
    for (const item of vehicleItems) {
      await uploadOrderMedia({
        orderId: created.id,
        inspectionId,
        kind: 'VEHICLE',
        file: item.file as File,
        mediaType: item.mediaType,
        description: item.description || form.observations || null,
      });
    }

    await setOrderStatus(created.id, 'IN_PROGRESS');

    receipt.value = {
      orderNumber: created.orderNumber,
      orderId: created.id,
      client: `${form.name} ${form.lastName}`.trim(),
      phone: form.phone,
      plate: form.plate.toUpperCase(),
      service: service.name,
      total: service.price,
      station: assignedStation.value?.name ?? branchName.value,
      receiver: receiverName(receiver),
      receivedAt: new Date().toISOString(),
      signed: Boolean(signature),
    };
  }, 'Vehiculo recibido');

  if (ok !== undefined) resetForm();
}

/* ------------------------------- Listados --------------------------------- */

function inScope(order: { stationId?: string | null; branchId: string }): boolean {
  if (assignedStationId.value) return order.stationId === assignedStationId.value;
  return !branchId.value || order.branchId === branchId.value;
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
  const user = dataset.value.users.find((u) => u.id === order?.userId);
  return user ? `${user.name} ${user.lastName}`.trim() : '—';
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

async function requestExit(row: ExitRow): Promise<void> {
  await run(
    () => setParkingOperationStatus(row.opId, 'EXIT_REQUESTED'),
    `Retiro solicitado · ${row.plate}`,
  );
}

/** Solicitud manual de retiro escribiendo la placa (cuando el cliente la pide). */
const manualPlate = ref('');

async function manualRequestExit(): Promise<void> {
  const needle = manualPlate.value.trim().toUpperCase().replace(/\s+/g, '');
  if (!needle) return;
  const row = parkedOps.value.find(
    (r) => r.plate.toUpperCase().replace(/\s+/g, '') === needle,
  );
  if (!row) {
    error.value = `No hay un vehiculo estacionado con la placa ${needle}.`;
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

const deliverable = computed<DeliveryTarget[]>(() =>
  dataset.value.parkingOperations
    .filter((op) => op.status === 'READY_FOR_DELIVERY' && opInScope(op))
    .map((op) => buildTarget(op))
    .sort((a, b) => a.orderNumber.localeCompare(b.orderNumber)),
);

const delegatee = reactive<Record<string, string>>({});

async function delegate(row: DeliveryTarget): Promise<void> {
  const userId = delegatee[row.opId];
  if (!userId) {
    error.value = 'Selecciona a quien delegar la entrega.';
    return;
  }
  await run(() => setOrderDeliveryAssignment(row.orderId, userId), `Entrega delegada · ${row.plate}`);
  if (!error.value) {
    void notifyPush({
      userIds: [userId],
      title: 'Entrega delegada',
      body: `Te asignaron la entrega del vehiculo ${row.plate} (orden ${row.orderNumber}).`,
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
    <header class="role-head">
      <div>
        <p class="role-head__eyebrow">Banco</p>
        <h1>Recepcion de vehiculos</h1>
        <p class="role-head__sub">
          {{ assignedStation?.name ?? branchName }} ·
          {{ assignedStation ? 'tu estacion asignada' : 'sin estacion asignada' }}
        </p>
      </div>
      <div class="role-head__stat">
        <strong>{{ receivedList.length }}</strong>
        <span>en operacion</span>
      </div>
    </header>

    <p v-if="!store.live" class="banner banner--info">
      Las acciones operativas requieren el modo live (Supabase configurado).
    </p>
    <p v-if="error" class="banner banner--error">{{ error }}</p>
    <p v-else-if="notice" class="banner banner--ok">{{ notice }}</p>

    <article v-if="receipt" class="card receipt">
      <header class="card__head">
        <h2>Recibo de entrega</h2>
        <span class="card__hint">{{ receipt.orderNumber }}</span>
      </header>
      <dl class="receipt__body">
        <div><dt>Cliente</dt><dd>{{ receipt.client }}</dd></div>
        <div><dt>Celular</dt><dd>{{ receipt.phone }}</dd></div>
        <div><dt>Placa</dt><dd class="mono">{{ receipt.plate }}</dd></div>
        <div><dt>Servicio</dt><dd>{{ receipt.service }}</dd></div>
        <div><dt>Total</dt><dd>{{ money(receipt.total) }}</dd></div>
        <div><dt>Estacion</dt><dd>{{ receipt.station }}</dd></div>
        <div><dt>Recibe</dt><dd>{{ receipt.receiver }}</dd></div>
        <div><dt>Recibido</dt><dd>{{ dateTime(receipt.receivedAt) }}</dd></div>
        <div><dt>Conformidad</dt><dd>{{ receipt.signed ? 'Firmada' : 'Pendiente' }}</dd></div>
      </dl>
      <p class="receipt__note">
        Conserve este recibo. El vehiculo sera trasladado al parqueadero y entregado contra
        presentacion del mismo.
      </p>
      <div class="actions">
        <button type="button" class="btn btn--primary" @click="printReceipt">Imprimir</button>
        <button type="button" class="btn" @click="receipt = null">Cerrar</button>
      </div>
    </article>

    <article v-else class="card">
      <header class="card__head">
        <h2>Recibir vehiculo</h2>
        <span class="card__hint">Registra, evidencia y firma en un solo paso</span>
      </header>

      <h3 class="subhead">Cliente</h3>
      <div class="grid">
        <label class="field">
          <span>Nombre *</span>
          <input v-model="form.name" class="input" type="text" placeholder="Nombre" />
        </label>
        <label class="field">
          <span>Apellido</span>
          <input v-model="form.lastName" class="input" type="text" placeholder="Apellido" />
        </label>
        <label class="field">
          <span>Celular *</span>
          <span class="field__row">
            <input v-model="form.phone" class="input" type="tel" placeholder="3001234567" />
            <button type="button" class="btn btn--tiny" :disabled="busy" @click="lookup">Buscar</button>
          </span>
        </label>
        <label class="field">
          <span>Placa *</span>
          <input v-model="form.plate" class="input mono" type="text" placeholder="ABC123" />
        </label>
        <label class="field">
          <span>Marca</span>
          <input v-model="form.brand" class="input" type="text" placeholder="Chevrolet" />
        </label>
        <label class="field">
          <span>Modelo</span>
          <input v-model="form.model" class="input" type="text" placeholder="Spark" />
        </label>
        <label class="field">
          <span>Color</span>
          <input v-model="form.color" class="input" type="text" placeholder="Rojo" />
        </label>
        <label class="field">
          <span>Servicio *</span>
          <select v-model="form.serviceId" class="input">
            <option v-for="s in services" :key="s.id" :value="s.id">
              {{ s.name }} · {{ money(s.price) }}
            </option>
          </select>
        </label>
      </div>

      <h3 class="subhead">Objetos de valor</h3>
      <label class="field field--check">
        <input v-model="hasValuables" type="checkbox" />
        <span>El cliente porta objetos de valor en el vehiculo</span>
      </label>
      <div v-if="hasValuables" class="media-list">
        <div v-for="(item, index) in valuables" :key="item.id" class="media-row">
          <div class="media-row__head">
            <span class="media-row__index">Objeto {{ index + 1 }}</span>
            <span class="media-row__tag">{{ item.mediaType === 'VIDEO' ? 'Video' : 'Foto' }}</span>
            <button type="button" class="btn btn--tiny btn--danger" @click="removeValuable(item.id)">
              Quitar
            </button>
          </div>
          <input
            v-model="item.description"
            class="input"
            type="text"
            placeholder="Descripcion (ej. iPad en la silla trasera)"
          />
          <div class="media-row__file">
            <input type="file" accept="image/*,video/*" capture="environment" @change="onMediaChange(item, $event)" />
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
        <button type="button" class="btn btn--tiny" @click="addValuable">+ Añadir otro objeto</button>
        <p class="hint">Solo se aceptan foto o video. Puedes grabar un video con todo.</p>
      </div>

      <h3 class="subhead">Evidencia visual del vehiculo</h3>
      <div class="capture-row">
        <label class="btn btn--tiny btn--primary">
          Grabar video
          <input
            type="file"
            accept="video/*"
            capture="environment"
            class="hidden-input"
            @change="captureVehicleMedia($event, 'VIDEO')"
          />
        </label>
        <label class="btn btn--tiny">
          Subir foto
          <input
            type="file"
            accept="image/*"
            capture="environment"
            class="hidden-input"
            @change="captureVehicleMedia($event, 'PHOTO')"
          />
        </label>
        <span class="hint">El video abre la camara directo; la foto es para enfocar algo puntual.</span>
      </div>
      <div v-if="vehicleMedia.length" class="media-list">
        <div v-for="(item, index) in vehicleMedia" :key="item.id" class="media-row">
          <div class="media-row__head">
            <span class="media-row__index">Evidencia {{ index + 1 }}</span>
            <span class="media-row__tag">{{ item.mediaType === 'VIDEO' ? 'Video' : 'Foto' }}</span>
            <button type="button" class="btn btn--tiny btn--danger" @click="removeVehicleMedia(item.id)">
              Quitar
            </button>
          </div>
          <input v-model="item.description" class="input" type="text" placeholder="Comentario (opcional)" />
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

      <label class="field field--wide">
        <span>Comentarios / observaciones</span>
        <input
          v-model="form.observations"
          class="input"
          type="text"
          placeholder="Rayon lateral, espejo, estado general..."
        />
      </label>
      <label class="field field--check">
        <input v-model="form.hasDamage" type="checkbox" />
        <span>Presenta daños visibles</span>
      </label>

      <h3 class="subhead">Firma del cliente</h3>
      <SignaturePad ref="signaturePad" />
      <label class="field field--wide">
        <span>Recibe</span>
        <select v-model="receiverId" class="input">
          <option :value="auth.profile?.id ?? ''">{{ auth.displayName }} (yo)</option>
          <option v-for="s in otherStaff" :key="s.id" :value="s.id">
            {{ s.name }} {{ s.lastName }} · {{ s.role }}
          </option>
        </select>
      </label>

      <div class="actions">
        <button type="button" class="btn btn--primary" :disabled="busy || !store.live" @click="receive">
          {{ busy ? 'Procesando...' : 'Recibir vehiculo' }}
        </button>
      </div>
    </article>

    <article class="card">
      <header class="card__head">
        <h2>Vehiculos recibidos</h2>
        <span class="card__hint">En operacion en tu estacion</span>
      </header>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Orden</th>
              <th>Cliente</th>
              <th>Vehiculo</th>
              <th>Recibe</th>
              <th>Recibida</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="o in receivedList" :key="o.id">
              <td class="mono">{{ o.orderNumber }}</td>
              <td>{{ clientOf(o.id) }}</td>
              <td class="mono">{{ plateOf(o.id) }}</td>
              <td>{{ receiverName(o.receivedBy ?? null) }}</td>
              <td :title="dateTime(o.createdAt)">{{ dateTime(o.createdAt) }}</td>
            </tr>
          </tbody>
        </table>
        <p v-if="receivedList.length === 0" class="empty">Aun no hay vehiculos recibidos.</p>
      </div>
    </article>

    <article class="card">
      <header class="card__head">
        <h2>Solicitar retiro</h2>
        <span class="card__hint">Avisa al patio para que saque el vehiculo</span>
      </header>
      <form class="manual-exit" @submit.prevent="manualRequestExit">
        <input
          v-model="manualPlate"
          class="input mono"
          type="text"
          placeholder="Placa del vehiculo"
        />
        <button class="btn btn--tiny" type="submit" :disabled="busy || !store.live">
          Solicitar por placa
        </button>
      </form>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Orden</th>
              <th>Vehiculo</th>
              <th>Parqueado</th>
              <th>Accion</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in parkedOps" :key="row.opId">
              <td class="mono">{{ row.orderNumber }}</td>
              <td class="mono">{{ row.plate }}</td>
              <td :title="dateTime(row.since)">{{ dateTime(row.since) }}</td>
              <td>
                <div class="row-actions">
                  <button
                    type="button"
                    class="btn btn--tiny btn--primary"
                    :disabled="busy || !store.live"
                    @click="requestExit(row)"
                  >
                    Solicitar retiro
                  </button>
                  <a
                    class="btn btn--tiny"
                    :href="waLink(waMessage(row))"
                    target="_blank"
                    rel="noopener"
                  >
                    WhatsApp
                  </a>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
        <p v-if="parkedOps.length === 0" class="empty">No hay vehiculos estacionados.</p>
      </div>
      <p v-if="waitingExit.length" class="hint">
        {{ waitingExit.length }} retiro(s) avisado(s) al patio, esperando estar listo(s).
      </p>
    </article>

    <article class="card">
      <header class="card__head">
        <h2>Entregar y cobrar</h2>
        <span class="card__hint">Vehiculos listos para entregar al cliente</span>
      </header>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Orden</th>
              <th>Cliente</th>
              <th>Vehiculo</th>
              <th>Saldo</th>
              <th>Delegada a</th>
              <th>Accion</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in deliverable" :key="row.opId">
              <td class="mono">{{ row.orderNumber }}</td>
              <td>{{ row.client }}</td>
              <td class="mono">{{ row.plate }}</td>
              <td>{{ money(row.due) }}</td>
              <td>
                <div class="delegate">
                  <span class="delegate__who">{{ assigneeName(row.orderId) }}</span>
                  <div class="delegate__controls">
                    <select v-model="delegatee[row.opId]" :disabled="busy || !store.live">
                      <option value="">Delegar a…</option>
                      <option v-for="s in otherStaff" :key="s.id" :value="s.id">
                        {{ s.name }} {{ s.lastName }}
                      </option>
                    </select>
                    <button
                      type="button"
                      class="btn btn--tiny"
                      :disabled="busy || !store.live || !delegatee[row.opId]"
                      @click="delegate(row)"
                    >
                      Delegar
                    </button>
                  </div>
                </div>
              </td>
              <td>
                <button
                  type="button"
                  class="btn btn--tiny btn--primary"
                  :disabled="busy || !store.live"
                  @click="openDelivery(row)"
                >
                  Entregar
                </button>
              </td>
            </tr>
          </tbody>
        </table>
        <p v-if="deliverable.length === 0" class="empty">No hay vehiculos listos para entrega.</p>
      </div>
    </article>

    <button type="button" class="btn" @click="clearMessages">Limpiar mensajes</button>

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

.grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 0.6rem;
  margin-bottom: 0.5rem;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  font-size: 0.72rem;
  color: var(--text-2);
}

.field--wide {
  grid-column: 1 / -1;
}

.field--check {
  flex-direction: row;
  align-items: center;
  gap: 0.45rem;
  margin: 0.4rem 0;
}

.field__row {
  display: flex;
  gap: 0.35rem;
}

.subhead {
  font-size: 0.8rem;
  color: var(--text-2);
  margin: 0.7rem 0 0.4rem;
}

.actions {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin-top: 0.6rem;
}

.hint {
  font-size: 0.68rem;
  color: var(--muted);
}

.capture-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
  margin-bottom: 0.4rem;
}

.hidden-input {
  display: none;
}

.media-list {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  margin-bottom: 0.4rem;
}

.media-row {
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 0.5rem;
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
  border: 1px solid var(--accent);
  border-radius: 999px;
  padding: 0.05rem 0.4rem;
}

.media-row__head .btn {
  margin-left: auto;
}

.media-row__file {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  font-size: 0.7rem;
}

.media-row__file input[type='file'] {
  font-size: 0.7rem;
  color: var(--text-2);
  max-width: 100%;
}

.thumb {
  width: 48px;
  height: 48px;
  object-fit: cover;
  border-radius: 6px;
  border: 1px solid var(--border);
}

.link {
  font-size: 0.72rem;
}

.receipt__body {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 0.5rem 1rem;
  margin: 0.4rem 0;
}

.receipt__body div {
  display: flex;
  justify-content: space-between;
  border-bottom: 1px dashed var(--border);
  padding: 0.25rem 0;
}

.receipt__body dt {
  color: var(--muted);
  font-size: 0.75rem;
}

.receipt__body dd {
  margin: 0;
  font-size: 0.82rem;
}

.receipt__note {
  font-size: 0.72rem;
  color: var(--muted);
  margin-top: 0.5rem;
}

.delegate {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}

.delegate__who {
  font-size: 0.72rem;
  color: var(--muted);
}

.delegate__controls {
  display: flex;
  align-items: center;
  gap: 0.35rem;
}

.delegate__controls select {
  padding: 0.3rem 0.4rem;
  border: 1px solid var(--border);
  border-radius: 6px;
  font-size: 0.75rem;
  max-width: 11rem;
}

.manual-exit {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin-bottom: 0.6rem;
}

.manual-exit .input {
  max-width: 12rem;
}

.row-actions {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  flex-wrap: wrap;
}

.row-actions a {
  text-decoration: none;
}

@media print {
  .card:not(.receipt),
  .role-head,
  .banner,
  .actions,
  button {
    display: none !important;
  }
  .receipt {
    border: none;
  }
}
</style>
