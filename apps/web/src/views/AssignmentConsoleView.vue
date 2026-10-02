<script setup lang="ts">
/**
 * Consola de asignaciones: asigna items de orden a personal VALET/DRIVER y
 * avanza su estado. El rol del empleado lo valida la base por trigger.
 */

import { computed, onMounted, reactive, ref } from 'vue';
import { storeToRefs } from 'pinia';
import type { AssignmentRole, AssignmentStatus } from '@valetparking/shared';
import StatusBadge from '@/components/StatusBadge.vue';
import { useDataStore } from '@/stores/data';
import { useOpsAction } from '@/composables/useOpsAction';
import { createAssignment, listStaffOptions, setAssignmentStatus, type StaffOption } from '@/data/operations';
import { dateTime } from '@/lib/format';

const store = useDataStore();
const { dataset } = storeToRefs(store);
const { busy, error, notice, run, clear } = useOpsAction();

const live = store.live;

const NEXT_STATUS: Partial<Record<AssignmentStatus, AssignmentStatus>> = {
  ASSIGNED: 'ACCEPTED',
  ACCEPTED: 'IN_PROGRESS',
  IN_PROGRESS: 'COMPLETED',
  PENDING: 'ASSIGNED',
};

const NEXT_LABEL: Partial<Record<AssignmentStatus, string>> = {
  ASSIGNED: 'Aceptar',
  ACCEPTED: 'Iniciar',
  IN_PROGRESS: 'Completar',
  PENDING: 'Asignar',
};

const staff = ref<StaffOption[]>([]);

onMounted(async () => {
  if (!live) return;
  try {
    staff.value = await listStaffOptions();
  } catch (cause) {
    error.value = String(cause);
  }
});

const form = reactive({
  orderItemId: '',
  staffId: '',
  assignmentRole: 'VALET' as AssignmentRole,
});

const serviceOf = (id: string) => dataset.value.services.find((s) => s.id === id);

const assignableItems = computed(() => {
  const rows: { itemId: string; label: string }[] = [];
  for (const order of dataset.value.orders) {
    if (order.status === 'CANCELLED') continue;
    for (const item of order.items) {
      const service = serviceOf(item.serviceId);
      rows.push({
        itemId: item.id,
        label: `${order.orderNumber} · ${service?.name ?? item.serviceId.slice(0, 8)}`,
      });
    }
  }
  return rows;
});

const assignments = computed(() =>
  [...dataset.value.assignments].sort((a, b) => (b.assignedAt ?? '').localeCompare(a.assignedAt ?? '')).slice(0, 60),
);

const staffOf = (id: string) => staff.value.find((s) => s.id === id) ?? dataset.value.users.find((u) => u.id === id);
const orderOfItem = (itemId: string) => {
  for (const order of dataset.value.orders) {
    if (order.items.some((i) => i.id === itemId)) return order;
  }
  return undefined;
};

async function submit(): Promise<void> {
  if (!form.orderItemId || !form.staffId) return;
  const created = await run(
    () =>
      createAssignment({
        orderItemId: form.orderItemId,
        staffId: form.staffId,
        assignmentRole: form.assignmentRole,
      }),
    'Asignacion creada',
  );
  if (created) {
    form.orderItemId = '';
    form.staffId = '';
  }
}

async function advance(id: string, current: AssignmentStatus): Promise<void> {
  const next = NEXT_STATUS[current];
  if (!next) return;
  await run(() => setAssignmentStatus(id, next), `Asignacion: ${next}`);
}
</script>

<template>
  <section class="stack">
    <p v-if="!live" class="banner banner--info">
      Las acciones operativas requieren el modo live (Supabase configurado).
    </p>

    <article class="card">
      <header class="card__head">
        <h2>Asignar personal</h2>
        <span class="card__hint">Solo VALET / DRIVER</span>
      </header>

      <form class="form" @submit.prevent="submit">
        <div class="form-grid">
          <label class="field">
            <span class="field__label">Item de orden</span>
            <select v-model="form.orderItemId" class="input" required>
              <option value="" disabled>Selecciona item</option>
              <option v-for="it in assignableItems" :key="it.itemId" :value="it.itemId">
                {{ it.label }}
              </option>
            </select>
          </label>
          <label class="field">
            <span class="field__label">Empleado</span>
            <select v-model="form.staffId" class="input" required>
              <option value="" disabled>Selecciona empleado</option>
              <option v-for="s in staff" :key="s.id" :value="s.id">
                {{ s.name }} {{ s.lastName }} · {{ s.role }}
              </option>
            </select>
          </label>
          <label class="field">
            <span class="field__label">Rol de la asignacion</span>
            <select v-model="form.assignmentRole" class="input">
              <option value="VALET">VALET</option>
              <option value="DRIVER">DRIVER</option>
            </select>
          </label>
        </div>
        <div class="btn-row">
          <button type="submit" class="btn btn--primary" :disabled="busy || !live || !form.orderItemId || !form.staffId">
            {{ busy ? 'Guardando...' : 'Asignar' }}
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
            <th>Empleado</th>
            <th>Rol</th>
            <th>Estado</th>
            <th>Asignada</th>
            <th>Accion</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="a in assignments" :key="a.id">
            <td class="mono">{{ orderOfItem(a.orderItemId)?.orderNumber ?? '—' }}</td>
            <td>
              {{ staffOf(a.staffId)?.name }} {{ staffOf(a.staffId)?.lastName }}
            </td>
            <td>{{ a.assignmentRole }}</td>
            <td><StatusBadge :status="a.status" /></td>
            <td :title="a.assignedAt ? dateTime(a.assignedAt) : ''">
              {{ a.assignedAt?.slice(0, 16).replace('T', ' ') ?? '—' }}
            </td>
            <td>
              <button
                v-if="NEXT_STATUS[a.status]"
                type="button"
                class="btn btn--tiny"
                :disabled="busy || !live"
                @click="advance(a.id, a.status)"
              >
                {{ NEXT_LABEL[a.status] }}
              </button>
            </td>
          </tr>
        </tbody>
      </table>
      <p v-if="assignments.length === 0" class="empty">Sin asignaciones.</p>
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
