<script setup lang="ts">
/**
 * Consola de inspecciones: registra la inspeccion ENTRY/EXIT de una orden.
 * Una orden necesita ENTRY antes de IN_PROGRESS y EXIT antes de COMPLETED.
 */

import { computed, reactive, ref } from 'vue';
import { storeToRefs } from 'pinia';
import type { InspectionType } from '@valetparking/shared';
import Icon from '@/components/Icon.vue';
import PlateTag from '@/components/PlateTag.vue';
import UiButton from '@/components/ui/Button.vue';
import Card from '@/components/ui/Card.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import StatTile from '@/components/ui/StatTile.vue';
import StatRail from '@/components/ui/StatRail.vue';
import BottomSheet from '@/components/ui/BottomSheet.vue';
import CarTop from '@/components/CarTop.vue';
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

const showForm = ref(false);
const limit = ref(25);
const vehicleOf = (id: string) => dataset.value.vehicles.find((v) => v.id === id);
const orderOf = (id: string) => dataset.value.orders.find((o) => o.id === id);

const inspections = computed(() =>
  [...dataset.value.inspections].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 60),
);

const visibleInspections = computed(() => inspections.value.slice(0, limit.value));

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
    showForm.value = false;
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
    <Card tone="ink" :level="1" icon="shield" title="Consola de inspecciones" hint="Verificación al recibir y al entregar.">
      <template #actions>
        <UiButton variant="ghost" size="sm" icon="x" @click="clear">Limpiar mensajes</UiButton>
      </template>
      <div class="hero">
        <p class="hero__num">{{ inspections.length }}</p>
        <p class="hero__label">inspecciones registradas</p>
      </div>
      <StatRail>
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
        />
        <StatTile
          label="Con daños"
          :value="inspections.filter((i) => i.hasDamage).length"
          icon="warning"
          :tone="inspections.filter((i) => i.hasDamage).length ? 'bad' : 'neutral'"
        />
        <StatTile
          label="Firmadas"
          :value="inspections.filter((i) => i.customerSigned).length"
          icon="signature"
          tone="good"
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

    <div class="list">
      <p class="list__count">{{ inspections.length }} inspecciones</p>
      <ul v-if="inspections.length" class="insp-list">
        <li v-for="i in visibleInspections" :key="i.id" class="insp">
          <div class="insp__top">
            <div class="insp__ident">
              <PlateTag class="insp__plate" size="lg" :plate="vehicleOf(i.vehicleId)?.plate ?? '—'" />
              <p class="insp__order">
                <span class="mono">{{ orderOf(i.orderId)?.orderNumber ?? '—' }}</span> ·
                {{ dateTime(i.createdAt) }}
              </p>
            </div>
            <div class="insp__side">
              <CarTop class="insp__car" />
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
            </div>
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
          </div>
        </li>
      </ul>

      <UiButton v-if="inspections.length > limit" variant="outline" full-width @click="limit += 25">
        Ver más ({{ inspections.length - limit }} restantes)
      </UiButton>

      <EmptyState
        v-if="!inspections.length"
        title="Sin inspecciones."
        hint="Registra la ENTRY de una orden con el botón Nueva inspección."
        icon="shield"
        tone="info"
      />
    </div>

    <button type="button" class="fab" :disabled="!live" @click="showForm = true">
      <Icon name="plus" :size="18" />
      Nueva inspección
    </button>

    <BottomSheet v-model="showForm" title="Nueva inspección">
      <form class="form" novalidate @submit.prevent="submit">
        <div class="form-grid">
          <label class="field" :class="{ 'field--invalid': invalidKeys.includes('orderId') }">
            <span class="field__label">Orden</span>
            <select v-model="form.orderId" class="input" required>
              <option value="" disabled>Selecciona orden</option>
              <option v-for="o in openOrders" :key="o.id" :value="o.id">
                {{ o.orderNumber }} · {{ vehicleOf(o.vehicleId)?.plate }}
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
      </form>
      <template #footer>
        <UiButton variant="primary" size="lg" icon="shield" full-width :loading="busy" :disabled="!live" @click="submit">
          {{ busy ? 'Guardando...' : 'Registrar inspección' }}
        </UiButton>
      </template>
    </BottomSheet>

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

