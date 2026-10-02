<script setup lang="ts">
/**
 * Estacion de trabajo del BANCO: recibe el vehiculo en el punto de trabajo.
 *
 * Vista minima: ordenes pendientes de su sede; al recibir se registra la
 * inspeccion de ENTRADA y la orden pasa a IN_PROGRESS.
 */

import { computed } from 'vue';
import { storeToRefs } from 'pinia';
import { useAuthStore } from '@/stores/auth';
import { useDataStore } from '@/stores/data';
import { useOpsAction } from '@/composables/useOpsAction';
import { createInspection, setOrderStatus } from '@/data/operations';
import { dateTime } from '@/lib/format';

const auth = useAuthStore();
const store = useDataStore();
const { dataset } = storeToRefs(store);
const { busy, error, notice, run, clear } = useOpsAction();

const branchId = computed(() => auth.profile?.branchId ?? null);

const branchName = computed(
  () => dataset.value.branches.find((b) => b.id === branchId.value)?.name ?? 'Todas las sedes',
);

const hasEntry = (orderId: string) =>
  dataset.value.inspections.some((i) => i.orderId === orderId && i.inspectionType === 'ENTRY');

/** Ordenes pendientes de recibir en el punto de trabajo. */
const incoming = computed(() =>
  dataset.value.orders
    .filter((o) => o.status === 'PENDING' && (!branchId.value || o.branchId === branchId.value))
    .filter((o) => !hasEntry(o.id))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
);

/** Ordenes ya recibidas que siguen en curso. */
const received = computed(() =>
  dataset.value.orders
    .filter((o) => o.status === 'IN_PROGRESS' && (!branchId.value || o.branchId === branchId.value))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
);

function plateOf(orderId: string): string {
  const order = dataset.value.orders.find((o) => o.id === orderId);
  if (!order) return '—';
  return dataset.value.vehicles.find((v) => v.id === order.vehicleId)?.plate ?? '—';
}

function clientOf(orderId: string): string {
  const order = dataset.value.orders.find((o) => o.id === orderId);
  if (!order) return '—';
  const user = dataset.value.users.find((u) => u.id === order.userId);
  return user ? `${user.name} ${user.lastName}`.trim() : '—';
}

async function receive(orderId: string, vehicleId: string): Promise<void> {
  const created = await run(
    () =>
      createInspection({
        orderId,
        vehicleId,
        inspectionType: 'ENTRY',
        inspectedBy: auth.profile?.id ?? null,
      }),
    'Vehiculo recibido',
  );
  if (created) await run(() => setOrderStatus(orderId, 'IN_PROGRESS'), 'Orden iniciada');
}
</script>

<template>
  <section class="stack">
    <header class="role-head">
      <div>
        <p class="role-head__eyebrow">Banco</p>
        <h1>Punto de trabajo</h1>
        <p class="role-head__sub">{{ branchName }} · recibe el vehiculo y registra la inspeccion de entrada.</p>
      </div>
      <div class="role-head__stat">
        <strong>{{ incoming.length }}</strong>
        <span>por recibir</span>
      </div>
    </header>

    <p v-if="!store.live" class="banner banner--info">
      Las acciones operativas requieren el modo live (Supabase configurado).
    </p>
    <p v-if="error" class="banner banner--error">{{ error }}</p>
    <p v-else-if="notice" class="banner banner--ok">{{ notice }}</p>

    <article class="card">
      <header class="card__head">
        <h2>Vehiculos por recibir</h2>
        <span class="card__hint">Inspeccion ENTRY + iniciar orden</span>
      </header>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Orden</th>
              <th>Cliente</th>
              <th>Vehiculo</th>
              <th>Recibida</th>
              <th>Accion</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="o in incoming" :key="o.id">
              <td class="mono">{{ o.orderNumber }}</td>
              <td>{{ clientOf(o.id) }}</td>
              <td class="mono">{{ plateOf(o.id) }}</td>
              <td :title="dateTime(o.createdAt)">{{ o.createdAt.slice(0, 16).replace('T', ' ') }}</td>
              <td>
                <button
                  type="button"
                  class="btn btn--tiny btn--primary"
                  :disabled="busy || !store.live"
                  @click="receive(o.id, o.vehicleId)"
                >
                  Recibir
                </button>
              </td>
            </tr>
          </tbody>
        </table>
        <p v-if="incoming.length === 0" class="empty">No hay vehiculos pendientes de recibir.</p>
      </div>
    </article>

    <details v-if="received.length" class="card" open>
      <summary class="card__hint">En curso ({{ received.length }})</summary>
      <div class="table-wrap" style="margin-top: 0.7rem">
        <table>
          <thead>
            <tr>
              <th>Orden</th>
              <th>Cliente</th>
              <th>Vehiculo</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="o in received.slice(0, 20)" :key="o.id">
              <td class="mono">{{ o.orderNumber }}</td>
              <td>{{ clientOf(o.id) }}</td>
              <td class="mono">{{ plateOf(o.id) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </details>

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
</style>
