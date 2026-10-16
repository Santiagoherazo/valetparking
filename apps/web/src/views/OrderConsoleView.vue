<script setup lang="ts">
/**
 * Consola de ordenes: crear, iniciar, completar servicios y completar/cancelar.
 *
 * Lee las listas del dataset cargado (respeta RLS) y escribe con operations.ts;
 * tras cada accion el store recarga el dataset.
 */

import { computed, reactive, ref } from 'vue';
import { storeToRefs } from 'pinia';
import type { OrderSource } from '@valetparking/shared';
import Icon from '@/components/Icon.vue';
import PlateTag from '@/components/PlateTag.vue';
import StatusBadge from '@/components/StatusBadge.vue';
import UiButton from '@/components/ui/Button.vue';
import Card from '@/components/ui/Card.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import SearchSelect from '@/components/SearchSelect.vue';
import StatTile from '@/components/ui/StatTile.vue';
import StatRail from '@/components/ui/StatRail.vue';
import BottomSheet from '@/components/ui/BottomSheet.vue';
import CarTop from '@/components/CarTop.vue';
import { useDataStore } from '@/stores/data';
import { useAuthStore } from '@/stores/auth';
import { useOpsAction } from '@/composables/useOpsAction';
import {
  createOrder,
  setOrderItemStatus,
  setOrderStatus,
  revertOrder,
  correctVehiclePlate,
  type CreateOrderItemInput,
} from '@/core/operations';
import type { OrderStatus } from '@valetparking/shared';
import { dateTime, money } from '@/lib/format';
import { canCorrectPlate, canRevert, revertTier } from '@/lib/revert';
import { required, rule } from '@/lib/validation';

const store = useDataStore();
const auth = useAuthStore();
const { dataset, branches, activeBranch } = storeToRefs(store);
const { busy, error, notice, invalidKeys, validate, reject, run } = useOpsAction();

const live = store.live;

interface FormItem {
  service_id: string;
  quantity: number;
  unitPrice: number;
}

const form = reactive({
  branchId: '',
  userId: '',
  vehicleId: '',
  source: 'WALK_IN' as OrderSource,
  items: [{ service_id: '', quantity: 1, unitPrice: 0 }] as FormItem[],
});

if (!form.branchId) {
  form.branchId = auth.profile?.branchId ?? activeBranch.value?.id ?? branches.value[0]?.id ?? '';
}

const clients = computed(() =>
  dataset.value.customers
    .filter((c) => c.status === 'ACTIVE')
    .sort((a, b) => `${a.name} ${a.lastName}`.localeCompare(`${b.name} ${b.lastName}`)),
);

const clientVehicles = computed(() =>
  dataset.value.vehicles.filter((v) => v.userId === form.userId && v.status === 'ACTIVE'),
);

const activeServices = computed(() => dataset.value.services.filter((s) => s.isActive));

const clientOptions = computed(() =>
  clients.value.map((c) => ({
    value: c.id,
    label: `${c.name} ${c.lastName ?? ''}`.trim(),
    hint: c.phone ?? undefined,
  })),
);

const vehicleOptions = computed(() =>
  clientVehicles.value.map((v) => ({
    value: v.id,
    label: v.plate,
    hint: `${v.brand ?? ''} ${v.model ?? ''}`.trim() || undefined,
  })),
);

const itemsTotal = computed(() =>
  form.items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0),
);

function addItem(): void {
  form.items.push({ service_id: '', quantity: 1, unitPrice: 0 });
}

function removeItem(index: number): void {
  form.items.splice(index, 1);
  if (form.items.length === 0) addItem();
}

function itemInvalid(index: number): boolean {
  const keys = invalidKeys.value;
  return keys.includes(`item.${index}`) || keys.includes(`qty.${index}`) || keys.includes(`price.${index}`);
}

function onServiceChange(item: FormItem): void {
  const service = dataset.value.services.find((s) => s.id === item.service_id);
  if (service) item.unitPrice = service.price;
}