.flags {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}

/* La casilla se lee como una pildora conmutable de 44px. */
.check {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  min-height: var(--tap);
  padding: 0 1rem;
  border: 1px solid transparent;
  border-radius: var(--radius-pill);
  background: var(--surface-2);
  font-size: 0.85rem;
  font-weight: 600;
  color: var(--text-2);
  cursor: pointer;
}

:root[data-theme='dark'] .check {
  border-color: var(--border);
}

.check:has(input:checked) {
  border-color: var(--accent-line);
  background: var(--accent-soft);
  color: var(--accent-text);
}

.check input {
  accent-color: var(--accent);
  width: 1.1rem;
  height: 1.1rem;
}

/* --------------------------- Fila de inspeccion ----------------------------- */

.insp-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}

.insp {
  flex-direction: column;
  align-items: stretch;
  display: flex;
  gap: 0.6rem 0.8rem;
  padding: 0.8rem 0.9rem;
  border: 1px solid transparent;
  border-radius: var(--radius-lg);
  background: var(--surface-2);
}

:root[data-theme='dark'] .insp {
  border-color: var(--border);
}

.insp__type {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  padding: 0.25rem 0.65rem;
  border-radius: var(--radius-pill);
  background: var(--surface-3);
  font-family: var(--mono);
  font-size: 0.7rem;
  font-weight: 700;
  letter-spacing: 0.06em;
  color: var(--text-2);
}

/* Entrada y salida se distinguen por rotulo e icono, no solo por el color. */
.insp__type--in {
  color: var(--info);
  background: var(--info-soft);
}

.insp__type--out {
  color: var(--warn);
  background: var(--warn-soft);
}

.insp__ident {
  flex: 1 1 190px;
  min-width: 0;
}

.insp__plate {
  display: inline-block;
}

.insp__order {
  margin-top: 0.3rem;
  font-size: 0.76rem;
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
  padding: 0.2rem 0.6rem;
  border-radius: var(--radius-pill);
  background: var(--surface-3);
  font-size: 0.7rem;
  font-weight: 600;
  color: var(--text-2);
}

.flag--good {
  color: var(--good);
  background: var(--good-soft);
}

.flag--bad {
  color: var(--bad);
  background: var(--bad-soft);
}

.flag--muted {
  color: var(--muted);
}

.insp__view {
  margin-left: auto;
}

/* ----------------------- Firma (hoja inferior en movil) ---------------------- */

.lightbox {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: grid;
  place-items: end center;
  padding: 0;
  background: var(--overlay);
}

.lightbox__box {
  width: min(480px, 100%);
  max-height: 92dvh;
  overflow-y: auto;
  background: var(--surface);
  border: 1px solid transparent;
  border-radius: var(--radius-xl) var(--radius-xl) 0 0;
  padding: 1.2rem 1.2rem calc(1.2rem + var(--safe-bottom));
  display: flex;
  flex-direction: column;
  gap: 0.8rem;
  box-shadow: var(--shadow-pop);
}

:root[data-theme='dark'] .lightbox__box {
  border-color: var(--border);
}

.lightbox__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.8rem;
}

.lightbox__head h3 {
  margin: 0;
  font-size: 1.05rem;
  font-weight: 800;
}

.lightbox__sub {
  font-size: 0.78rem;
  color: var(--muted);
  margin-top: 0.15rem;
}

.lightbox__imgs {
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
}

.lightbox__imgs figure {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}

.lightbox__imgs img {
  width: 100%;
  background: var(--surface-2);
  border-radius: var(--radius-md);
}

.lightbox__imgs figcaption {
  font-family: var(--mono);
  font-size: 0.72rem;
  color: var(--muted);
}

@media (min-width: 700px) {
  .lightbox {
    place-items: center;
    padding: 1rem;
  }

  .lightbox__box {
    border-radius: var(--radius-xl);
  }
}

/* ------------------------- Consola movil: hero, lista, FAB ------------------------- */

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

.insp__top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.6rem;
  width: 100%;
}

.insp__side {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 0.4rem;
  flex: none;
}

.insp__car {
  width: 22px;
  height: auto;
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

@media (min-width: 700px) {
  .list {
    padding-bottom: 5rem;
  }
}
</style>
