<script setup lang="ts">
/**
 * Consola de pagos: registra pagos aprobados y reembolsa.
 */

import { computed, reactive, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import type { PaymentMethod } from '@valetparking/shared';
import Icon from '@/components/Icon.vue';
import StatusBadge from '@/components/StatusBadge.vue';
import PlateTag from '@/components/PlateTag.vue';
import BottomSheet from '@/components/ui/BottomSheet.vue';
import UiButton from '@/components/ui/Button.vue';
import Card from '@/components/ui/Card.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import SearchSelect from '@/components/SearchSelect.vue';
import StatTile from '@/components/ui/StatTile.vue';
import StatRail from '@/components/ui/StatRail.vue';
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
const canRefund = auth.can(['ADMIN', 'DEVELOPER', 'BANCO']);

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
const plateOf = (orderId: string) => {
  const vid = orderOf(orderId)?.vehicleId;
  return dataset.value.vehicles.find((v) => v.id === vid)?.plate ?? '—';
};

const showForm = ref(false);
const query = ref('');
const filter = ref<'ALL' | 'APPROVED' | 'REFUNDED'>('ALL');
const filterPills = [
  { value: 'ALL', label: 'Todos' },
  { value: 'APPROVED', label: 'Aprobados' },
  { value: 'REFUNDED', label: 'Con reembolso' },
] as const;
const payLimit = ref(20);
const filteredPayments = computed(() => {
  const q = query.value.trim().toLowerCase();
  return payments.value.filter((p) => {
    if (filter.value === 'APPROVED' && p.status !== 'APPROVED') return false;
    if (filter.value === 'REFUNDED' && !(p.refundedAmount > 0)) return false;
    if (!q) return true;
    return `${p.reference} ${orderOf(p.orderId)?.orderNumber ?? ''} ${plateOf(p.orderId)} ${p.method}`
      .toLowerCase()
      .includes(q);
  });
});
const visiblePayments = computed(() => filteredPayments.value.slice(0, payLimit.value));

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
    showForm.value = false;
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
  await run(() => refundPayment(id, Math.round(amount * 100) / 100), 'Pago reembolsado');
  closeRefund();
}
</script>

<template>
  <section class="stack">
    <Card tone="ink" :level="1" icon="circle-dollar" title="Consola de pagos" hint="Cobro de órdenes abiertas y reembolsos.">
      <template #actions>
        <UiButton variant="ghost" size="sm" icon="x" @click="clear">Limpiar mensajes</UiButton>
      </template>
      <div class="hero">
        <p class="hero__num hero__num--money">
          {{
            money(
              dataset.payments
                .filter((p) => p.status === 'APPROVED')
                .reduce((sum, p) => sum + (p.amount - p.refundedAmount), 0),
            )
          }}
        </p>
        <p class="hero__label">cobrado neto</p>
      </div>
      <StatRail>
        <StatTile
          label="Órdenes con saldo"
          :value="openOrders.filter((o) => o.total - approvedPaid(o.id) > 0).length"
          icon="receipt"
          tone="warn"
        />
        <StatTile
          label="Reembolsado"
          :value="money(dataset.payments.reduce((sum, p) => sum + p.refundedAmount, 0))"
          icon="refresh"
          tone="bad"
        />
        <StatTile label="Movimientos" :value="payments.length" icon="activity" />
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
      <input v-model="query" class="input filters__search" type="search" placeholder="Buscar referencia, orden o placa…" aria-label="Buscar pagos" />
      <div class="pills" role="group" aria-label="Filtrar pagos">
        <button
          v-for="f in filterPills"
          :key="f.value"
          type="button"
          class="pill"
          :class="{ 'pill--on': filter === f.value }"
          @click="filter = f.value"
        >
          {{ f.label }}
        </button>
      </div>
    </div>

    <div class="list">
      <p class="list__count">{{ filteredPayments.length }} de {{ payments.length }} movimientos</p>
      <ul v-if="filteredPayments.length" class="job-list">
        <li v-for="p in visiblePayments" :key="p.id" class="job">
          <div class="job__top">
            <div class="job__ident">
              <PlateTag :plate="plateOf(p.orderId)" size="md" />
              <p class="job__order">
                <span class="mono">{{ orderOf(p.orderId)?.orderNumber ?? '—' }}</span> ·
                <span class="method">{{ p.method }}</span>
              </p>
            </div>
            <div class="job__side">
              <p class="amount amount--lg">{{ money(p.amount) }}</p>
              <StatusBadge :status="p.status" />
            </div>
          </div>

          <dl class="facts">
            <div class="facts__item">
              <dt class="facts__label">Referencia</dt>
              <dd class="facts__value ref">{{ p.reference }}</dd>
            </div>
            <div class="facts__item">
              <dt class="facts__label">Propina</dt>
              <dd class="facts__value">{{ p.tip > 0 ? money(p.tip) : '—' }}</dd>
            </div>
            <div class="facts__item">
              <dt class="facts__label">Reembolsado</dt>
              <dd class="facts__value">{{ p.refundedAmount > 0 ? money(p.refundedAmount) : '—' }}</dd>
            </div>
            <div class="facts__item">
              <dt class="facts__label">Pagado</dt>
              <dd class="facts__value" :title="p.paidAt ? dateTime(p.paidAt) : ''">
                {{ p.paidAt?.slice(0, 16).replace('T', ' ') ?? '—' }}
              </dd>
            </div>
          </dl>

          <div class="job__actions">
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
                      <UiButton variant="danger" size="md" icon="refresh" :disabled="busy || !live" @click="doRefund(p.id)">
                        Confirmar
                      </UiButton>
                      <UiButton variant="ghost" size="sm" @click="closeRefund">Cancelar</UiButton>
                    </div>
                  </div>
                  <UiButton
                    v-else
                    variant="outline"
                    size="lg"
                    full-width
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
          </div>
        </li>
      </ul>
      <UiButton
        v-if="filteredPayments.length > payLimit"
        variant="outline"
        full-width
        @click="payLimit += 20"
      >
        Ver más ({{ filteredPayments.length - payLimit }} restantes)
      </UiButton>
      <EmptyState
        v-if="!filteredPayments.length"
        :title="payments.length ? 'Ningún pago coincide.' : 'Sin pagos registrados.'"
        :hint="payments.length ? 'Prueba con otra búsqueda o filtro.' : 'Cobra una orden abierta con el botón Nuevo pago.'"
        icon="circle-dollar"
        tone="info"
      />
    </div>

    <button type="button" class="fab" :disabled="!live" @click="showForm = true">
      <Icon name="plus" :size="18" />
      Nuevo pago
    </button>

    <BottomSheet v-model="showForm" title="Registrar pago">
      <p class="hint-note">Se registra como APPROVED</p>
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
      </form>
      <template #footer>
        <UiButton variant="primary" size="lg" icon="circle-dollar" full-width :loading="busy" :disabled="!live" @click="submit">
          {{ busy ? 'Guardando...' : 'Registrar pago' }}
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