async function submit(): Promise<void> {
  // Cada fila de servicios se comprueba por su cuenta, asi el mensaje apunta a
  // la fila concreta y no se puede guardar una orden sin servicios ni con una
  // cantidad invalida.
  const valid = validate([
    required('branchId', 'Sede', form.branchId),
    required('userId', 'Cliente', form.userId),
    required('vehicleId', 'Vehiculo', form.vehicleId),
    rule('items', 'Servicios', form.items.length > 0, 'Agrega al menos un servicio a la orden.'),
    ...form.items.map((item, index) =>
      required(`item.${index}`, `Servicio de la fila ${index + 1}`, item.service_id),
    ),
    ...form.items.map((item, index) =>
      rule(
        `qty.${index}`,
        `Cantidad de la fila ${index + 1}`,
        Number.isFinite(Number(item.quantity)) && Number(item.quantity) >= 1,
        `La cantidad de la fila ${index + 1} debe ser al menos 1.`,
      ),
    ),
    ...form.items.map((item, index) =>
      rule(
        `price.${index}`,
        `Precio de la fila ${index + 1}`,
        Number.isFinite(Number(item.unitPrice)) && Number(item.unitPrice) >= 0,
        `El precio de la fila ${index + 1} no puede ser negativo.`,
      ),
    ),
  ]);
  if (!valid) return;

  // Todas las filas tienen servicio por la validacion de arriba, asi que aqui
  // no se descarta nada en silencio.
  const items: CreateOrderItemInput[] = form.items.map((item) => ({
    serviceId: item.service_id,
    quantity: item.quantity,
    unitPrice: item.unitPrice,
  }));
  const created = await run(
    () =>
      createOrder({
        branchId: form.branchId,
        userId: form.userId,
        vehicleId: form.vehicleId,
        source: form.source,
        items,
      }),
    'Orden creada',
  );
  if (created) {
    showForm.value = false;
    form.userId = '';
    form.vehicleId = '';
    form.items = [{ service_id: '', quantity: 1, unitPrice: 0 }];
  }
}

const recentOrders = computed(() =>
  [...dataset.value.orders].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
);

const showForm = ref(false);
const query = ref('');
const statusFilter = ref<'ALL' | 'PENDING' | 'IN_PROGRESS'>('ALL');
const statusPills = [
  { value: 'ALL', label: 'Todas' },
  { value: 'PENDING', label: 'En cola' },
  { value: 'IN_PROGRESS', label: 'En progreso' },
] as const;

const openIds = ref<Record<string, boolean>>({});
function toggleOpen(id: string): void {
  openIds.value = { ...openIds.value, [id]: !openIds.value[id] };
}
const orderLimit = ref(25);
const filteredOrders = computed(() => {
  const q = query.value.trim().toLowerCase();
  return recentOrders.value.filter((o) => {
    if (statusFilter.value !== 'ALL' && o.status !== statusFilter.value) return false;
    if (!q) return true;
    const plate = dataset.value.vehicles.find((v) => v.id === o.vehicleId)?.plate ?? '';
    const c = dataset.value.customers.find((x) => x.id === o.userId);
    return `${plate} ${o.orderNumber} ${c?.name ?? ''} ${c?.lastName ?? ''}`.toLowerCase().includes(q);
  });
});
const visibleOrders = computed(() => filteredOrders.value.slice(0, orderLimit.value));

const vehicleOf = (id: string) => dataset.value.vehicles.find((v) => v.id === id);

const customerOf = (id: string) => dataset.value.customers.find((c) => c.id === id);
const serviceOf = (id: string) => dataset.value.services.find((s) => s.id === id);

function approvedPaid(orderId: string): number {
  return dataset.value.payments
    .filter((p) => p.orderId === orderId && p.status === 'APPROVED')
    .reduce((sum, p) => sum + (p.amount - p.refundedAmount), 0);
}

function hasInspection(orderId: string, type: 'ENTRY' | 'EXIT'): boolean {
  return dataset.value.inspections.some((i) => i.orderId === orderId && i.inspectionType === type);
}

function canComplete(order: { id: string; total: number; items: { status: string }[] }): boolean {
  const itemsDone = order.items.every((i) => i.status === 'COMPLETED');
  return itemsDone && approvedPaid(order.id) >= order.total && hasInspection(order.id, 'EXIT');
}

function parkingStatusOf(orderId: string): string | null {
  return dataset.value.parkingOperations.find((p) => p.orderId === orderId)?.status ?? null;
}

