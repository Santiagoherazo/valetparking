<script setup lang="ts">
/**
 * Consola de inspecciones: registra la inspeccion ENTRY/EXIT de una orden.
 * Una orden necesita ENTRY antes de IN_PROGRESS y EXIT antes de COMPLETED.
 */

import { computed, reactive } from 'vue';
import { storeToRefs } from 'pinia';
import type { InspectionType } from '@valetparking/shared';
import { useDataStore } from '@/stores/data';
import { useOpsAction } from '@/composables/useOpsAction';
import { createInspection } from '@/core/operations';
import { dateTime } from '@/lib/format';

const store = useDataStore();
const { dataset } = storeToRefs(store);
const { busy, error, notice, run, clear } = useOpsAction();

const live = store.live;

const form = reactive({
  orderId: '',
  inspectionType: 'ENTRY' as InspectionType,
  mileage: 0,
  fuelLevel: 50,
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
        mileage: form.mileage || null,
        fuelLevel: form.fuelLevel,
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
          <label class="field">
            <span class="field__label">Kilometraje</span>
            <input v-model.number="form.mileage" class="input" type="number" min="0" />
          </label>
          <label class="field">
            <span class="field__label">Combustible (%)</span>
            <input v-model.number="form.fuelLevel" class="input" type="number" min="0" max="100" />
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
            <th class="num">Km</th>
            <th class="num">Comb.</th>
            <th>Danos</th>
            <th>Firmada</th>
            <th>Creada</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="i in inspections" :key="i.id">
            <td class="mono">{{ orderOf(i.orderId)?.orderNumber ?? '—' }}</td>
            <td class="mono">{{ vehicleOf(i.vehicleId)?.plate ?? '—' }}</td>
            <td>{{ i.inspectionType }}</td>
            <td class="num">{{ i.mileage ?? '—' }}</td>
            <td class="num">{{ i.fuelLevel ?? '—' }}</td>
            <td>{{ i.hasDamage ? 'Si' : 'No' }}</td>
            <td>{{ i.customerSigned ? 'Si' : 'No' }}</td>
            <td :title="dateTime(i.createdAt)">{{ i.createdAt.slice(0, 16).replace('T', ' ') }}</td>
          </tr>
        </tbody>
      </table>
      <p v-if="inspections.length === 0" class="empty">Sin inspecciones.</p>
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
</style>
