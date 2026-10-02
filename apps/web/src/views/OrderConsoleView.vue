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
import StatusBadge from '@/components/StatusBadge.vue';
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

const store = useDataStore();
const auth = useAuthStore();
const { dataset, branches, activeBranch } = storeToRefs(store);
const { busy, error, notice, run, clear } = useOpsAction();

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
  dataset.value.users
    .filter((u) => u.role === 'CUSTOMER' && u.status === 'ACTIVE')
    .sort((a, b) => `${a.name} ${a.lastName}`.localeCompare(`${b.name} ${b.lastName}`)),
);

const clientVehicles = computed(() =>
  dataset.value.vehicles.filter((v) => v.userId === form.userId && v.status === 'ACTIVE'),
);

const activeServices = computed(() => dataset.value.services.filter((s) => s.isActive));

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

function onServiceChange(item: FormItem): void {
  const service = dataset.value.services.find((s) => s.id === item.service_id);
  if (service) item.unitPrice = service.price;
}

async function submit(): Promise<void> {
  if (!form.branchId || !form.userId || !form.vehicleId) return;
  const items: CreateOrderItemInput[] = form.items
    .filter((item) => item.service_id)
    .map((item) => ({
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
  [...dataset.value.orders]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 40),
);

const customerOf = (id: string) => dataset.value.users.find((u) => u.id === id);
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
  if (reason === null) return;
  await run(() => setOrderStatus(id, 'CANCELLED', reason), 'Orden cancelada');
}
</script>

<template>
  <section class="stack">
    <p v-if="!live" class="banner banner--info">
      Las acciones operativas requieren el modo live (Supabase configurado).
    </p>

    <article class="card">
      <header class="card__head">
        <h2>Nueva orden</h2>
        <span class="card__hint">El total se calcula solo (trigger)</span>
      </header>

      <form class="form" @submit.prevent="submit">
        <div class="form-grid">
          <label class="field">
            <span class="field__label">Sede</span>
            <select v-model="form.branchId" class="input" :disabled="!!auth.profile?.branchId">
              <option v-for="b in branches" :key="b.id" :value="b.id">{{ b.name }}</option>
            </select>
          </label>

          <label class="field">
            <span class="field__label">Cliente</span>
            <select v-model="form.userId" class="input" required @change="form.vehicleId = ''">
              <option value="" disabled>Selecciona cliente</option>
              <option v-for="c in clients" :key="c.id" :value="c.id">
                {{ c.name }} {{ c.lastName }}
              </option>
            </select>
          </label>

          <label class="field">
            <span class="field__label">Vehiculo</span>
            <select v-model="form.vehicleId" class="input" required :disabled="!form.userId">
              <option value="" disabled>
                {{ form.userId ? 'Selecciona vehiculo' : 'Elige un cliente' }}
              </option>
              <option v-for="v in clientVehicles" :key="v.id" :value="v.id">
                {{ v.plate }} · {{ v.brand }} {{ v.model }}
              </option>
            </select>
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

        <div>
          <p class="field__label">Servicios</p>
          <div v-for="(item, index) in form.items" :key="index" class="item-card">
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
                <input v-model.number="item.unitPrice" class="input" type="number" min="0" step="100" />
              </label>
              <div class="field field--action">
                <span class="field__label">&nbsp;</span>
                <button type="button" class="btn btn--danger btn--tiny" @click="removeItem(index)">
                  Quitar
                </button>
              </div>
            </div>
          </div>
          <button type="button" class="btn btn--tiny" @click="addItem">+ Agregar servicio</button>
        </div>

        <div class="btn-row">
          <button type="submit" class="btn btn--primary" :disabled="busy || !live">
            {{ busy ? 'Guardando...' : `Crear orden · ${money(itemsTotal)}` }}
          </button>
          <button type="button" class="btn" @click="clear">Limpiar mensajes</button>
        </div>
      </form>

      <p v-if="error" class="banner banner--error" style="margin-top: 0.7rem">{{ error }}</p>
      <p v-else-if="notice" class="banner banner--ok" style="margin-top: 0.7rem">{{ notice }}</p>
    </article>

    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Orden</th>
            <th>Cliente</th>
            <th>Servicios</th>
            <th class="num">Total</th>
            <th class="num">Pagado</th>
            <th>Estado</th>
            <th>Creada</th>
            <th>Acciones</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="order in recentOrders" :key="order.id">
            <td class="mono">{{ order.orderNumber }}</td>
            <td>{{ customerOf(order.userId)?.name }} {{ customerOf(order.userId)?.lastName }}</td>
            <td>
              <div v-for="item in order.items" :key="item.id" class="svc">
                <span class="chip">{{ serviceOf(item.serviceId)?.code }}</span>
                <span :class="['svc__state', item.status === 'COMPLETED' ? 'svc__state--ok' : '']">
                  {{ item.status }}
                </span>
                <button
                  v-if="order.status === 'IN_PROGRESS' && item.status !== 'COMPLETED'"
                  type="button"
                  class="btn btn--tiny"
                  :disabled="busy || !live"
                  @click="completeItem(item.id)"
                >
                  Completar
                </button>
              </div>
            </td>
            <td class="num">{{ money(order.total) }}</td>
            <td class="num">{{ money(approvedPaid(order.id)) }}</td>
            <td><StatusBadge :status="order.status" /></td>
            <td :title="dateTime(order.createdAt)">{{ order.createdAt.slice(0, 16).replace('T', ' ') }}</td>
            <td>
              <div class="btn-row">
                <button
                  v-if="order.status === 'PENDING'"
                  type="button"
                  class="btn btn--tiny"
                  :disabled="busy || !live"
                  @click="startOrder(order.id)"
                >
                  Iniciar
                </button>
                <button
                  v-if="order.status === 'IN_PROGRESS'"
                  type="button"
                  class="btn btn--tiny btn--primary"
                  :disabled="busy || !live || !canComplete(order)"
                  :title="canComplete(order) ? '' : 'Requiere servicios completados, pago total e inspeccion EXIT'"
                  @click="completeOrder(order.id)"
                >
                  Completar
                </button>
                <button
                  v-if="order.status === 'PENDING' || order.status === 'IN_PROGRESS'"
                  type="button"
                  class="btn btn--tiny btn--danger"
                  :disabled="busy || !live"
                  @click="cancelOrder(order.id)"
                >
                  Cancelar
                </button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
      <p v-if="recentOrders.length === 0" class="empty">Sin ordenes todavia.</p>
    </div>
  </section>
</template>

<style scoped>
.stack {
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
}

.field--action {
  justify-content: flex-end;
}

.svc {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  margin: 0.1rem 0;
}

.svc__state {
  font-size: 0.64rem;
  color: var(--muted);
}

.svc__state--ok {
  color: var(--good);
}

.chip {
  display: inline-block;
  background: var(--surface-3);
  border: 1px solid var(--border);
  border-radius: 4px;
  padding: 0.02rem 0.3rem;
  font-size: 0.64rem;
  font-family: var(--mono);
  color: var(--text-2);
}
</style>