function tierOf(order: { id: string; status: OrderStatus }) {
  return revertTier({
    orderStatus: order.status,
    parkingStatus: parkingStatusOf(order.id),
    approvedPaid: approvedPaid(order.id),
  });
}

function canAnnull(order: { id: string; status: OrderStatus }): boolean {
  return canRevert(auth.role, tierOf(order));
}

function canFixPlate(order: { id: string; status: OrderStatus }): boolean {
  return canCorrectPlate(auth.role, tierOf(order));
}

async function startOrder(id: string): Promise<void> {
  await run(() => setOrderStatus(id, 'IN_PROGRESS'), 'Orden en progreso', {
    action: 'order.start',
    module: 'orders',
    entityType: 'order',
    entityId: id,
    kind: 'user_action',
    status: 'success',
  });
}

async function completeItem(itemId: string): Promise<void> {
  await run(() => setOrderItemStatus(itemId, 'COMPLETED'), 'Servicio completado', {
    action: 'order.item_complete',
    module: 'orders',
    entityType: 'order_item',
    entityId: itemId,
    kind: 'user_action',
    status: 'success',
  });
}

async function completeOrder(id: string): Promise<void> {
  await run(() => setOrderStatus(id, 'COMPLETED'), 'Orden completada', {
    action: 'order.complete',
    module: 'orders',
    entityType: 'order',
    entityId: id,
    kind: 'user_action',
    status: 'success',
  });
}

const cancelTarget = ref<string | null>(null);
const cancelReason = ref('');
const cancelOpen = computed({
  get: () => cancelTarget.value !== null,
  set: (v: boolean) => {
    if (!v) cancelTarget.value = null;
  },
});
const QUICK_REASONS = [
  'Cancelada por el operador',
  'El cliente desistió',
  'Vehículo no se presentó',
  'Error al crear la orden',
];

function cancelOrder(id: string): void {
  cancelReason.value = '';
  cancelTarget.value = id;
}

async function confirmCancel(): Promise<void> {
  const id = cancelTarget.value;
  const reason = cancelReason.value.trim();
  // Cancelar sin motivo dejaba el historial con un registro vacio.
  if (!id) return;
  if (!reason) {
    reject('Escribe el motivo de la anulación.');
    return;
  }
  cancelTarget.value = null;
  await run(() => revertOrder(id, reason), 'Orden anulada', {
    action: 'order.revert',
    module: 'orders',
    entityType: 'order',
    entityId: id,
    detail: { reason },
    kind: 'user_action',
    status: 'success',
  });
}

const plateTarget = ref<string | null>(null);
const plateValue = ref('');
const plateOpen = computed({
  get: () => plateTarget.value !== null,
  set: (v: boolean) => {
    if (!v) plateTarget.value = null;
  },
});
const plateCurrent = computed(() => {
  const id = plateTarget.value;
  if (!id) return '';
  const order = dataset.value.orders.find((o) => o.id === id);
  return vehicleOf(order?.vehicleId ?? '')?.plate ?? '';
});

function correctPlate(id: string): void {
  plateValue.value = '';
  plateTarget.value = id;
}

async function confirmPlate(): Promise<void> {
  const id = plateTarget.value;
  const plate = plateValue.value.trim();
  if (!id) return;
  if (plate.replace(/[\s.-]/g, '').length < 3) {
    reject('Escribe la placa correcta.');
    return;
  }
  plateTarget.value = null;
  await run(() => correctVehiclePlate(id, plate), 'Placa corregida', {
    action: 'order.correct_plate',
    module: 'orders',
    entityType: 'order',
    entityId: id,
    detail: { plate },
    kind: 'user_action',
    status: 'success',
  });
}
</script>

