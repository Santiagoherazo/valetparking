<script setup lang="ts">
/**
 * Consola de ordenes: crear, iniciar, completar servicios y completar/cancelar.
 *
 * Lee las listas del dataset cargado (respeta RLS) y escribe con operations.ts;
 * tras cada accion el store recarga el dataset.
 */

import { computed, reactive } from 'vue';
import { storeToRefs } from 'pinia';
import type { OrderSource } from '@valetparking/shared';
import Icon from '@/components/Icon.vue';
import StatusBadge from '@/components/StatusBadge.vue';
import UiButton from '@/components/ui/Button.vue';
import Card from '@/components/ui/Card.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import SearchSelect from '@/components/SearchSelect.vue';
import StatTile from '@/components/ui/StatTile.vue';
import { useDataStore } from '@/stores/data';
import { useAuthStore } from '@/stores/auth';
import { useOpsAction } from '@/composables/useOpsAction';
import {
  createOrder,
  setOrderItemStatus,
  setOrderStatus,
  type CreateOrderItemInput,
} from '@/core/operations';
import { dateTime, money } from '@/lib/format';
import { required, rule } from '@/lib/validation';

const store = useDataStore();
const auth = useAuthStore();
const { dataset, branches, activeBranch } = storeToRefs(store);
const { busy, error, notice, invalidKeys, validate, reject, run, clear } = useOpsAction();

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
    form.userId = '';
    form.vehicleId = '';
    form.items = [{ service_id: '', quantity: 1, unitPrice: 0 }];
  }
}

const recentOrders = computed(() =>
  [...dataset.value.orders].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
);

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

async function startOrder(id: string): Promise<void> {
  await run(() => setOrderStatus(id, 'IN_PROGRESS'), 'Orden en progreso');
}

async function completeItem(itemId: string): Promise<void> {
  await run(() => setOrderItemStatus(itemId, 'COMPLETED'), 'Servicio completado');
}

async function completeOrder(id: string): Promise<void> {
  await run(() => setOrderStatus(id, 'COMPLETED'), 'Orden completada');
}

async function cancelOrder(id: string): Promise<void> {
  const reason = window.prompt('Motivo de cancelacion', 'Cancelada por el operador');
  // Cancelar sin motivo dejaba el historial con un registro vacio.
  if (reason === null) return;
  if (!reason.trim()) {
    reject('Escribe el motivo de la cancelación.');
    return;
  }
  await run(() => setOrderStatus(id, 'CANCELLED', reason.trim()), 'Orden cancelada');
}
</script>

<template>
  <section class="stack">
    <Card
      :level="1"
      icon="clipboard-check"
      title="Consola de órdenes"
      hint="Alta de órdenes, arranque de servicios y cierre."
    >
      <div class="stats">
        <StatTile
          label="En cola"
          :value="recentOrders.filter((o) => o.status === 'PENDING').length"
          icon="inbox"
          tone="warn"
          hint="Pendientes de iniciar"
        />
        <StatTile
          label="En progreso"
          :value="recentOrders.filter((o) => o.status === 'IN_PROGRESS').length"
          icon="timer"
          tone="accent"
          hint="Servicios en ejecución"
        />
        <StatTile
          label="Listas para cerrar"
          :value="recentOrders.filter((o) => o.status === 'IN_PROGRESS' && canComplete(o)).length"
          icon="circle-check"
          tone="good"
          hint="Servicios, pago e inspección EXIT"
        />
        <StatTile
          label="Cobrado en la cola"
          :value="money(recentOrders.reduce((sum, o) => sum + approvedPaid(o.id), 0))"
          icon="circle-dollar"
          hint="Pagos aprobados"
        />
      </div>
      <template #actions>
        <UiButton variant="ghost" size="sm" icon="x" @click="clear">Limpiar mensajes</UiButton>
      </template>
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

    <div class="grid grid-2">
      <Card icon="plus" title="Nueva orden" hint="El total se calcula solo (trigger)">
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

          <UiButton
            type="submit"
            variant="primary"
            size="lg"
            icon="receipt"
            :loading="busy"
            :disabled="!live"
          >
            {{ busy ? 'Guardando...' : `Crear orden · ${money(itemsTotal)}` }}
          </UiButton>
        </form>
      </Card>

      <Card icon="clipboard" title="Cola de órdenes" :hint="`${recentOrders.length} órdenes recientes`">
        <ul v-if="recentOrders.length" class="job-list">
          <li v-for="order in recentOrders" :key="order.id" class="job">
            <div class="job__top">
              <div class="job__ident">
                <p class="job__plate">
                  {{ dataset.vehicles.find((v) => v.id === order.vehicleId)?.plate ?? '—' }}
                </p>
                <p class="job__order">
                  <span class="mono">{{ order.orderNumber }}</span> ·
                  {{ customerOf(order.userId)?.name }} {{ customerOf(order.userId)?.lastName }}
                </p>
              </div>
              <StatusBadge :status="order.status" />
            </div>

            <ul class="svc-list">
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

            <dl class="facts">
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
                size="lg"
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
                size="lg"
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
                v-if="order.status === 'PENDING' || order.status === 'IN_PROGRESS'"
                variant="ghost"
                size="sm"
                icon="circle-x"
                :disabled="busy || !live"
                @click="cancelOrder(order.id)"
              >
                Cancelar
              </UiButton>
              <p v-else class="job__idle">Sin acción pendiente</p>
            </div>
          </li>
        </ul>

        <EmptyState
          v-else
          title="Sin órdenes todavía."
          hint="Registra la primera orden en el formulario para empezar a operarla."
          icon="inbox"
          tone="info"
        >
          <UiButton variant="primary" size="sm" icon="plus" :disabled="busy || !live" @click="submit">
            Crear orden
          </UiButton>
        </EmptyState>
      </Card>
    </div>
  </section>
</template>

<style scoped>
.stack {
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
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
  gap: 0.4rem;
}

.items {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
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
  gap: 0.55rem;
}

.job {
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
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

/* La placa es el dato que se compara con el papel: mono y con peso. */
.job__plate {
  display: inline-block;
  font-family: var(--mono);
  font-size: 1.1rem;
  font-weight: 700;
  letter-spacing: 0.06em;
  color: var(--text);
  background: var(--accent-soft);
  border: 1px solid var(--accent-line);
  border-radius: var(--radius-sm);
  padding: 0.08rem 0.45rem;
}

.job__order {
  margin-top: 0.25rem;
  font-size: 0.76rem;
  color: var(--text-2);
}

.svc-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}

.svc {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  padding: 0.2rem 0.4rem;
  background: var(--surface-3);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
}

.svc__code {
  font-family: var(--mono);
  font-size: 0.68rem;
  color: var(--text);
}

.svc__state {
  display: inline-flex;
  align-items: center;
  gap: 0.18rem;
  font-size: 0.64rem;
  color: var(--muted);
}

.svc__state--ok {
  color: var(--good);
}

.facts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(92px, 1fr));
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
  font-size: 0.63rem;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
}

.facts__value {
  margin: 0;
  font-family: var(--mono);
  font-size: 0.8rem;
  color: var(--text);
}

.job__note {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.7rem;
  color: var(--warn);
}

.job__idle {
  font-size: 0.76rem;
  color: var(--muted);
}

.job__actions {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
}

/* Objetivo tactil de campo: la accion que desbloquea el flujo se opera con el pulgar. */
.tap {
  min-height: 44px;
  min-width: 44px;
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
</style>
