<script setup lang="ts">
/**
 * Consola de inspecciones: registra la inspeccion ENTRY/EXIT de una orden.
 * Una orden necesita ENTRY antes de IN_PROGRESS y EXIT antes de COMPLETED.
 */

import { computed, reactive, ref } from 'vue';
import { storeToRefs } from 'pinia';
import type { InspectionType } from '@valetparking/shared';
import Icon from '@/components/Icon.vue';
import UiButton from '@/components/ui/Button.vue';
import Card from '@/components/ui/Card.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import StatTile from '@/components/ui/StatTile.vue';
import { useDataStore } from '@/stores/data';
import { useOpsAction } from '@/composables/useOpsAction';
import { createInspection, listOrderMedia, type OrderMediaItem } from '@/core/operations';
import { dateTime } from '@/lib/format';
import { required } from '@/lib/validation';

const store = useDataStore();
const { dataset } = storeToRefs(store);
const { busy, error, notice, invalidKeys, validate, reject, run, clear } = useOpsAction();

const live = store.live;

const signatureOpen = ref(false);
const signatureLoading = ref(false);
const signatureError = ref('');
const signatureItems = ref<OrderMediaItem[]>([]);
const signatureLabel = ref('');

const form = reactive({
  orderId: '',
  inspectionType: 'ENTRY' as InspectionType,
  hasDamage: false,
  customerSigned: false,
  observations: '',
});

const openOrders = computed(() =>
  dataset.value.orders
    .filter((o) => o.status !== 'CANCELLED')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
);

const vehicleOf = (id: string) => dataset.value.vehicles.find((v) => v.id === id);
const orderOf = (id: string) => dataset.value.orders.find((o) => o.id === id);

const inspections = computed(() =>
  [...dataset.value.inspections].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 60),
);

async function submit(): Promise<void> {
  if (!validate([required('orderId', 'Orden', form.orderId)])) return;

  // La orden estaba elegida pero ya no esta en el dataset: el antiguo
  // `if (!order) return;` no decia nada y el formulario parecia no responder.
  const order = orderOf(form.orderId);
  if (order === undefined) {
    reject('Esa orden ya no existe.', 'orderId');
    return;
  }
  const created = await run(
    () =>
      createInspection({
        orderId: order.id,
        vehicleId: order.vehicleId,
        inspectionType: form.inspectionType,
        hasDamage: form.hasDamage,
        customerSigned: form.customerSigned,
        observations: form.observations || null,
      }),
    'Inspeccion registrada',
  );
  if (created) {
    form.orderId = '';
    form.observations = '';
    form.hasDamage = false;
    form.customerSigned = false;
  }
}

async function viewSignature(orderId: string): Promise<void> {
  signatureLabel.value = orderOf(orderId)?.orderNumber ?? '—';
  signatureItems.value = [];
  signatureError.value = '';
  signatureOpen.value = true;
  signatureLoading.value = true;
  try {
    const media = await listOrderMedia(orderId);
    signatureItems.value = media.filter((m) => m.kind === 'SIGNATURE' && m.mediaType === 'PHOTO');
    if (signatureItems.value.length === 0) {
      signatureError.value = 'Esta orden no tiene firma registrada.';
    }
  } catch (e) {
    signatureError.value = e instanceof Error ? e.message : 'No se pudo cargar la firma.';
  } finally {
    signatureLoading.value = false;
  }
}
</script>

