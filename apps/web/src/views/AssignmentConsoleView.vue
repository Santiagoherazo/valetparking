<script setup lang="ts">
/**
 * Consola de asignaciones: asigna items de orden a personal VALET/DRIVER y
 * avanza su estado. El rol del empleado lo valida la base por trigger.
 */

import { computed, onMounted, reactive, ref } from 'vue';
import { storeToRefs } from 'pinia';
import type { AssignmentRole, AssignmentStatus } from '@valetparking/shared';
import Icon from '@/components/Icon.vue';
import StatusBadge from '@/components/StatusBadge.vue';
import UiButton from '@/components/ui/Button.vue';
import Card from '@/components/ui/Card.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import SearchSelect from '@/components/SearchSelect.vue';
import StatTile from '@/components/ui/StatTile.vue';
import { useDataStore } from '@/stores/data';
import { useOpsAction } from '@/composables/useOpsAction';
import { createAssignment, listStaffOptions, setAssignmentStatus, type StaffOption } from '@/core/operations';
import { dateTime } from '@/lib/format';
import { required } from '@/lib/validation';

const store = useDataStore();
const { dataset } = storeToRefs(store);
const { busy, error, notice, invalidKeys, validate, run, clear } = useOpsAction();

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
    if (order.status === 'CANCELLED' || order.status === 'COMPLETED') continue;
    for (const item of order.items) {
      // No se asignan items ya cancelados o completados dentro de una orden
      // todavia abierta.
      if (item.status !== 'ACTIVE') continue;
      const service = serviceOf(item.serviceId);
      rows.push({
        itemId: item.id,
        label: `${order.orderNumber} · ${service?.name ?? item.serviceId.slice(0, 8)}`,
      });
    }
  }
  return rows;
});

const assignableOptions = computed(() =>
  assignableItems.value.map((it) => ({ value: it.itemId, label: it.label })),
);

