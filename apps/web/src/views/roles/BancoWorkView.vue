<script setup lang="ts">
/**
 * Estacion de trabajo del BANCO: contacto con el cliente en el punto de trabajo.
 *
 * Flujo: tomar datos (nombre, celular, placa) -> inspeccion ENTRY obligatoria ->
 * emitir recibo de entrega -> la orden queda IN_PROGRESS lista para el VALET.
 *
 * Fuera de la ventana de recepcion del punto solo se entregan vehiculos, por lo
 * que el formulario de ingreso se bloquea.
 */

import { computed, onMounted, reactive, ref } from 'vue';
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
  listWorkPoints,
  setOrderStatus,
  type ServiceOption,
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

const form = reactive({
  phone: '',
  name: '',
  lastName: '',
  documentNumber: '',
  plate: '',
  brand: '',
  model: '',
  color: '',
  vehicleType: 'CAR' as VehicleType,
  serviceId: '',
  workPointId: '',
  mileage: '',
  fuelLevel: '',
  hasDamage: false,
  customerSigned: true,
  observations: '',
});

interface Receipt {
  orderNumber: string;
  orderId: string;
  client: string;
  phone: string;
  plate: string;
  service: string;
  total: number;
  workPoint: string;
  receivedAt: string;
  signed: boolean;
}
const receipt = ref<Receipt | null>(null);

const selectedService = computed(() => services.value.find((s) => s.id === form.serviceId) ?? null);
const selectedPoint = computed(
  () => workPoints.value.find((w) => w.id === form.workPointId) ?? null,
);
const intakeOpen = computed(() => selectedPoint.value?.acceptsIntake ?? true);

onMounted(async () => {
  try {
    [services.value, workPoints.value] = await Promise.all([
      listServiceOptions(),
      listWorkPoints(branchId.value),
    ]);
    const parking = services.value.find((s) => s.serviceType === 'PARKING');
    form.serviceId = (parking ?? services.value[0])?.id ?? '';
    form.workPointId = workPoints.value[0]?.id ?? '';
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  }
});

function resetForm(): void {
  form.phone = '';
  form.name = '';
  form.lastName = '';
  form.documentNumber = '';
  form.plate = '';
  form.brand = '';
  form.model = '';
  form.color = '';
  form.mileage = '';
  form.fuelLevel = '';
  form.hasDamage = false;
  form.observations = '';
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

function numOrNull(value: string): number | null {
  const parsed = Number(value);
  return value.trim() !== '' && Number.isFinite(parsed) ? parsed : null;
}

/** Recibe el vehiculo: cliente + vehiculo + orden + inspeccion ENTRY + IN_PROGRESS. */
async function receive(): Promise<void> {
  if (!form.phone.trim() || !form.name.trim() || !form.plate.trim()) {
    error.value = 'Nombre, celular y placa son obligatorios.';
    return;
  }
  if (!form.serviceId) {
    error.value = 'Selecciona el servicio contratado.';
    return;
  }
  if (!intakeOpen.value) {
    error.value = 'El punto esta fuera de horario de recepcion: solo se entregan vehiculos.';
    return;
  }

  const order = await run(async () => {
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
      source: 'WALK_IN',
      items: [{ serviceId: service.id, quantity: 1, unitPrice: service.price }],
    });

    await createInspection({
      orderId: created.id,
      vehicleId: vehicle.id,
      inspectionType: 'ENTRY',
      mileage: numOrNull(form.mileage),
      fuelLevel: numOrNull(form.fuelLevel),
      hasDamage: form.hasDamage,
      customerSigned: form.customerSigned,
      observations: form.observations || null,
      inspectedBy: auth.profile?.id ?? null,
    });

    await setOrderStatus(created.id, 'IN_PROGRESS');
    return { created, customer, vehicle, service, at: new Date().toISOString() };
  }, 'Vehiculo recibido e inspeccion registrada');

  if (!order) return;

  receipt.value = {
    orderNumber: order.created.orderNumber,
    orderId: order.created.id,
    client: `${order.customer.name} ${order.customer.lastName}`.trim(),
    phone: order.customer.phone ?? form.phone,
    plate: order.vehicle.plate,
    service: order.service.name,
    total: order.service.price,
    workPoint: selectedPoint.value?.name ?? 'Sin punto',
    receivedAt: order.at,
    signed: form.customerSigned,
  };
  resetForm();
}

