<script setup lang="ts">
/**
 * Consola de pagos: registra pagos aprobados y reembolsa.
 */

import { computed, reactive, watch } from 'vue';
import { storeToRefs } from 'pinia';
import type { PaymentMethod } from '@valetparking/shared';
import StatusBadge from '@/components/StatusBadge.vue';
import { useDataStore } from '@/stores/data';
import { useOpsAction } from '@/composables/useOpsAction';
import { createPayment, refundPayment } from '@/data/operations';
import { dateTime, money } from '@/lib/format';

const store = useDataStore();
const { dataset } = storeToRefs(store);
const { busy, error, notice, run, clear } = useOpsAction();

const live = store.live;

const METHODS: PaymentMethod[] = ['CASH', 'CARD', 'PSE', 'TRANSFER', 'WALLET'];

const form = reactive({
  orderId: '',
  amount: 0,
  method: 'CASH' as PaymentMethod,
  reference: '',
});

const openOrders = computed(() =>
  dataset.value.orders
    .filter((o) => o.status !== 'CANCELLED')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
);

function approvedPaid(orderId: string): number {
  return dataset.value.payments
    .filter((p) => p.orderId === orderId && p.status === 'APPROVED')
    .reduce((sum, p) => sum + (p.amount - p.refundedAmount), 0);
}

watch(
  () => form.orderId,
  (orderId) => {
    const order = dataset.value.orders.find((o) => o.id === orderId);
    if (order) form.amount = Math.max(0, Math.round((order.total - approvedPaid(orderId)) * 100) / 100);
  },
);

const payments = computed(() =>
  [...dataset.value.payments].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 60),
);

const orderOf = (id: string) => dataset.value.orders.find((o) => o.id === id);

async function submit(): Promise<void> {
  if (!form.orderId || form.amount <= 0) return;
  const created = await run(
    () =>
      createPayment({
        orderId: form.orderId,
        amount: form.amount,
        method: form.method,
        reference: form.reference || undefined,
      }),
    'Pago registrado',
  );
  if (created) {
    form.orderId = '';
    form.amount = 0;
    form.reference = '';
  }
}

async function refund(id: string, amount: number): Promise<void> {
  await run(() => refundPayment(id, amount), 'Pago reembolsado');
}
</script>

<template>
  <section class="stack">
    <p v-if="!live" class="banner banner--info">
      Las acciones operativas requieren el modo live (Supabase configurado).
    </p>

    <article class="card">
      <header class="card__head">
        <h2>Registrar pago</h2>
        <span class="card__hint">Se registra como APPROVED</span>
      </header>

      <form class="form" @submit.prevent="submit">
        <div class="form-grid">
          <label class="field">
            <span class="field__label">Orden</span>
            <select v-model="form.orderId" class="input" required>
              <option value="" disabled>Selecciona orden</option>
              <option v-for="o in openOrders" :key="o.id" :value="o.id">
                {{ o.orderNumber }} · saldo {{ money(Math.max(0, o.total - approvedPaid(o.id))) }}
              </option>
            </select>
          </label>
          <label class="field">
            <span class="field__label">Monto</span>
            <input v-model.number="form.amount" class="input" type="number" min="0" step="100" />
          </label>
          <label class="field">
            <span class="field__label">Metodo</span>
            <select v-model="form.method" class="input">
              <option v-for="m in METHODS" :key="m" :value="m">{{ m }}</option>
            </select>
          </label>
          <label class="field">
            <span class="field__label">Referencia (opcional)</span>
            <input v-model="form.reference" class="input" placeholder="Auto si se deja vacio" />
          </label>
        </div>
        <div class="btn-row">
          <button type="submit" class="btn btn--primary" :disabled="busy || !live || !form.orderId">
            {{ busy ? 'Guardando...' : 'Registrar pago' }}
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
            <th>Referencia</th>
            <th>Orden</th>
            <th>Metodo</th>
            <th class="num">Monto</th>
            <th class="num">Reembolsado</th>
            <th>Estado</th>
            <th>Pagado</th>
            <th>Accion</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="p in payments" :key="p.id">
            <td class="mono">{{ p.reference }}</td>
            <td class="mono">{{ orderOf(p.orderId)?.orderNumber ?? '—' }}</td>
            <td>{{ p.method }}</td>
            <td class="num">{{ money(p.amount) }}</td>
            <td class="num">{{ p.refundedAmount > 0 ? money(p.refundedAmount) : '—' }}</td>
            <td><StatusBadge :status="p.status" /></td>
            <td :title="p.paidAt ? dateTime(p.paidAt) : ''">{{ p.paidAt?.slice(0, 16).replace('T', ' ') ?? '—' }}</td>
            <td>
              <button
                v-if="p.status === 'APPROVED'"
                type="button"
                class="btn btn--tiny btn--danger"
                :disabled="busy || !live"
                @click="refund(p.id, p.amount)"
              >
                Reembolsar
              </button>
            </td>
          </tr>
        </tbody>
      </table>
      <p v-if="payments.length === 0" class="empty">Sin pagos registrados.</p>
    </div>
  </section>
</template>

<style scoped>
.stack {
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
}
</style>
