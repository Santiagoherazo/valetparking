<script setup lang="ts">
/**
 * Estacion de trabajo del BANCO: recepcion del cliente en el punto de trabajo.
 *
 * Flujo: datos del cliente (nombre, apellido, celular, placa) -> servicio
 * (catalogo dinamico del admin) -> objetos de valor (foto/video + descripcion) ->
 * evidencia del vehiculo -> firma del cliente -> recibir (receptor: yo u otra
 * persona del punto) -> inspeccion ENTRY -> recibo imprimible.
 *
 * El kilometraje y el nivel de combustible no se piden. La ventana de recepcion
 * por horario queda desactivada por ahora.
 */

import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { storeToRefs } from 'pinia';
import { VEHICLE_TYPES, type VehicleType } from '@valetparking/shared';
import { useAuthStore } from '@/stores/auth';
import { useDataStore } from '@/stores/data';
import { useOpsAction } from '@/composables/useOpsAction';
import {
  createCustomer,
  createInspection,
  createOrder,
  createVehicle,
  findCustomerByPhone,
  findVehicleByPlate,
  listServiceOptions,
  listStaffOptions,
  listWorkPoints,
  saveSignature,
  setOrderStatus,
  uploadOrderMedia,
  type MediaType,
  type ServiceOption,
  type StaffOption,
  type WorkPointOption,
} from '@/core/operations';
import { dateTime, money } from '@/lib/format';

const auth = useAuthStore();
const store = useDataStore();
const { dataset } = storeToRefs(store);
const { busy, error, notice, run, clear } = useOpsAction();

const branchId = computed(() => auth.profile?.branchId ?? null);
const branchName = computed(
  () => dataset.value.branches.find((b) => b.id === branchId.value)?.name ?? 'Todas las sedes',
);

const services = ref<ServiceOption[]>([]);
const workPoints = ref<WorkPointOption[]>([]);
const staff = ref<StaffOption[]>([]);

const form = reactive({
  // Orden pedido: nombre, apellido, celular, placa.
  name: '',
  lastName: '',
  phone: '',
  plate: '',
  documentNumber: '',
  brand: '',
  model: '',
  color: '',
  vehicleType: 'CAR' as VehicleType,
  serviceId: '',
  workPointId: '',
  receivedBy: '',
  hasDamage: false,
  observations: '',
});

const selectedService = computed(() => services.value.find((s) => s.id === form.serviceId) ?? null);
const selectedPoint = computed(
  () => workPoints.value.find((w) => w.id === form.workPointId) ?? null,
);

/** Otras personas del punto a las que se puede delegar la recepcion. */
const receivers = computed(() => staff.value.filter((s) => s.id !== auth.profile?.id));

/* ------------------------------ Objetos de valor --------------------------- */

interface MediaDraft {
  id: number;
  description: string;
  mediaType: MediaType;
  file: File | null;
  previewUrl: string | null;
}

let seq = 1;
const hasValuables = ref(false);
const valuables = ref<MediaDraft[]>([]);

function newDraft(): MediaDraft {
  return { id: seq++, description: '', mediaType: 'PHOTO', file: null, previewUrl: null };
}

function addValuable(): void {
  valuables.value.push(newDraft());
}

function removeValuable(id: number): void {
  const item = valuables.value.find((v) => v.id === id);
  if (item?.previewUrl) URL.revokeObjectURL(item.previewUrl);
  valuables.value = valuables.value.filter((v) => v.id !== id);
}

function onMediaChange(draft: MediaDraft, event: Event): void {
  const file = (event.target as HTMLInputElement).files?.[0] ?? null;
  if (draft.previewUrl) URL.revokeObjectURL(draft.previewUrl);
  draft.file = file;
  draft.previewUrl = file ? URL.createObjectURL(file) : null;
  if (file) draft.mediaType = file.type.startsWith('video/') ? 'VIDEO' : 'PHOTO';
}

/* --------------------- Evidencia visual del vehiculo ----------------------- */

const vehicleMedia = ref<MediaDraft[]>([]);

function addVehicleMedia(): void {
  vehicleMedia.value.push(newDraft());
}

