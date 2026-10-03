<script setup lang="ts">
/**
 * Consola de inspecciones: registra la inspeccion ENTRY/EXIT de una orden.
 * Una orden necesita ENTRY antes de IN_PROGRESS y EXIT antes de COMPLETED.
 */

import { computed, reactive, ref } from 'vue';
import { storeToRefs } from 'pinia';
import type { InspectionType } from '@valetparking/shared';
import { useDataStore } from '@/stores/data';
import { useOpsAction } from '@/composables/useOpsAction';
import { createInspection, listOrderMedia, type OrderMediaItem } from '@/core/operations';
import { dateTime } from '@/lib/format';

const store = useDataStore();
const { dataset } = storeToRefs(store);
const { busy, error, notice, run, clear } = useOpsAction();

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
  const order = orderOf(form.orderId);
  if (!order) return;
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
    <p v-if="!live" class="banner banner--info">
      Las acciones operativas requieren el modo live (Supabase configurado).
    </p>

    <article class="card">
      <header class="card__head">
        <h2>Registrar inspeccion</h2>
        <span class="card__hint">Una por tipo y orden</span>
      </header>

      <form class="form" @submit.prevent="submit">
        <div class="form-grid">
          <label class="field">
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

        <div class="btn-row">
          <label class="check"><input v-model="form.hasDamage" type="checkbox" /> Tiene danos</label>
          <label class="check"><input v-model="form.customerSigned" type="checkbox" /> Firmada</label>
        </div>

        <div class="btn-row">
          <button type="submit" class="btn btn--primary" :disabled="busy || !live || !form.orderId">
            {{ busy ? 'Guardando...' : 'Registrar inspeccion' }}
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
            <th>Vehiculo</th>
            <th>Tipo</th>
            <th>Danos</th>
            <th>Firmada</th>
            <th>Firma</th>
            <th>Creada</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="i in inspections" :key="i.id">
            <td class="mono">{{ orderOf(i.orderId)?.orderNumber ?? '—' }}</td>
            <td class="mono">{{ vehicleOf(i.vehicleId)?.plate ?? '—' }}</td>
            <td>{{ i.inspectionType }}</td>
            <td>{{ i.hasDamage ? 'Si' : 'No' }}</td>
            <td>{{ i.customerSigned ? 'Si' : 'No' }}</td>
            <td>
              <button type="button" class="btn btn--tiny" @click="viewSignature(i.orderId)">
                Ver firma
              </button>
            </td>
            <td :title="dateTime(i.createdAt)">{{ i.createdAt.slice(0, 16).replace('T', ' ') }}</td>
          </tr>
        </tbody>
      </table>
      <p v-if="inspections.length === 0" class="empty">Sin inspecciones.</p>
    </div>

    <div v-if="signatureOpen" class="lightbox" @click.self="signatureOpen = false">
      <div class="lightbox__box">
        <header class="lightbox__head">
          <div>
            <h3>Firma · {{ signatureLabel }}</h3>
            <p class="lightbox__sub">Registro de conformidad del cliente</p>
          </div>
          <button type="button" class="lightbox__x" @click="signatureOpen = false">×</button>
        </header>
        <p v-if="signatureLoading" class="empty">Cargando firma...</p>
        <p v-else-if="signatureError" class="banner banner--error">{{ signatureError }}</p>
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

.check {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.78rem;
  color: var(--text-2);
}

.lightbox {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: grid;
  place-items: center;
  padding: 1rem;
  background: rgba(15, 23, 42, 0.55);
}

.lightbox__box {
  width: min(460px, 100%);
  max-height: 90vh;
  overflow-y: auto;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 1rem;
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.3);
}

.lightbox__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.8rem;
}

.lightbox__head h3 {
  margin: 0;
  font-size: 1rem;
}

.lightbox__sub {
  font-size: 0.72rem;
  color: var(--muted);
  margin-top: 0.15rem;
}

.lightbox__x {
  background: transparent;
  border: 0;
  color: var(--muted);
  cursor: pointer;
  font-size: 1.3rem;
  line-height: 1;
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
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 8px;
}

.lightbox__imgs figcaption {
  font-size: 0.7rem;
  color: var(--muted);
}
</style>
