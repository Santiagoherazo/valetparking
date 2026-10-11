<script setup lang="ts">
/**
 * Consola de pagos: registra pagos aprobados y reembolsa.
 */

import { computed, reactive, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import type { PaymentMethod } from '@valetparking/shared';
import Icon from '@/components/Icon.vue';
import StatusBadge from '@/components/StatusBadge.vue';
import UiButton from '@/components/ui/Button.vue';
import Card from '@/components/ui/Card.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import SearchSelect from '@/components/SearchSelect.vue';
import StatTile from '@/components/ui/StatTile.vue';
import { useDataStore } from '@/stores/data';
import { useOpsAction } from '@/composables/useOpsAction';
import { createPayment, refundPayment } from '@/core/operations';
import { dateTime, money } from '@/lib/format';
import { required, requiredPositive, rule } from '@/lib/validation';
import { useAuthStore } from '@/stores/auth';

const store = useDataStore();
const auth = useAuthStore();
const { dataset } = storeToRefs(store);
const { busy, error, notice, invalidKeys, validate, run, clear } = useOpsAction();

/** El reembolso es de tesorería: solo Banco y Administrador (permiso payments.refund). */
const canRefund = auth.can(['ADMIN', 'BANCO']);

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

const orderOptions = computed(() =>
  openOrders.value.map((o) => ({
    value: o.id,
    label: o.orderNumber,
    hint: `saldo ${money(Math.max(0, o.total - approvedPaid(o.id)))}`,
  })),
);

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
  // Antes esto era `if (!form.orderId || form.amount <= 0) return;`: el importe
  // invalido no mostraba ningun texto y el formulario parecia no responder.
  if (!validate([required('orderId', 'Orden', form.orderId), requiredPositive('amount', 'Monto', form.amount)])) return;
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

/** Saldo que aun se puede devolver de un pago (a diferencia de amount, nunca
 *  supera lo cobrado neto: un reembolso parcialmente aplicado lo descuenta). */
function refundable(id: string): number {
  const p = dataset.value.payments.find((x) => x.id === id);
  return p ? Math.max(0, Math.round((p.amount - p.refundedAmount) * 100) / 100) : 0;
}

// Reembolso con monto, en dos toques (abrir formulario y confirmar): un toque
// suelto devolvía todo el pago sin preguntar.
const refundOpen = ref<string | null>(null);
const refundAmount = ref(0);

function openRefund(id: string): void {
  refundOpen.value = id;
  refundAmount.value = refundable(id);
}

function closeRefund(): void {
  refundOpen.value = null;
  refundAmount.value = 0;
}

async function doRefund(id: string): Promise<void> {
  const amount = Number(refundAmount.value);
  const max = refundable(id);
  const ok = validate([
    rule('refundAmount', 'Monto del reembolso', Number.isFinite(amount) && amount > 0, 'El monto debe ser mayor a cero.'),
    rule('refundAmount', 'Monto del reembolso', Number.isFinite(max) && amount <= max + 0.01, `Supera el reembolsable (${money(max)}).`),
  ]);
  if (!ok) return;
  const done = await run(() => refundPayment(id, Math.round(amount * 100) / 100), 'Pago reembolsado');
  // Solo cerramos si el reembolso paso; si falla, el formulario queda abierto
  // con el banner de error para reintentar.
  if (done !== undefined) closeRefund();
}
</script>

<template>
  <section class="stack">
    <Card
      :level="1"
      icon="circle-dollar"
      title="Consola de pagos"
      hint="Cobro de órdenes abiertas y reembolsos."
    >
      <div class="stats">
        <StatTile
          label="Órdenes con saldo"
          :value="openOrders.filter((o) => o.total - approvedPaid(o.id) > 0).length"
          icon="receipt"
          tone="warn"
          hint="Pendientes de cobro"
        />
        <StatTile
          label="Cobrado"
          :value="
            money(
              dataset.payments
                .filter((p) => p.status === 'APPROVED')
                .reduce((sum, p) => sum + (p.amount - p.refundedAmount), 0),
            )
          "
          icon="circle-dollar"
          tone="good"
          hint="Pagos aprobados netos"
        />
        <StatTile
          label="Reembolsado"
          :value="money(dataset.payments.reduce((sum, p) => sum + p.refundedAmount, 0))"
          icon="refresh"
          tone="bad"
          hint="Devoluciones registradas"
        />
        <StatTile
          label="Movimientos"
          :value="payments.length"
          icon="activity"
          tone="neutral"
          hint="Últimos registrados"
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

    <Card icon="banknote" title="Registrar pago" hint="Se registra como APPROVED">
      <form class="form" novalidate @submit.prevent="submit">
        <div class="form-grid">
          <label class="field" :class="{ 'field--invalid': invalidKeys.includes('orderId') }">
            <span class="field__label">Orden</span>
            <SearchSelect
              v-model="form.orderId"
              :options="orderOptions"
              placeholder="Buscar orden…"
              aria-label="Orden"
            />
          </label>
          <label class="field" :class="{ 'field--invalid': invalidKeys.includes('amount') }">
            <span class="field__label">Monto</span>
            <input v-model.number="form.amount" class="input" type="number" min="0" step="100" />
          </label>
          <label class="field">
            <span class="field__label">Método</span>
            <select v-model="form.method" class="input">
              <option v-for="m in METHODS" :key="m" :value="m">{{ m }}</option>
            </select>
          </label>
          <label class="field">
            <span class="field__label">Referencia (opcional)</span>
            <input v-model="form.reference" class="input" placeholder="Auto si se deja vacio" />
          </label>
        </div>
        <UiButton
          type="submit"
          variant="primary"
          size="lg"
          icon="circle-dollar"
          :loading="busy"
          :disabled="!live"
        >
          {{ busy ? 'Guardando...' : 'Registrar pago' }}
        </UiButton>
      </form>
    </Card>

    <Card flush icon="receipt" title="Libro de pagos" :hint="`${payments.length} movimientos`">
      <div v-if="payments.length" class="table-wrap ledger-wrap">
        <table class="ledger">
          <thead>
            <tr>
              <th>Referencia</th>
              <th>Orden</th>
              <th>Método</th>
              <th class="num">Monto</th>
              <th class="num">Propina</th>
              <th class="num">Reembolsado</th>
              <th>Estado</th>
              <th>Pagado</th>
              <th>Acción</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="p in payments" :key="p.id">
              <td><span class="ref">{{ p.reference }}</span></td>
              <td><span class="mono">{{ orderOf(p.orderId)?.orderNumber ?? '—' }}</span></td>
              <td><span class="method">{{ p.method }}</span></td>
              <td class="num amount">{{ money(p.amount) }}</td>
              <td class="num">{{ p.tip > 0 ? money(p.tip) : '—' }}</td>
              <td class="num">{{ p.refundedAmount > 0 ? money(p.refundedAmount) : '—' }}</td>
              <td><StatusBadge :status="p.status" /></td>
              <td :title="p.paidAt ? dateTime(p.paidAt) : ''">
                {{ p.paidAt?.slice(0, 16).replace('T', ' ') ?? '—' }}
              </td>
              <td>
                <template v-if="canRefund && p.status === 'APPROVED'">
                  <div v-if="refundOpen === p.id" class="refund-form">
                    <span class="refund-form__hint">
                      Reembolsable {{ money(refundable(p.id)) }} de {{ money(p.amount) }}
                    </span>
                    <input
                      v-model.number="refundAmount"
                      class="input input--sm"
                      type="number"
                      min="0"
                      step="100"
                      :class="{ 'field--invalid': invalidKeys.includes('refundAmount') }"
                    />
                    <div class="refund-form__actions">
                      <UiButton variant="danger" size="sm" icon="refresh" :disabled="busy || !live" @click="doRefund(p.id)">
                        Confirmar
                      </UiButton>
                      <UiButton variant="ghost" size="sm" @click="closeRefund">Cancelar</UiButton>
                    </div>
                  </div>
                  <UiButton
                    v-else
                    variant="outline"
                    size="sm"
                    icon="refresh"
                    :disabled="busy || !live"
                    @click="openRefund(p.id)"
                  >
                    Reembolsar
                  </UiButton>
                </template>
                <span v-else-if="p.status === 'APPROVED'" class="idle" title="El permiso de reembolso es solo de tesorería y administración">
                  Sin permiso
                </span>
                <span v-else class="idle">Sin acción</span>
              </td>
            </tr>
          </tbody>
          <tfoot>
            <tr>
              <td colspan="3">Total de la lista</td>
              <td class="num">{{ money(payments.reduce((sum, p) => sum + p.amount, 0)) }}</td>
              <td class="num">{{ money(payments.reduce((sum, p) => sum + p.tip, 0)) }}</td>
              <td class="num">
                {{ money(payments.reduce((sum, p) => sum + p.refundedAmount, 0)) }}
              </td>
              <td colspan="3"></td>
            </tr>
          </tfoot>
        </table>
      </div>

      <EmptyState
        v-else
        class="ledger-empty"
        title="Sin pagos registrados."
        hint="Cobra una orden abierta en el formulario para empezar el libro de caja."
        icon="circle-dollar"
        tone="info"
      >
        <UiButton
          variant="primary"
          size="sm"
          icon="banknote"
          :disabled="busy || !live"
          @click="submit"
        >
          Registrar pago
        </UiButton>
      </EmptyState>
    </Card>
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

/* --------------------------------- Libro ---------------------------------- */

.ledger-wrap {
  margin: 0 1.05rem;
  border-radius: var(--radius-lg);
}

.ledger-empty {
  margin: 0.95rem 1.05rem 1.05rem;
}

/* Ancho minimo para que el scroll horizontal sea el recurso y no un corte. */
.ledger {
  min-width: 860px;
}

.ref {
  font-family: var(--mono);
  font-size: 0.76rem;
  color: var(--text);
}

.method {
  display: inline-block;
  padding: 0.05rem 0.4rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--surface-3);
  font-size: 0.66rem;
  letter-spacing: 0.04em;
  color: var(--text-2);
}

.amount {
  color: var(--text);
  font-weight: 600;
}

.idle {
  font-size: 0.72rem;
  color: var(--muted);
}

.refund-form {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  min-width: 190px;
  padding: 0.45rem 0.55rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--surface-3);
}

.refund-form__hint {
  font-size: 0.68rem;
  color: var(--text-2);
}

.refund-form__actions {
  display: flex;
  gap: 0.4rem;
}

.refund-form__actions .btn-base {
  flex: 1;
}

/* El total del libro va highlighted para no perderse en el scroll. */
.ledger tfoot td {
  position: sticky;
  bottom: 0;
  padding: 0.55rem 0.7rem;
  border-top: 1px solid var(--border-strong);
  background: var(--surface-2);
  font-family: var(--mono);
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--text);
}
</style>
