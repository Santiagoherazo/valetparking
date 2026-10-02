<script setup lang="ts">
/**
 * Estacion de trabajo del BANCO.
 *
 * Dos pasos:
 *   1. Registrar el ingreso: datos del cliente, placa, servicio, objetos de
 *      valor (foto/video + descripcion) y evidencia visual. La orden queda
 *      PENDING (pendiente por recibir).
 *   2. Recibir: en la tabla de pendientes se pulsa "Recibir", se abre el popup
 *      de firma y se elige quien recibe ("recibe otro"). La orden pasa a
 *      IN_PROGRESS y se emite el recibo.
 *
 * El punto de trabajo lo asigna el administrador; aqui solo se muestra. No se
 * piden documento, tipo de vehiculo, kilometraje ni nivel de combustible.
 */

import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { useAuthStore } from '@/stores/auth';
import { useDataStore } from '@/stores/data';
import { useOpsAction } from '@/composables/useOpsAction';
import SignatureModal from '@/components/SignatureModal.vue';
import {
  createCustomer,
  createInspection,
  createOrder,
  createVehicle,
  findCustomerByPhone,
  findVehicleByPlate,
  listServiceOptions,
  listStaffOptions,
  listUserWorkPoints,
  listWorkPoints,
  saveSignature,
  setOrderReceivedBy,
  setOrderStatus,
  uploadOrderMedia,
  type MediaType,
  type ServiceOption,
  type StaffOption,
  type WorkPointOption,
} from '@/core/operations';
import type { DemoOrder } from '@/data/types';
import { dateTime, money } from '@/lib/format';

const auth = useAuthStore();
const store = useDataStore();
const { dataset } = storeToRefs(store);
const { busy, error, notice, run, clear } = useOpsAction();

const services = ref<ServiceOption[]>([]);
const staff = ref<StaffOption[]>([]);
const workPoints = ref<WorkPointOption[]>([]);
const assignedPoint = ref<WorkPointOption | null>(null);
const pointId = computed(() => assignedPoint.value?.id ?? null);

const branchId = computed(() => auth.profile?.branchId ?? assignedPoint.value?.branchId ?? null);
const branchName = computed(
  () => dataset.value.branches.find((b) => b.id === branchId.value)?.name ?? 'Todas las sedes',
);