const staffOptions = computed(() =>
  staff.value.map((s) => ({
    value: s.id,
    label: `${s.name} ${s.lastName ?? ''}`.trim(),
    hint: s.role,
  })),
);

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
  if (
    !validate([
      required('orderItemId', 'Item de orden', form.orderItemId),
      required('staffId', 'Empleado', form.staffId),
    ])
  ) {
    return;
  }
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
    <Card
      :level="1"
      icon="user-cog"
      title="Consola de asignaciones"
      hint="Reparto de servicios de orden y seguimiento por empleado."
    >
      <div class="stats">
        <StatTile
          label="Sin aceptar"
          :value="assignments.filter((a) => a.status === 'PENDING').length"
          icon="inbox"
          :tone="assignments.filter((a) => a.status === 'PENDING').length ? 'warn' : 'neutral'"
          hint="Por asignar"
        />
        <StatTile
          label="En curso"
          :value="
            assignments.filter(
              (a) => a.status === 'ASSIGNED' || a.status === 'ACCEPTED' || a.status === 'IN_PROGRESS',
            ).length
          "
          icon="timer"
          tone="accent"
          hint="Aceptadas o ejecutandose"
        />
        <StatTile
          label="Completadas"
          :value="assignments.filter((a) => a.status === 'COMPLETED').length"
          icon="circle-check"
          tone="good"
          hint="Servicios cerrados"
        />
        <StatTile
          label="Personal disponible"
          :value="staff.length"
          icon="users"
          tone="neutral"
          hint="Solo VALET / DRIVER"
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

    <Card
      icon="user-cog"
      title="Asignar personal"
      :hint="`${assignableItems.length} items de orden disponibles`"
    >
      <template #actions>
        <span class="hint-note">Solo VALET / DRIVER</span>
      </template>
      <form class="form" novalidate @submit.prevent="submit">
        <div class="form-grid">
          <label class="field" :class="{ 'field--invalid': invalidKeys.includes('orderItemId') }">
            <span class="field__label">Item de orden</span>
            <SearchSelect
              v-model="form.orderItemId"
              :options="assignableOptions"
              placeholder="Buscar orden…"
              aria-label="Item de orden"
            />
          </label>
          <label class="field" :class="{ 'field--invalid': invalidKeys.includes('staffId') }">
            <span class="field__label">Empleado</span>
            <SearchSelect
              v-model="form.staffId"
              :options="staffOptions"
              placeholder="Buscar empleado…"
              aria-label="Empleado"
            />
          </label>
          <label class="field">
            <span class="field__label">Rol de la asignación</span>
            <select v-model="form.assignmentRole" class="input">
              <option value="VALET">VALET</option>
              <option value="DRIVER">DRIVER</option>
            </select>
          </label>
        </div>
        <UiButton
          type="submit"
          variant="primary"
          size="lg"
          icon="user-cog"
          :loading="busy"
          :disabled="!live"
        >
          {{ busy ? 'Guardando...' : 'Asignar' }}
        </UiButton>
      </form>
    </Card>

    <Card icon="users" title="Cuadro de asignaciones" :hint="`${assignments.length} asignaciones`">
      <ul v-if="assignments.length" class="task-list">
        <li v-for="a in assignments" :key="a.id" class="task">
          <span class="task__avatar">
            <Icon :name="a.assignmentRole === 'VALET' ? 'user' : 'car'" :size="16" />
          </span>

          <div class="task__ident">
            <p class="task__name">{{ staffOf(a.staffId)?.name }} {{ staffOf(a.staffId)?.lastName }}</p>
            <p class="task__meta">
              <span class="mono">{{ orderOfItem(a.orderItemId)?.orderNumber ?? '—' }}</span>
              <span class="role">{{ a.assignmentRole }}</span>
            </p>
          </div>

          <div class="task__when">
            <span class="task__label">Asignada</span>
            <span class="task__value" :title="a.assignedAt ? dateTime(a.assignedAt) : ''">
              {{ a.assignedAt?.slice(0, 16).replace('T', ' ') ?? '—' }}
            </span>
          </div>

          <StatusBadge :status="a.status" />

          <div class="task__act">
            <UiButton
              v-if="NEXT_STATUS[a.status]"
              class="tap"
              variant="primary"
              size="lg"
              :icon="
                a.status === 'PENDING'
                  ? 'user-cog'
                  : a.status === 'ASSIGNED'
                    ? 'check'
                    : a.status === 'ACCEPTED'
                      ? 'play'
                      : 'circle-check'
              "
              :disabled="busy || !live"
              @click="advance(a.id, a.status)"
            >
              {{ NEXT_LABEL[a.status] }}
            </UiButton>
            <p v-else class="task__idle">Sin acción pendiente</p>
          </div>
        </li>
      </ul>

      <EmptyState
        v-else
        title="Sin asignaciones."
        hint="Reparte un item de orden a un empleado para que empiece a trabajar."
        icon="user-cog"
        tone="info"
      >
        <UiButton
          variant="primary"
          size="sm"
          icon="user-cog"
          :disabled="busy || !live"
          @click="submit"
        >
          Asignar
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

.hint-note {
  font-size: 0.72rem;
  color: var(--muted);
}

/* ------------------------------ Fila de trabajo ----------------------------- */

.task-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.task {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.5rem 0.75rem;
  padding: 0.6rem 0.7rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--surface-2);
}

.task__avatar {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  flex: none;
  border-radius: 50%;
  background: var(--accent-soft);
  border: 1px solid var(--accent-line);
  color: var(--accent);
}

.task__ident {
  flex: 1 1 190px;
  min-width: 0;
}

/* Aqui la persona es el sujeto de la fila: el nombre pesa mas que la orden. */
.task__name {
  font-size: 0.92rem;
  font-weight: 600;
  color: var(--text);
}

.task__meta {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.72rem;
  color: var(--muted);
}

.role {
  display: inline-block;
  padding: 0.02rem 0.35rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--surface-3);
  font-size: 0.62rem;
  letter-spacing: 0.06em;
  color: var(--text-2);
}

.task__when {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
  min-width: 0;
}

.task__label {
  font-size: 0.63rem;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
}

.task__value {
  font-family: var(--mono);
  font-size: 0.76rem;
  color: var(--text-2);
}

.task__act {
  margin-left: auto;
  display: flex;
  align-items: center;
}

.task__idle {
  font-size: 0.76rem;
  color: var(--muted);
}

/* Objetivo tactil de campo: la accion que desbloquea el flujo se opera con el pulgar. */
.tap {
  min-height: 44px;
  min-width: 44px;
}

@media (max-width: 640px) {
  .task {
    align-items: flex-start;
  }

  .task__act {
    width: 100%;
    margin-left: 0;
  }

  .task__act > * {
    flex: 1 1 auto;
  }
}
</style>