/** Ordenes recibidas en el punto que aun estan activas. */
const received = computed(() =>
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
        <p class="role-head__sub">
          {{ branchName }} · registra cliente, inspecciona y entrega el recibo.
        </p>
      </div>
      <div class="role-head__stat">
        <strong>{{ received.length }}</strong>
        <span>en operacion</span>
      </div>
    </header>

    <p v-if="!store.live" class="banner banner--info">
      Las acciones operativas requieren el modo live (Supabase configurado).
    </p>
    <p v-if="error" class="banner banner--error">{{ error }}</p>
    <p v-else-if="notice" class="banner banner--ok">{{ notice }}</p>

    <p v-if="!intakeOpen" class="banner banner--warn">
      El punto seleccionado esta fuera del horario de recepcion. Solo se entregan vehiculos.
    </p>
    <p v-else-if="selectedPoint" class="banner banner--info">
      Recepcion abierta hasta las {{ selectedPoint.receiveEnd.slice(0, 5) }}.
    </p>

    <article v-if="!receipt" class="card">
      <header class="card__head">
        <h2>Nuevo ingreso</h2>
        <span class="card__hint">Datos del cliente y del vehiculo</span>
      </header>

      <div class="grid">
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
          <span>Nombre *</span>
          <input v-model="form.name" class="input" type="text" placeholder="Nombre" />
        </label>
        <label class="field">
          <span>Apellido</span>
          <input v-model="form.lastName" class="input" type="text" placeholder="Apellido" />
        </label>
        <label class="field">
          <span>Documento</span>
          <input v-model="form.documentNumber" class="input" type="text" placeholder="CC / NIT" />
        </label>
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
      </div>

      <h3 class="subhead">Inspeccion de entrada (obligatoria)</h3>
      <div class="grid">
        <label class="field">
          <span>Kilometraje</span>
          <input v-model="form.mileage" class="input" type="number" placeholder="45000" />
        </label>
        <label class="field">
          <span>Nivel de combustible (0-100)</span>
          <input v-model="form.fuelLevel" class="input" type="number" min="0" max="100" />
        </label>
        <label class="field field--check">
          <input v-model="form.hasDamage" type="checkbox" />
          <span>Presenta daños visibles</span>
        </label>
        <label class="field field--check">
          <input v-model="form.customerSigned" type="checkbox" />
          <span>Cliente firma conformidad</span>
        </label>
        <label class="field field--wide">
          <span>Observaciones</span>
          <input
            v-model="form.observations"
            class="input"
            type="text"
            placeholder="Rayon lateral, espejo, etc."
          />
        </label>
      </div>

      <div class="actions">
        <button
          type="button"
          class="btn btn--primary"
          :disabled="busy || !store.live || !intakeOpen"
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
            <tr v-for="o in received" :key="o.id">
              <td class="mono">{{ o.orderNumber }}</td>
              <td>{{ clientOf(o.id) }}</td>
              <td class="mono">{{ plateOf(o.id) }}</td>
              <td :title="dateTime(o.createdAt)">{{ dateTime(o.createdAt) }}</td>
            </tr>
          </tbody>
        </table>
        <p v-if="received.length === 0" class="empty">Aun no hay vehiculos recibidos.</p>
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
}

.field__row {
  display: flex;
  gap: 0.35rem;
}

.subhead {
  font-size: 0.8rem;
  color: var(--text-2);
  margin: 0.6rem 0 0.4rem;
}

.actions {
  display: flex;
  gap: 0.5rem;
  margin-top: 0.6rem;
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