<template>
  <section class="stack">
    <Card tone="ink" :level="1" icon="clipboard-check" title="Consola de órdenes" hint="Arranque de servicios y cierre.">
      <template #actions>
        <UiButton variant="primary" size="sm" icon="plus" :disabled="!live" @click="showForm = true">Nueva orden</UiButton>
      </template>
      <div class="hero">
        <p class="hero__num">{{ recentOrders.filter((o) => o.status === 'PENDING' || o.status === 'IN_PROGRESS').length }}</p>
        <p class="hero__label">órdenes activas</p>
      </div>
      <StatRail>
        <StatTile
          label="En cola"
          :value="recentOrders.filter((o) => o.status === 'PENDING').length"
          icon="inbox"
          tone="warn"
        />
        <StatTile
          label="En progreso"
          :value="recentOrders.filter((o) => o.status === 'IN_PROGRESS').length"
          icon="timer"
          tone="accent"
        />
        <StatTile
          label="Listas para cerrar"
          :value="recentOrders.filter((o) => o.status === 'IN_PROGRESS' && canComplete(o)).length"
          icon="circle-check"
          tone="good"
        />
        <StatTile
          label="Cobrado en la cola"
          :value="money(recentOrders.reduce((sum, o) => sum + approvedPaid(o.id), 0))"
          icon="circle-dollar"
        />
      </StatRail>
    </Card>

    <p v-if="!live" class="banner banner--info">
      <Icon name="info" :size="14" />
      Las acciones operativas requieren el modo live (Supabase configurado).
    </p>
    <p v-if="error" class="banner banner--error" role="alert">
      <Icon name="circle-alert" :size="14" />
      {{ error }}
    </p>
    <p v-else-if="notice" class="banner banner--ok" role="status">
      <Icon name="circle-check" :size="14" />
      {{ notice }}
    </p>

    <div class="filters">
      <input v-model="query" class="input filters__search" type="search" placeholder="Buscar placa, orden o cliente…" aria-label="Buscar órdenes" />
      <div class="pills" role="group" aria-label="Filtrar por estado">
        <button
          v-for="p in statusPills"
          :key="p.value"
          type="button"
          class="pill"
          :class="{ 'pill--on': statusFilter === p.value }"
          @click="statusFilter = p.value"
        >
          {{ p.label }}
        </button>
      </div>
    </div>

    <div class="list">
      <p class="list__count">{{ filteredOrders.length }} de {{ recentOrders.length }} órdenes</p>
      <ul v-if="filteredOrders.length" class="job-list">
          <li v-for="order in visibleOrders" :key="order.id" class="job">
            <div class="job__top">
              <div class="job__ident">
                <PlateTag
                  class="job__plate"
                  size="lg"
                  :plate="vehicleOf(order.vehicleId)?.plate ?? '—'"
                />
                <p class="job__order">
                  <span class="mono">{{ order.orderNumber }}</span> ·
                  {{ customerOf(order.userId)?.name }} {{ customerOf(order.userId)?.lastName }}
                </p>
              </div>
              <div class="job__side">
                <CarTop class="job__car" />
                <StatusBadge :status="order.status" />
              </div>
            </div>

            <button type="button" class="job__toggle" :aria-expanded="Boolean(openIds[order.id])" @click="toggleOpen(order.id)">
              <span>{{ money(order.total) }} · {{ order.items.length }} servicio{{ order.items.length === 1 ? '' : 's' }} · pagado {{ money(approvedPaid(order.id)) }}</span>
              <Icon :name="openIds[order.id] ? 'chevron-up' : 'chevron-down'" :size="16" />
            </button>

            <ul v-show="openIds[order.id]" class="svc-list">
              <li v-for="item in order.items" :key="item.id" class="svc">
                <span class="svc__code">{{ serviceOf(item.serviceId)?.code }}</span>
                <span :class="['svc__state', item.status === 'COMPLETED' ? 'svc__state--ok' : '']">
                  <Icon :name="item.status === 'COMPLETED' ? 'circle-check' : 'clock'" :size="12" />
                  {{ item.status }}
                </span>
                <UiButton
                  v-if="order.status === 'IN_PROGRESS' && item.status !== 'COMPLETED'"
                  variant="outline"
                  size="xs"
                  icon="check"
                  :disabled="busy || !live"
                  @click="completeItem(item.id)"
                >
                  Completar
                </UiButton>
              </li>
            </ul>

            <dl v-show="openIds[order.id]" class="facts">
              <div class="facts__item">
                <dt class="facts__label">Total</dt>
                <dd class="facts__value">{{ money(order.total) }}</dd>
              </div>
              <div class="facts__item">
                <dt class="facts__label">Pagado</dt>
                <dd class="facts__value">{{ money(approvedPaid(order.id)) }}</dd>
              </div>
              <div class="facts__item">
                <dt class="facts__label">Creada</dt>
                <dd class="facts__value" :title="dateTime(order.createdAt)">
                  {{ order.createdAt.slice(0, 16).replace('T', ' ') }}
                </dd>
              </div>
            </dl>

            <p v-if="order.status === 'IN_PROGRESS' && !canComplete(order)" class="job__note">
              <Icon name="info" :size="13" />
              Requiere servicios completados, pago total e inspección EXIT
            </p>

            <div class="job__actions">
              <UiButton
                v-if="order.status === 'PENDING'"
                class="tap"
                variant="primary"
                size="lg" full-width
                icon="play"
                :disabled="busy || !live"
                @click="startOrder(order.id)"
              >
                Iniciar
              </UiButton>
              <UiButton
                v-else-if="order.status === 'IN_PROGRESS'"
                class="tap"
                variant="primary"
                size="lg" full-width
                icon="circle-check"
                :disabled="busy || !live || !canComplete(order)"
                :title="
                  canComplete(order)
                    ? ''
                    : 'Requiere servicios completados, pago total e inspección EXIT'
                "
                @click="completeOrder(order.id)"
              >
                Completar
              </UiButton>
              <UiButton
                v-if="canFixPlate(order)"
                variant="ghost"
                size="sm"
                icon="scan"
                :disabled="busy || !live"
                @click="correctPlate(order.id)"
              >
                Corregir placa
              </UiButton>
              <UiButton
                v-if="canAnnull(order)"
                variant="ghost"
                size="sm"
                icon="circle-x"
                :disabled="busy || !live"
                @click="cancelOrder(order.id)"
              >
                Anular
              </UiButton>
              <p v-else-if="!canFixPlate(order)" class="job__idle">Sin acción pendiente</p>
            </div>
          </li>
        </ul>
      <UiButton
        v-if="filteredOrders.length > orderLimit"
        variant="outline"
        full-width
        @click="orderLimit += 25"
      >
        Ver más ({{ filteredOrders.length - orderLimit }} restantes)
      </UiButton>
      <EmptyState
        v-if="!filteredOrders.length"
        :title="recentOrders.length ? 'Ninguna orden coincide.' : 'Sin órdenes todavía.'"
        :hint="recentOrders.length ? 'Prueba con otra búsqueda o filtro.' : 'Crea la primera orden con el botón Nueva orden.'"
        icon="inbox"
        tone="info"
      />
    </div>


    <BottomSheet v-model="cancelOpen" title="Anular orden">
      <p class="cancel__hint">Elige o escribe el motivo. La operación se anula pero no se borra: queda en el historial y la auditoría.</p>
      <div class="cancel__chips">
        <button
          v-for="r in QUICK_REASONS"
          :key="r"
          type="button"
          class="pill"
          :class="{ 'pill--on': cancelReason === r }"
          @click="cancelReason = r"
        >
          {{ r }}
        </button>
      </div>
      <textarea v-model="cancelReason" class="input" rows="3" placeholder="Motivo de la anulación" aria-label="Motivo de la anulación" />
      <template #footer>
        <UiButton variant="danger" size="lg" full-width icon="circle-x" :disabled="busy || !cancelReason.trim()" @click="confirmCancel">
          Confirmar anulación
        </UiButton>
      </template>
    </BottomSheet>

    <BottomSheet v-model="plateOpen" title="Corregir placa">
      <p class="cancel__hint">
        Corrige la placa del vehículo mal registrado. Disponible mientras la operación no haya avanzado.
      </p>
      <p v-if="plateCurrent" class="cancel__hint">Actual: <strong>{{ plateCurrent }}</strong></p>
      <input
        v-model="plateValue"
        class="input"
        placeholder="Placa correcta"
        aria-label="Placa correcta"
        @keyup.enter="confirmPlate"
      />
      <template #footer>
        <UiButton variant="primary" size="lg" full-width icon="scan" :disabled="busy || plateValue.trim().length < 3" @click="confirmPlate">
          Guardar placa
        </UiButton>
      </template>
    </BottomSheet>

    <BottomSheet v-model="showForm" title="Nueva orden">
      <form class="form" novalidate @submit.prevent="submit">
          <div class="form-grid">
            <label class="field" :class="{ 'field--invalid': invalidKeys.includes('branchId') }">
              <span class="field__label">Sede</span>
              <select v-model="form.branchId" class="input" :disabled="!!auth.profile?.branchId">
                <option v-for="b in branches" :key="b.id" :value="b.id">{{ b.name }}</option>
              </select>
            </label>

            <label class="field" :class="{ 'field--invalid': invalidKeys.includes('userId') }">
              <span class="field__label">Cliente</span>
              <SearchSelect
                v-model="form.userId"
                :options="clientOptions"
                placeholder="Buscar cliente…"
                aria-label="Cliente"
                @change="form.vehicleId = ''"
              />
            </label>

            <label class="field" :class="{ 'field--invalid': invalidKeys.includes('vehicleId') }">
              <span class="field__label">Vehículo</span>
              <SearchSelect
                v-model="form.vehicleId"
                :options="vehicleOptions"
                :disabled="!form.userId"
                :placeholder="form.userId ? 'Buscar vehículo…' : 'Elige un cliente'"
                aria-label="Vehículo"
              />
            </label>

            <label class="field">
              <span class="field__label">Origen</span>
              <select v-model="form.source" class="input">
                <option value="WALK_IN">WALK_IN</option>
                <option value="APP">APP</option>
                <option value="WEB">WEB</option>
                <option value="PHONE">PHONE</option>
              </select>
            </label>
          </div>

          <div
            class="items"
            :class="{ 'field--invalid': invalidKeys.includes('items') }"
          >
            <div class="items__head">
              <p class="field__label">Servicios</p>
              <UiButton variant="outline" size="sm" icon="plus" @click="addItem">
                Agregar servicio
              </UiButton>
            </div>
            <div
              v-for="(item, index) in form.items"
              :key="index"
              class="item-card"
              :class="{ 'field--invalid': itemInvalid(index) }"
            >
              <div class="form-grid">
                <label class="field">
                  <span class="field__label">Servicio</span>
                  <select v-model="item.service_id" class="input" @change="onServiceChange(item)">
                    <option value="" disabled>Selecciona servicio</option>
                    <option v-for="s in activeServices" :key="s.id" :value="s.id">
                      {{ s.name }} ({{ s.code }})
                    </option>
                  </select>
                </label>
                <label class="field">
                  <span class="field__label">Cantidad</span>
                  <input v-model.number="item.quantity" class="input" type="number" min="1" />
                </label>
                <label class="field">
                  <span class="field__label">Precio unitario</span>
                  <input
                    v-model.number="item.unitPrice"
                    class="input"
                    type="number"
                    min="0"
                    step="100"
                  />
                </label>
                <div class="field field--action">
                  <span class="field__label">&nbsp;</span>
                  <UiButton
                    variant="ghost"
                    size="sm"
                    icon="trash"
                    aria-label="Quitar servicio"
                    @click="removeItem(index)"
                  />
                </div>
              </div>
            </div>
          </div>
        </form>
      <template #footer>
        <UiButton variant="primary" size="lg" icon="receipt" full-width :loading="busy" :disabled="!live" @click="submit">
          {{ busy ? 'Guardando...' : `Crear orden · ${money(itemsTotal)}` }}
        </UiButton>
      </template>
    </BottomSheet>
  </section>