<template>
  <section class="stack">
    <Card
      :level="1"
      icon="shield"
      title="Consola de inspecciones"
      hint="Verificación del vehículo al recibirlo y al entregarlo."
    >
      <div class="stats">
        <StatTile
          label="Sin inspección de entrada"
          :value="
            openOrders.filter(
              (o) =>
                o.status === 'PENDING' &&
                !dataset.inspections.some(
                  (i) => i.orderId === o.id && i.inspectionType === 'ENTRY',
                ),
            ).length
          "
          icon="inbox"
          tone="warn"
          hint="Órdenes en PENDING"
        />
        <StatTile
          label="Registradas"
          :value="inspections.length"
          icon="clipboard-check"
          tone="neutral"
          hint="Últimas inspecciones"
        />
        <StatTile
          label="Con daños"
          :value="inspections.filter((i) => i.hasDamage).length"
          icon="warning"
          :tone="inspections.filter((i) => i.hasDamage).length ? 'bad' : 'neutral'"
          hint="Reportan daños"
        />
        <StatTile
          label="Firmadas"
          :value="inspections.filter((i) => i.customerSigned).length"
          icon="signature"
          tone="good"
          hint="Conformidad del cliente"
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

    <Card icon="shield" title="Registrar inspección" hint="Una por tipo y orden">
      <form class="form" novalidate @submit.prevent="submit">
        <div class="form-grid">
          <label class="field" :class="{ 'field--invalid': invalidKeys.includes('orderId') }">
            <span class="field__label">Orden</span>
            <select v-model="form.orderId" class="input" required>
              <option value="" disabled>Selecciona orden</option>
              <option v-for="o in openOrders" :key="o.id" :value="o.id">
                <span class="mono">{{ o.orderNumber }}</span> ·
                <span class="mono">{{ vehicleOf(o.vehicleId)?.plate }}</span>
              </option>
            </select>
          </label>
          <label class="field">
            <span class="field__label">Tipo</span>
            <select v-model="form.inspectionType" class="input">
              <option value="ENTRY">ENTRY</option>
              <option value="EXIT">EXIT</option>
            </select>
          </label>
        </div>

        <label class="field">
          <span class="field__label">Observaciones</span>
          <textarea v-model="form.observations" class="input" rows="2" />
        </label>

        <div class="flags">
          <label class="check">
            <input v-model="form.hasDamage" type="checkbox" />
            <Icon name="warning" :size="14" />
            Tiene daños
          </label>
          <label class="check">
            <input v-model="form.customerSigned" type="checkbox" />
            <Icon name="signature" :size="14" />
            Firmada
          </label>
        </div>

        <UiButton
          type="submit"
          variant="primary"
          size="lg"
          icon="shield"
          :loading="busy"
          :disabled="!live"
        >
          {{ busy ? 'Guardando...' : 'Registrar inspección' }}
        </UiButton>
      </form>
    </Card>

    <Card
      icon="clipboard-check"
      title="Inspecciones registradas"
      :hint="`${inspections.length} registros`"
    >
      <ul v-if="inspections.length" class="insp-list">
        <li v-for="i in inspections" :key="i.id" class="insp">
          <span
            class="insp__type"
            :class="i.inspectionType === 'ENTRY' ? 'insp__type--in' : 'insp__type--out'"
          >
            <Icon
              :name="i.inspectionType === 'ENTRY' ? 'arrow-right-left' : 'arrow-left-right'"
              :size="13"
            />
            {{ i.inspectionType }}
          </span>

          <div class="insp__ident">
            <p class="insp__plate">{{ vehicleOf(i.vehicleId)?.plate ?? '—' }}</p>
            <p class="insp__order">
              <span class="mono">{{ orderOf(i.orderId)?.orderNumber ?? '—' }}</span> ·
              {{ dateTime(i.createdAt) }}
            </p>
          </div>

          <div class="insp__flags">
            <span class="flag" :class="i.hasDamage ? 'flag--bad' : 'flag--good'">
              <Icon :name="i.hasDamage ? 'warning' : 'circle-check'" :size="12" />
              {{ i.hasDamage ? 'Con daños' : 'Sin daños' }}
            </span>
            <span class="flag" :class="i.customerSigned ? 'flag--good' : 'flag--muted'">
              <Icon :name="i.customerSigned ? 'signature' : 'circle-x'" :size="12" />
              {{ i.customerSigned ? 'Firmada' : 'Sin firma' }}
            </span>
          </div>

          <UiButton
            class="insp__view"
            variant="ghost"
            size="sm"
            icon="eye"
            :loading="signatureLoading"
            @click="viewSignature(i.orderId)"
          >
            Ver firma
          </UiButton>
        </li>
      </ul>

      <EmptyState
        v-else
        title="Sin inspecciones."
        hint="Registra la ENTRY de una orden para dejar constancia del estado del vehículo."
        icon="shield"
        tone="info"
      >
        <UiButton
          variant="primary"
          size="sm"
          icon="shield"
          :disabled="busy || !live"
          @click="submit"
        >
          Registrar inspección
        </UiButton>
      </EmptyState>
    </Card>

    <div
      v-if="signatureOpen"
      class="lightbox"
      role="dialog"
      aria-modal="true"
      aria-label="Firma del cliente"
      @click.self="signatureOpen = false"
    >
      <div class="lightbox__box">
        <header class="lightbox__head">
          <div>
            <h3>Firma · {{ signatureLabel }}</h3>
            <p class="lightbox__sub">Registro de conformidad del cliente</p>
          </div>
          <UiButton
            variant="ghost"
            size="sm"
            icon="x"
            aria-label="Cerrar firma"
            @click="signatureOpen = false"
          />
        </header>
        <EmptyState v-if="signatureLoading" compact title="Cargando firma..." icon="loader" />
        <p v-else-if="signatureError" class="banner banner--error" role="alert">
          {{ signatureError }}
        </p>
        <div v-else class="lightbox__imgs">
          <figure v-for="s in signatureItems" :key="s.id">
            <img :src="s.url" alt="Firma del cliente" />
            <figcaption :title="dateTime(s.createdAt)">
              {{ s.createdAt.slice(0, 16).replace('T', ' ') }}
            </figcaption>
          </figure>
        </div>
      </div>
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