function removeVehicleMedia(id: number): void {
  const item = vehicleMedia.value.find((v) => v.id === id);
  if (item?.previewUrl) URL.revokeObjectURL(item.previewUrl);
  vehicleMedia.value = vehicleMedia.value.filter((v) => v.id !== id);
}

/* --------------------------------- Firma ---------------------------------- */

const sigCanvas = ref<HTMLCanvasElement | null>(null);
const hasSignature = ref(false);
let drawing = false;

function setupCanvas(): void {
  const canvas = sigCanvas.value;
  if (!canvas) return;
  const ratio = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  canvas.width = Math.max(1, Math.round(rect.width * ratio));
  canvas.height = Math.max(1, Math.round(rect.height * ratio));
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.scale(ratio, ratio);
  ctx.lineWidth = 2.2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#111827';
}

function pointerPos(event: PointerEvent): { x: number; y: number } {
  const rect = (event.target as HTMLCanvasElement).getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

function startDraw(event: PointerEvent): void {
  const ctx = sigCanvas.value?.getContext('2d');
  if (!ctx) return;
  drawing = true;
  hasSignature.value = true;
  const { x, y } = pointerPos(event);
  ctx.beginPath();
  ctx.moveTo(x, y);
}

function moveDraw(event: PointerEvent): void {
  if (!drawing) return;
  const ctx = sigCanvas.value?.getContext('2d');
  if (!ctx) return;
  const { x, y } = pointerPos(event);
  ctx.lineTo(x, y);
  ctx.stroke();
  event.preventDefault();
}

function endDraw(): void {
  drawing = false;
}

function clearSignature(): void {
  const canvas = sigCanvas.value;
  const ctx = canvas?.getContext('2d');
  if (canvas && ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
  hasSignature.value = false;
}

function signatureData(): string | null {
  if (!hasSignature.value || !sigCanvas.value) return null;
  return sigCanvas.value.toDataURL('image/png');
}

/* ------------------------------- Interaccion ------------------------------- */

interface Receipt {
  orderNumber: string;
  orderId: string;
  client: string;
  phone: string;
  plate: string;
  service: string;
  total: number;
  workPoint: string;
  receiver: string;
  valuables: number;
  receivedAt: string;
  signed: boolean;
}
const receipt = ref<Receipt | null>(null);

onMounted(async () => {
  window.addEventListener('resize', setupCanvas);
  try {
    [services.value, workPoints.value, staff.value] = await Promise.all([
      listServiceOptions(),
      listWorkPoints(branchId.value),
      listStaffOptions(branchId.value),
    ]);
    const parking = services.value.find((s) => s.serviceType === 'PARKING');
    form.serviceId = (parking ?? services.value[0])?.id ?? '';
    form.workPointId = workPoints.value[0]?.id ?? '';
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  }
  await nextTick();
  setupCanvas();
});

onBeforeUnmount(() => {
  window.removeEventListener('resize', setupCanvas);
  for (const item of [...valuables.value, ...vehicleMedia.value]) {
    if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
  }
});

function resetForm(): void {
  form.name = '';
  form.lastName = '';
  form.phone = '';
  form.plate = '';
  form.documentNumber = '';
  form.brand = '';
  form.model = '';
  form.color = '';
  form.hasDamage = false;
  form.observations = '';
  form.receivedBy = '';
  hasValuables.value = false;
  valuables.value = [];
  vehicleMedia.value = [];
  clearSignature();
}

async function lookup(): Promise<void> {
  if (!form.phone.trim()) return;
  const found = await findCustomerByPhone(form.phone);
  if (found) {
    form.name = found.name;
    form.lastName = found.lastName;
    form.documentNumber = found.documentNumber ?? '';
    notice.value = 'Cliente encontrado';
  } else {
    notice.value = 'Cliente nuevo: se creara al recibir';
  }
}

/** Receptor elegido: yo (por defecto) u otra persona del punto. */
function receiverName(): string {
  if (!form.receivedBy) return auth.displayName || 'Yo';
  const person = staff.value.find((s) => s.id === form.receivedBy);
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

  const signature = signatureData();
  const valuableItems = hasValuables.value ? valuables.value.filter((v) => v.file) : [];
  const vehicleItems = vehicleMedia.value.filter((v) => v.file);

  const result = await run(async () => {
    let customer = await findCustomerByPhone(form.phone);
    if (!customer) {
      customer = await createCustomer({
        name: form.name,
        lastName: form.lastName,
        phone: form.phone,
        documentNumber: form.documentNumber || undefined,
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
        vehicleType: form.vehicleType,
      });
      vehicle = { id: vehicleId, plate: form.plate.toUpperCase(), label: form.plate };
    }

    const service = selectedService.value;
    if (!service) throw new Error('Servicio invalido.');

    const created = await createOrder({
      branchId: branchId.value ?? '',
      userId: customer.id,
      vehicleId: vehicle.id,
      workPointId: form.workPointId || null,
      receivedBy: form.receivedBy || auth.profile?.id || null,
      source: 'WALK_IN',
      items: [{ serviceId: service.id, quantity: 1, unitPrice: service.price }],
    });

    const inspectionId = await createInspection({
      orderId: created.id,
      vehicleId: vehicle.id,
      inspectionType: 'ENTRY',
      hasDamage: form.hasDamage,
      customerSigned: Boolean(signature),
      observations: form.observations || null,
      inspectedBy: auth.profile?.id ?? null,
    });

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

    if (signature) {
      await saveSignature(created.id, signature);
    }

    await setOrderStatus(created.id, 'IN_PROGRESS');

    return {
      created,
      customer,
      vehicle,
      service,
      receiver: receiverName(),
      valuables: valuableItems.length,
      signed: Boolean(signature),
      at: new Date().toISOString(),
    };
  }, 'Vehiculo recibido e inspeccion registrada');

  if (!result) return;

  receipt.value = {
    orderNumber: result.created.orderNumber,
    orderId: result.created.id,
    client: `${result.customer.name} ${result.customer.lastName}`.trim(),
    phone: result.customer.phone ?? form.phone,
    plate: result.vehicle.plate,
    service: result.service.name,
    total: result.service.price,
    workPoint: selectedPoint.value?.name ?? 'Sin punto',
    receiver: result.receiver,
    valuables: result.valuables,
    receivedAt: result.at,
    signed: result.signed,
  };
  resetForm();
}

/* ------------------------------- Listado ---------------------------------- */

const receivedList = computed(() =>
  dataset.value.orders
    .filter((o) => o.status === 'IN_PROGRESS' && (!branchId.value || o.branchId === branchId.value))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 20),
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
</script>

<template>
  <section class="stack">
    <header class="role-head">
      <div>
        <p class="role-head__eyebrow">Banco</p>
        <h1>Recepcion de vehiculos</h1>
        <p class="role-head__sub">{{ branchName }} · registra, inspecciona y entrega el recibo.</p>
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

    <article v-if="!receipt" class="card">
      <header class="card__head">
        <h2>Nuevo ingreso</h2>
        <span class="card__hint">Datos del cliente y del vehiculo</span>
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
            <button type="button" class="btn btn--tiny" :disabled="busy" @click="lookup">
              Buscar
            </button>
          </span>
        </label>
        <label class="field">
          <span>Documento</span>
          <input v-model="form.documentNumber" class="input" type="text" placeholder="CC / NIT" />
        </label>
      </div>

      <h3 class="subhead">Vehiculo</h3>
      <div class="grid">
        <label class="field">
          <span>Placa *</span>
          <input v-model="form.plate" class="input mono" type="text" placeholder="ABC123" />
        </label>
        <label class="field">
          <span>Tipo</span>
          <select v-model="form.vehicleType" class="input">
            <option v-for="t in VEHICLE_TYPES" :key="t" :value="t">{{ t }}</option>
          </select>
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
      </div>

      <h3 class="subhead">Servicio y punto</h3>
      <div class="grid">
        <label class="field">
          <span>Servicio *</span>
          <select v-model="form.serviceId" class="input">
            <option v-for="s in services" :key="s.id" :value="s.id">
              {{ s.name }} · {{ money(s.price) }}
            </option>
          </select>
        </label>
        <label class="field">
          <span>Punto de trabajo</span>
          <select v-model="form.workPointId" class="input">
            <option v-for="w in workPoints" :key="w.id" :value="w.id">{{ w.name }}</option>
          </select>
        </label>
        <label class="field">
          <span>¿Quien recibe?</span>
          <select v-model="form.receivedBy" class="input">
            <option value="">Yo ({{ auth.displayName || 'usuario' }})</option>
            <option v-for="p in receivers" :key="p.id" :value="p.id">
              {{ p.name }} {{ p.lastName }} · {{ p.role }}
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
            <input
              type="file"
              accept="image/*,video/*"
              capture="environment"
              @change="onMediaChange(item, $event)"
            />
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
        <p class="hint">
          Puedes tomar una foto por objeto o grabar un solo video con todo. Solo se aceptan foto o
          video.
        </p>
      </div>

      <h3 class="subhead">Evidencia visual del vehiculo</h3>
      <div class="media-list">
        <div v-for="(item, index) in vehicleMedia" :key="item.id" class="media-row">
          <div class="media-row__head">
            <span class="media-row__index">Evidencia {{ index + 1 }}</span>
            <span class="media-row__tag">{{ item.mediaType === 'VIDEO' ? 'Video' : 'Foto' }}</span>
            <button type="button" class="btn btn--tiny btn--danger" @click="removeVehicleMedia(item.id)">
              Quitar
            </button>
          </div>
          <input
            v-model="item.description"
            class="input"
            type="text"
            placeholder="Comentario (opcional)"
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
        <button type="button" class="btn btn--tiny" @click="addVehicleMedia">
          + Añadir evidencia
        </button>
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
      <canvas
        ref="sigCanvas"
        class="signature"
        @pointerdown.prevent="startDraw"
        @pointermove="moveDraw"
        @pointerup="endDraw"
        @pointerleave="endDraw"
        @pointercancel="endDraw"
      />
      <div class="actions">
        <button type="button" class="btn btn--tiny" @click="clearSignature">Limpiar firma</button>
        <span class="hint">{{ hasSignature ? 'Firmado' : 'Pide la firma con el dedo o el mouse' }}</span>
      </div>

      <div class="actions">
        <button
          type="button"
          class="btn btn--primary"
          :disabled="busy || !store.live"
          @click="receive"
        >
          {{ busy ? 'Procesando...' : 'Recibir y emitir recibo' }}
        </button>
      </div>
    </article>

    <article v-else class="card receipt">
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
        <div><dt>Punto</dt><dd>{{ receipt.workPoint }}</dd></div>
        <div><dt>Recibe</dt><dd>{{ receipt.receiver }}</dd></div>
        <div><dt>Objetos de valor</dt><dd>{{ receipt.valuables }}</dd></div>
        <div><dt>Recibido</dt><dd>{{ dateTime(receipt.receivedAt) }}</dd></div>
        <div><dt>Conformidad</dt><dd>{{ receipt.signed ? 'Firmada' : 'Pendiente' }}</dd></div>
      </dl>
      <p class="receipt__note">
        Conserve este recibo. El vehiculo sera trasladado al parqueadero y entregado contra
        presentacion del mismo.
      </p>
      <div class="actions">
        <button type="button" class="btn btn--primary" @click="printReceipt">Imprimir</button>
        <button type="button" class="btn" @click="receipt = null">Nuevo ingreso</button>
      </div>
    </article>

    <article class="card">
      <header class="card__head">
        <h2>Vehiculos recibidos</h2>
        <span class="card__hint">En operacion en esta sede</span>
      </header>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Orden</th>
              <th>Cliente</th>
              <th>Vehiculo</th>
              <th>Recibida</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="o in receivedList" :key="o.id">
              <td class="mono">{{ o.orderNumber }}</td>
              <td>{{ clientOf(o.id) }}</td>
              <td class="mono">{{ plateOf(o.id) }}</td>
              <td :title="dateTime(o.createdAt)">{{ dateTime(o.createdAt) }}</td>
            </tr>
          </tbody>
        </table>
        <p v-if="receivedList.length === 0" class="empty">Aun no hay vehiculos recibidos.</p>
      </div>
    </article>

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

.signature {
  width: 100%;
  height: 170px;
  background: #fff;
  border: 1px dashed var(--border);
  border-radius: 8px;
  touch-action: none;
  cursor: crosshair;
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

@media (max-width: 600px) {
  .signature {
    height: 220px;
  }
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