</template>

<style scoped>
.stack {
  display: flex;
  flex-direction: column;
  gap: 0.9rem;
}

.stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(152px, 1fr));
  gap: 0.7rem;
}

/* El icono va dentro del banner, no antes del texto: el mensaje se lee igual. */
.banner {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  border-radius: var(--radius-lg);
  border-color: transparent;
  padding: 0.75rem 1rem;
}

:root[data-theme='dark'] .banner--error,
:root[data-theme='dark'] .banner--ok,
:root[data-theme='dark'] .banner--info,
:root[data-theme='dark'] .banner--warn {
  border-color: var(--border);
}

.hint-note {
  font-size: 0.78rem;
  color: var(--muted);
}

/* Fila "suave": relleno gris sobre la tarjeta blanca, sin borde duro. */
.facts__label,
.task__label {
  font-size: 0.66rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
}

/* Objetivo tactil de campo: la accion que desbloquea el flujo se opera con el pulgar. */
.tap {
  min-height: var(--tap);
  min-width: var(--tap);
}

@media (max-width: 600px) {
  .stats {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0.6rem;
  }
}

.items {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}

.items__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.6rem;
  flex-wrap: wrap;
}

.field--action {
  justify-content: flex-end;
}

/* ------------------------------- Fila de trabajo ------------------------------ */