const form = reactive({
  // Orden pedido: nombre, apellido, celular, placa.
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

const selectedService = computed(() => services.value.find((s) => s.id === form.serviceId) ?? null);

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

const vehicleMedia = ref<MediaDraft[]>([]);

function addVehicleMedia(): void {
  vehicleMedia.value.push(newDraft());
}

function removeVehicleMedia(id: number): void {
  const item = vehicleMedia.value.find((v) => v.id === id);
  if (item?.previewUrl) URL.revokeObjectURL(item.previewUrl);
  vehicleMedia.value = vehicleMedia.value.filter((v) => v.id !== id);
}

/* --------------------------------- Carga ---------------------------------- */

onMounted(async () => {
  try {
    [services.value, workPoints.value, staff.value] = await Promise.all([
      listServiceOptions(),
      listWorkPoints(branchId.value),
      listStaffOptions(auth.profile?.branchId ?? null),
    ]);
    const links = await listUserWorkPoints();
    const mine = links.find((l) => l.userId === auth.profile?.id);
    assignedPoint.value = mine ? workPoints.value.find((w) => w.id === mine.workPointId) ?? null : null;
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

/* ------------------------------ 1. Registrar ------------------------------- */

async function register(): Promise<void> {
  if (!form.name.trim() || !form.phone.trim() || !form.plate.trim()) {
    error.value = 'Nombre, celular y placa son obligatorios.';
    return;
  }
  if (!form.serviceId) {
    error.value = 'Selecciona el servicio contratado.';
    return;
  }
  if (!branchId.value) {
    error.value = 'No hay sede asociada. Pide al administrador que asigne un punto de trabajo.';
    return;
  }

  const valuableItems = hasValuables.value ? valuables.value.filter((v) => v.file) : [];
  const vehicleItems = vehicleMedia.value.filter((v) => v.file);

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
      workPointId: pointId.value,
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
  }, 'Vehiculo registrado · pendiente por recibir');

  if (ok !== undefined) resetForm();
}

/* -------------------------------- 2. Recibir ------------------------------- */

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
  receivedAt: string;
  signed: boolean;
}
const receipt = ref<Receipt | null>(null);
const receiving = ref<DemoOrder | null>(null);
const registerOpen = ref(true);

const receivers = computed(() =>
  staff.value
    .filter((s) => s.id !== auth.profile?.id)
    .map((s) => ({ id: s.id, label: `${s.name} ${s.lastName} · ${s.role}` })),
);

function receiverName(order: DemoOrder): string {
  if (!order.receivedBy || order.receivedBy === auth.profile?.id) return auth.displayName || 'Yo';
  const person = dataset.value.users.find((u) => u.id === order.receivedBy);
  return person ? `${person.name} ${person.lastName}`.trim() : 'Otra persona';
}

async function confirmReceive(payload: { signature: string | null; receivedBy: string | null }): Promise<void> {
  const order = receiving.value;
  if (!order) return;

  const ok = await run(async () => {
    if (payload.signature) await saveSignature(order.id, payload.signature);
    await setOrderReceivedBy(order.id, payload.receivedBy);
    await setOrderStatus(order.id, 'IN_PROGRESS');
  }, 'Vehiculo recibido');

  receiving.value = null;
  if (ok === undefined) return;

  const user = dataset.value.users.find((u) => u.id === order.userId);
  const firstItem = order.items[0];
  const service = firstItem ? services.value.find((s) => s.id === firstItem.serviceId) : null;
  receipt.value = {
    orderNumber: order.orderNumber,
    orderId: order.id,
    client: user ? `${user.name} ${user.lastName}`.trim() : '—',
    phone: user?.phone ?? '—',
    plate: plateOf(order.id),
    service: service?.name ?? '—',
    total: order.total,
    workPoint: assignedPoint.value?.name ?? branchName.value,
    receiver: receiverName({ ...order, receivedBy: payload.receivedBy }),
    receivedAt: new Date().toISOString(),
    signed: Boolean(payload.signature),
  };
}

/* ------------------------------- Listados --------------------------------- */

function inScope(order: DemoOrder): boolean {
  if (pointId.value) return order.workPointId === pointId.value;
  return !branchId.value || order.branchId === branchId.value;
}

const pendingList = computed(() =>
  dataset.value.orders
    .filter((o) => o.status === 'PENDING' && inScope(o))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 30),
);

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
</script>

<template>
  <section class="stack">
    <header class="role-head">
      <div>
        <p class="role-head__eyebrow">Banco</p>
        <h1>Recepcion de vehiculos</h1>
        <p class="role-head__sub">
          {{ assignedPoint?.name ?? branchName }} ·
          {{ assignedPoint ? 'tu punto asignado' : 'sin punto asignado' }}
        </p>
      </div>
      <div class="role-head__stat">
        <strong>{{ pendingList.length }}</strong>
        <span>por recibir</span>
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
        <div><dt>Punto</dt><dd>{{ receipt.workPoint }}</dd></div>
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
        <h2>Registrar ingreso</h2>
        <button type="button" class="btn btn--tiny" @click="registerOpen = !registerOpen">
          {{ registerOpen ? 'Ocultar' : 'Nuevo ingreso' }}
        </button>
      </header>

      <template v-if="registerOpen">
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
        <div class="media-list">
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
          <button type="button" class="btn btn--tiny" @click="addVehicleMedia">+ Añadir evidencia</button>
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

        <div class="actions">
          <button type="button" class="btn btn--primary" :disabled="busy || !store.live" @click="register">
            {{ busy ? 'Procesando...' : 'Registrar vehiculo' }}
          </button>
        </div>
      </template>
    </article>

    <article class="card">
      <header class="card__head">
        <h2>Pendientes por recibir</h2>
        <span class="card__hint">Pulsa Recibir para firmar</span>
      </header>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Orden</th>
              <th>Cliente</th>
              <th>Vehiculo</th>
              <th>Registrada</th>
              <th>Accion</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="o in pendingList" :key="o.id">
              <td class="mono">{{ o.orderNumber }}</td>
              <td>{{ clientOf(o.id) }}</td>
              <td class="mono">{{ plateOf(o.id) }}</td>
              <td :title="dateTime(o.createdAt)">{{ dateTime(o.createdAt) }}</td>
              <td>
                <button
                  type="button"
                  class="btn btn--tiny btn--primary"
                  :disabled="busy || !store.live"
                  @click="receiving = o"
                >
                  Recibir
                </button>
              </td>
            </tr>
          </tbody>
        </table>
        <p v-if="pendingList.length === 0" class="empty">No hay vehiculos pendientes por recibir.</p>
      </div>
    </article>

    <article class="card">
      <header class="card__head">
        <h2>Vehiculos recibidos</h2>
        <span class="card__hint">En operacion en tu punto</span>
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
              <td>{{ receiverName(o) }}</td>
              <td :title="dateTime(o.createdAt)">{{ dateTime(o.createdAt) }}</td>
            </tr>
          </tbody>
        </table>
        <p v-if="receivedList.length === 0" class="empty">Aun no hay vehiculos recibidos.</p>
      </div>
    </article>

    <button type="button" class="btn" @click="clear">Limpiar mensajes</button>

    <SignatureModal
      v-if="receiving"
      :me-id="auth.profile?.id ?? null"
      :me-label="auth.displayName"
      :receivers="receivers"
      title="Recibir vehiculo"
      :subtitle="receiving ? `${plateOf(receiving.id)} · firma del cliente` : ''"
      @confirm="confirmReceive"
      @cancel="receiving = null"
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