.flags {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}

/* La casilla se lee como un interruptor de 44px, no como un checkbox perdido. */
.check {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  min-height: 44px;
  padding: 0 0.75rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--surface-2);
  font-size: 0.8rem;
  color: var(--text-2);
  cursor: pointer;
}

.check:has(input:checked) {
  border-color: var(--accent-line);
  background: var(--accent-soft);
  color: var(--text);
}

.check input {
  accent-color: var(--accent);
  width: 1rem;
  height: 1rem;
}

/* --------------------------- Fila de inspeccion ----------------------------- */

.insp-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.insp {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.5rem 0.75rem;
  padding: 0.6rem 0.7rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--surface-2);
}

.insp__type {
  display: inline-flex;
  align-items: center;
  gap: 0.28rem;
  padding: 0.12rem 0.45rem;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--surface-3);
  font-family: var(--mono);
  font-size: 0.66rem;
  letter-spacing: 0.06em;
  color: var(--text-2);
}

/* Entrada y salida se distinguen por rotulo e icono, no solo por el color. */
.insp__type--in {
  color: var(--info);
  background: var(--info-soft);
  border-color: var(--info-line);
}

.insp__type--out {
  color: var(--warn);
  background: var(--warn-soft);
  border-color: var(--warn-line);
}

.insp__ident {
  flex: 1 1 190px;
  min-width: 0;
}

/* La placa es el dato que se compara con el papel: mono y con peso. */
.insp__plate {
  font-family: var(--mono);
  font-size: 1.02rem;
  font-weight: 700;
  letter-spacing: 0.06em;
  color: var(--text);
}

.insp__order {
  font-size: 0.72rem;
  color: var(--muted);
}

.insp__flags {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem;
}

.flag {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  padding: 0.1rem 0.4rem;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--surface-3);
  font-size: 0.66rem;
  color: var(--text-2);
}

.flag--good {
  color: var(--good);
  background: var(--good-soft);
  border-color: var(--good-line);
}

.flag--bad {
  color: var(--bad);
  background: var(--bad-soft);
  border-color: var(--bad-line);
}

.flag--muted {
  color: var(--muted);
}

.insp__view {
  margin-left: auto;
}

/* --------------------------------- Firma ---------------------------------- */

.lightbox {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: grid;
  place-items: center;
  padding: 1rem;
  background: rgba(13, 15, 19, 0.72);
}

.lightbox__box {
  width: min(460px, 100%);
  max-height: 90vh;
  overflow-y: auto;
  background: var(--surface);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-xl);
  padding: 1rem;
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
  box-shadow: var(--shadow-pop);
}

.lightbox__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.8rem;
}

.lightbox__head h3 {
  margin: 0;
  font-size: 0.95rem;
}

.lightbox__sub {
  font-size: 0.72rem;
  color: var(--muted);
  margin-top: 0.15rem;
}

.lightbox__imgs {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}

.lightbox__imgs figure {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}

.lightbox__imgs img {
  width: 100%;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
}

.lightbox__imgs figcaption {
  font-family: var(--mono);
  font-size: 0.68rem;
  color: var(--muted);
}
</style>