.job-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
}

.job {
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
  padding: 0.9rem 1rem;
  border: 1px solid transparent;
  border-radius: var(--radius-lg);
  background: var(--surface-2);
}

:root[data-theme='dark'] .job {
  border-color: var(--border);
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

.job__plate {
  display: inline-block;
}

.job__order {
  margin-top: 0.4rem;
  font-size: 0.8rem;
  color: var(--text-2);
}

.svc-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}

.svc {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  padding: 0.3rem 0.7rem;
  background: var(--surface);
  border: 1px solid transparent;
  border-radius: var(--radius-pill);
}

:root[data-theme='dark'] .svc {
  border-color: var(--border);
}

.svc__code {
  font-family: var(--mono);
  font-size: 0.72rem;
  color: var(--text);
}

.svc__state {
  display: inline-flex;
  align-items: center;
  gap: 0.18rem;
  font-size: 0.68rem;
  color: var(--muted);
}

.svc__state--ok {
  color: var(--good);
}

.facts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(92px, 1fr));
  gap: 0.6rem;
  margin: 0;
}

.facts__item {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
  min-width: 0;
}

.facts__value {
  margin: 0;
  font-family: var(--mono);
  font-size: 0.84rem;
  color: var(--text);
}

.job__note {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.76rem;
  color: var(--warn);
}

