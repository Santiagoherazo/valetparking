<script setup lang="ts">
/**
 * Estacion de trabajo del VALET: sus asignaciones de traslado.
 *
 * Vista minima: solo lo que este valet tiene asignado, con un boton para
 * avanzar el estado (Aceptar -> Iniciar -> Finalizar).
 */

import { computed } from 'vue';
import { storeToRefs } from 'pinia';
import type { AssignmentStatus } from '@valetparking/shared';
import StatusBadge from '@/components/StatusBadge.vue';
import { useAuthStore } from '@/stores/auth';
import { useDataStore } from '@/stores/data';
import { useOpsAction } from '@/composables/useOpsAction';
import { setAssignmentStatus } from '@/core/operations';

const auth = useAuthStore();
const store = useDataStore();
const { dataset } = storeToRefs(store);
const { busy, error, notice, run, clear } = useOpsAction();

const NEXT: Partial<Record<AssignmentStatus, AssignmentStatus>> = {
  ASSIGNED: 'ACCEPTED',
  ACCEPTED: 'IN_PROGRESS',
  IN_PROGRESS: 'COMPLETED',
};

const ACTION: Partial<Record<AssignmentStatus, string>> = {
  ASSIGNED: 'Aceptar',
  ACCEPTED: 'Iniciar',
  IN_PROGRESS: 'Finalizar',
};

const mine = computed(() =>
  dataset.value.assignments
    .filter((a) => a.staffId === auth.profile?.id)
    .sort((a, b) => (b.assignedAt ?? '').localeCompare(a.assignedAt ?? '')),
);

const open = computed(() => mine.value.filter((a) => a.status !== 'COMPLETED' && a.status !== 'CANCELLED'));
const done = computed(() => mine.value.filter((a) => a.status === 'COMPLETED' || a.status === 'CANCELLED'));

function orderOf(orderId: string) {
  return dataset.value.orders.find((o) => o.id === orderId);
}

function vehiclePlate(orderId: string): string {
  const order = orderOf(orderId);
  if (!order) return '—';
  return dataset.value.vehicles.find((v) => v.id === order.vehicleId)?.plate ?? '—';
}

async function advance(id: string, current: AssignmentStatus): Promise<void> {
  const next = NEXT[current];
  if (!next) return;
  await run(() => setAssignmentStatus(id, next), `Asignacion: ${next}`);
}
</script>

<template>
  <section class="stack">
    <header class="role-head">
      <div>
        <p class="role-head__eyebrow">Valet</p>
        <h1>Mis traslados</h1>
        <p class="role-head__sub">Vehiculos asignados a ti. Acepta, inicia y finaliza cada servicio.</p>
      </div>
      <div class="role-head__stat">
        <strong>{{ open.length }}</strong>
        <span>pendientes</span>
      </div>
    </header>

    <p v-if="!store.live" class="banner banner--info">
      Las acciones operativas requieren el modo live (Supabase configurado).
    </p>
    <p v-if="error" class="banner banner--error">{{ error }}</p>
    <p v-else-if="notice" class="banner banner--ok">{{ notice }}</p>

    <article class="card">
      <header class="card__head">
        <h2>Asignaciones abiertas</h2>
        <span class="card__hint">Orden · vehiculo · estado</span>
      </header>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Orden</th>
              <th>Vehiculo</th>
              <th>Rol</th>
              <th>Estado</th>
              <th>Accion</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="a in open" :key="a.id">
              <td class="mono">{{ orderOf(a.orderId)?.orderNumber ?? '—' }}</td>
              <td class="mono">{{ vehiclePlate(a.orderId) }}</td>
              <td>{{ a.assignmentRole }}</td>
              <td><StatusBadge :status="a.status" /></td>
              <td>
                <button
                  v-if="NEXT[a.status]"
                  type="button"
                  class="btn btn--tiny btn--primary"
                  :disabled="busy || !store.live"
                  @click="advance(a.id, a.status)"
                >
                  {{ ACTION[a.status] }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
        <p v-if="open.length === 0" class="empty">No tienes traslados pendientes.</p>
      </div>
    </article>

    <details v-if="done.length" class="card">
      <summary class="card__hint">Historial reciente ({{ done.length }})</summary>
      <div class="table-wrap" style="margin-top: 0.7rem">
        <table>
          <thead>
            <tr>
              <th>Orden</th>
              <th>Vehiculo</th>
              <th>Estado</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="a in done.slice(0, 15)" :key="a.id">
              <td class="mono">{{ orderOf(a.orderId)?.orderNumber ?? '—' }}</td>
              <td class="mono">{{ vehiclePlate(a.orderId) }}</td>
              <td><StatusBadge :status="a.status" /></td>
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