.ref {
  font-family: var(--mono);
  font-size: 0.78rem;
  color: var(--text);
}

.method {
  display: inline-block;
  padding: 0.15rem 0.6rem;
  border-radius: var(--radius-pill);
  background: var(--surface-3);
  font-size: 0.7rem;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--text-2);
}

.amount {
  color: var(--text);
  font-weight: 700;
}

.idle {
  font-size: 0.78rem;
  color: var(--muted);
}

.refund-form {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  min-width: 210px;
  padding: 0.65rem 0.75rem;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  background: var(--surface-3);
}

:root[data-theme='dark'] .refund-form {
  border-color: var(--border);
}

.refund-form__hint {
  font-size: 0.74rem;
  color: var(--text-2);
}

.refund-form__actions {
  display: flex;
  gap: 0.4rem;
}

.refund-form__actions .btn-base {
  flex: 1;
  min-height: var(--tap);
}

.amount--lg {
  font-size: 1.15rem;
}

.hero__num--money {
  font-size: 2rem;
}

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
  background: var(--surface);
  box-shadow: var(--shadow-soft);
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

.job__order {
  margin-top: 0.4rem;
  font-size: 0.8rem;
  color: var(--text-2);
}

.facts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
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
  overflow-wrap: anywhere;
}

.job__actions {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.job__actions .refund-form {
  min-width: 0;
}

/* ------------------------- Consola movil: hero, filtros, FAB ------------------------- */

.hero {
  display: flex;
  align-items: baseline;
  gap: 0.6rem;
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
  display: flex;
  gap: 0.4rem;
  overflow-x: auto;
  scrollbar-width: none;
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

.fab {
  position: fixed;
  right: 1rem;
  bottom: calc(var(--bottom-nav-h) + var(--bottom-nav-gap) * 2 + var(--safe-bottom) + 0.75rem);
  z-index: 40;
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  min-height: var(--control-h);
  padding: 0 1.4rem;
  border: 0;
  border-radius: var(--radius-pill);
  background: var(--accent);
  color: var(--on-accent);
  font: inherit;
  font-weight: 800;
  font-size: 0.95rem;
  box-shadow: var(--shadow-pop);
  cursor: pointer;
}

.fab:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.fab:focus-visible {
  outline: 2px solid var(--text);
  outline-offset: 2px;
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
</style>