.job__idle {
  font-size: 0.8rem;
  color: var(--muted);
}

.job__actions {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
}

@media (max-width: 640px) {
  .job__actions > * {
    flex: 1 1 100%;
  }
}

@media (min-width: 48rem) {
  .job__actions {
    justify-content: flex-end;
  }
}
/* ------------------------- Consola movil: hero, filtros, FAB ------------------------- */

.hero {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.1rem 0.6rem;
}

.hero__num {
  max-width: 100%;
  font-size: clamp(1.9rem, 10vw, 2.6rem) !important;
}

.hero__num {
  font-size: 2.6rem;
  font-weight: 800;
  line-height: 1;
  letter-spacing: -0.03em;
  font-variant-numeric: tabular-nums;
  color: var(--on-ink);
}

.hero__label {
  font-size: 0.85rem;
  color: var(--on-ink-muted);
}

.filters {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}

.filters__search {
  width: 100%;
  border-radius: var(--radius-pill);
  min-height: var(--tap);
}

.pills {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(6.4rem, 1fr));
  gap: 0.4rem;
  overflow: visible;
}

.pills::-webkit-scrollbar {
  display: none;
}

.pill {
  flex: none;
  min-height: var(--tap);
  padding: 0 1rem;
  border: 1px solid transparent;
  border-radius: var(--radius-pill);
  background: var(--surface);
  box-shadow: var(--shadow-soft);
  color: var(--text-2);
  font: inherit;
  font-size: 0.82rem;
  font-weight: 700;
  cursor: pointer;
}

:root[data-theme='dark'] .pill {
  border-color: var(--border);
}

.pill--on {
  background: var(--ink);
  color: var(--on-ink);
}

.list {
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
  padding-bottom: calc(var(--bottom-nav-h) + var(--bottom-nav-gap) * 2 + var(--safe-bottom) + 4.5rem);
}

.list__count {
  font-size: 0.74rem;
  color: var(--muted);
}




.job__side {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 0.4rem;
  flex: none;
}

.job__car {
  width: 22px;
  height: auto;
}

@media (min-width: 700px) {
  .list {
    padding-bottom: 5rem;
  }
}

.job__toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.6rem;
  width: 100%;
  min-height: var(--tap);
  padding: 0 0.85rem;
  border: 0;
  border-radius: var(--radius-md);
  background: var(--surface-2);
  color: var(--text-2);
  font: inherit;
  font-size: 0.84rem;
  font-weight: 600;
  cursor: pointer;
  text-align: left;
}

.cancel__hint {
  margin: 0 0 0.8rem;
  color: var(--muted);
  font-size: 0.88rem;
}

.cancel__chips {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  margin-bottom: 0.8rem;
}

.cancel__chips .pill {
  white-space: normal;
  text-align: left;
}
</style>
