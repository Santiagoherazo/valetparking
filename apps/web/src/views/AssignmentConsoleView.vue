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
import StatRail from '@/components/ui/StatRail.vue';
import BottomSheet from '@/components/ui/BottomSheet.vue';
import PlateTag from '@/components/PlateTag.vue';
import CarTop from '@/components/CarTop.vue';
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

const assignableOptions = computed(() =>
  assignableItems.value.map((it) => ({ value: it.itemId, label: it.label })),
);

const staffOptions = computed(() =>
  staff.value.map((s) => ({
    value: s.id,
    label: `${s.name} ${s.lastName ?? ''}`.trim(),
    hint: s.roles.join(' + '),
  })),
);

const assignments = computed(() =>
  [...dataset.value.assignments].sort((a, b) => (b.assignedAt ?? '').localeCompare(a.assignedAt ?? '')).slice(0, 60),
);

const showForm = ref(false);
const limit = ref(25);
const visibleAssignments = computed(() => assignments.value.slice(0, limit.value));
const vehicleOfOrder = (itemId: string) => {
  const vid = orderOfItem(itemId)?.vehicleId;
  return vid ? dataset.value.vehicles.find((v) => v.id === vid) : undefined;
};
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
    showForm.value = false;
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
    <Card tone="ink" :level="1" icon="user-cog" title="Consola de asignaciones" hint="Reparto de servicios y seguimiento por empleado.">
      <template #actions>
        <UiButton variant="ghost" size="sm" icon="x" @click="clear">Limpiar mensajes</UiButton>
      </template>
      <div class="hero">
        <p class="hero__num">
          {{ assignments.filter((a) => a.status === 'ASSIGNED' || a.status === 'ACCEPTED' || a.status === 'IN_PROGRESS').length }}
        </p>
        <p class="hero__label">asignaciones en curso</p>
      </div>
      <StatRail>
        <StatTile
          label="Sin aceptar"
          :value="assignments.filter((a) => a.status === 'PENDING').length"
          icon="inbox"
          :tone="assignments.filter((a) => a.status === 'PENDING').length ? 'warn' : 'neutral'"
        />
        <StatTile
          label="Completadas"
          :value="assignments.filter((a) => a.status === 'COMPLETED').length"
          icon="circle-check"
          tone="good"
        />
        <StatTile label="Personal disponible" :value="staff.length" icon="users" tone="neutral" />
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
      <p class="list__count">{{ assignments.length }} asignaciones</p>
      <ul v-if="assignments.length" class="task-list">
        <li v-for="a in visibleAssignments" :key="a.id" class="task">
          <div class="task__top">
            <div class="task__ident">
              <PlateTag
                v-if="vehicleOfOrder(a.orderItemId)"
                class="task__plate"
                size="lg"
                :plate="vehicleOfOrder(a.orderItemId)?.plate ?? '—'"
              />
              <p class="task__name">
                <Icon :name="a.assignmentRole === 'VALET' ? 'user' : 'car'" :size="14" />
                {{ staffOf(a.staffId)?.name }} {{ staffOf(a.staffId)?.lastName }}
              </p>
              <p class="task__meta">
                <span class="mono">{{ orderOfItem(a.orderItemId)?.orderNumber ?? '—' }}</span>
                <span class="role">{{ a.assignmentRole }}</span>
                <span :title="a.assignedAt ? dateTime(a.assignedAt) : ''">
                  {{ a.assignedAt?.slice(0, 16).replace('T', ' ') ?? '—' }}
                </span>
              </p>
            </div>
            <div class="task__side">
              <CarTop class="task__car" />
              <StatusBadge :status="a.status" />
            </div>
          </div>

          <div class="task__act">
            <UiButton
              v-if="NEXT_STATUS[a.status]"
              class="tap"
              variant="primary"
              size="lg"
              full-width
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

      <UiButton v-if="assignments.length > limit" variant="outline" full-width @click="limit += 25">
        Ver más ({{ assignments.length - limit }} restantes)
      </UiButton>

      <EmptyState
        v-if="!assignments.length"
        title="Sin asignaciones."
        hint="Reparte un item de orden a un empleado con el botón Nueva asignación."
        icon="user-cog"
        tone="info"
      />
    </div>

    <button type="button" class="fab" :disabled="!live" @click="showForm = true">
      <Icon name="plus" :size="18" />
      Nueva asignación
    </button>

    <BottomSheet v-model="showForm" title="Nueva asignación">
      <form class="form" novalidate @submit.prevent="submit">
        <p class="hint-note">{{ assignableItems.length }} items de orden disponibles · Solo VALET / DRIVER</p>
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
      </form>
      <template #footer>
        <UiButton variant="primary" size="lg" icon="user-cog" full-width :loading="busy" :disabled="!live" @click="submit">
          {{ busy ? 'Guardando...' : 'Asignar' }}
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

/* ------------------------------ Fila de trabajo ----------------------------- */

.task-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}

.task {
  flex-direction: column;
  align-items: stretch;
  display: flex;
  gap: 0.6rem 0.8rem;
  padding: 0.8rem 0.9rem;
  border: 1px solid transparent;
  border-radius: var(--radius-lg);
  background: var(--surface-2);
}

:root[data-theme='dark'] .task {
  border-color: var(--border);
}

.task__avatar {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  flex: none;
  border-radius: 50%;
  background: var(--accent-soft);
  color: var(--accent-text);
}

.task__ident {
  flex: 1 1 190px;
  min-width: 0;
}

/* Aqui la persona es el sujeto de la fila: el nombre pesa mas que la orden. */
.task__name {
  font-size: 0.95rem;
  font-weight: 700;
  color: var(--text);
}

.task__meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.4rem;
  font-size: 0.76rem;
  color: var(--muted);
}

.role {
  display: inline-block;
  padding: 0.1rem 0.55rem;
  border-radius: var(--radius-pill);
  background: var(--surface-3);
  font-size: 0.64rem;
  font-weight: 700;
  letter-spacing: 0.06em;
  color: var(--text-2);
}

.task__when {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
  min-width: 0;
}

.task__value {
  font-family: var(--mono);
  font-size: 0.8rem;
  color: var(--text-2);
}

.task__act {
  margin-left: auto;
  display: flex;
  align-items: center;
}

.task__idle {
  font-size: 0.8rem;
  color: var(--muted);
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

.task__top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.6rem;
  width: 100%;
}

.task__side {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 0.4rem;
  flex: none;
}

.task__car {
  width: 22px;
  height: auto;
}

.task__plate {
  display: inline-block;
  margin-bottom: 0.4rem;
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
