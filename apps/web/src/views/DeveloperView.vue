<script setup lang="ts">
/**
 * Panel de desarrollo (solo DEVELOPER): activar/desactivar modulos, decidir que
 * roles los ven y consultar la bitacora de auditoria.
 *
 * El catalogo de modulos llega por el dataset (se refresca en vivo). Las
 * escrituras pasan por RPC (`set_module_active`/`set_module_role`) que exigen el
 * permiso `modules.manage`; la lectura de la bitacora exige `audit.view`.
 */

import { computed, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import Icon from '@/components/Icon.vue';
import type { IconName } from '@/components/Icon.vue';
import UiButton from '@/components/ui/Button.vue';
import Card from '@/components/ui/Card.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import { useDataStore } from '@/stores/data';
import {
  listAuditLog,
  setAppSetting,
  setModuleActive,
  setModuleRole,
  type AuditLogRecord,
} from '@/core/operations';
import { useOpsAction } from '@/composables/useOpsAction';

type Tab = 'modules' | 'audit';

const TABS: { id: Tab; label: string; icon: IconName }[] = [
  { id: 'modules', label: 'Módulos', icon: 'settings' },
  { id: 'audit', label: 'Auditoría', icon: 'file' },
];

const route = useRoute();
const router = useRouter();
const store = useDataStore();
const { run } = useOpsAction();

function tabFromQuery(): Tab {
  return route.query.tab === 'audit' ? 'audit' : 'modules';
}
const tab = ref<Tab>(tabFromQuery());
watch(
  () => route.query.tab,
  () => {
    tab.value = tabFromQuery();
  },
);
watch(tab, (value) => {
  if (route.query.tab !== value) {
    void router.replace({ query: { ...route.query, tab: value } });
  }
});

const modules = computed(() => store.dataset.modules ?? []);
const roles = computed(() => store.dataset.roles ?? []);

/* --------------------------- Apariencia recepcion ------------------------- */

/** Modos disponibles para el formulario de recepcion (clave `reception_layout`). */
const LAYOUT_OPTIONS: { id: string; label: string; hint: string; icon: IconName }[] = [
  {
    id: 'steps',
    label: '4 pasos',
    hint: 'Asistente con barra de progreso y un paso por pantalla.',
    icon: 'chevron-right',
  },
  {
    id: 'page',
    label: 'De corrido',
    hint: 'Todo el formulario en una sola pantalla continua.',
    icon: 'file',
  },
  {
    id: 'accordion',
    label: 'Acordeón',
    hint: 'Secciones plegables que se abren solas al avanzar.',
    icon: 'chevron-down',
  },
];

const receptionLayout = computed(() => store.dataset.settings?.reception_layout ?? 'steps');

async function setReceptionLayout(value: string): Promise<void> {
  if (value === receptionLayout.value) return;
  busy.value = 'layout';
  actionError.value = null;
  actionOk.value = null;
  try {
    await run(() => setAppSetting('reception_layout', value), 'Apariencia de recepción actualizada');
  } catch (error) {
    actionError.value = describe(error);
  } finally {
    busy.value = null;
  }
}

const busy = ref<string | null>(null);
const actionError = ref<string | null>(null);
const actionOk = ref<string | null>(null);

function describe(error: unknown): string {
  return error instanceof Error ? error.message : 'Ocurrió un error inesperado';
}

async function toggleActive(key: string, active: boolean): Promise<void> {
  busy.value = `active:${key}`;
  actionError.value = null;
  actionOk.value = null;
  try {
    await run(
      () => setModuleActive(key, active),
      active ? 'Módulo activado' : 'Módulo desactivado',
      {
        action: active ? 'module.activate' : 'module.deactivate',
        module: 'modules',
        entityType: 'module',
        entityId: key,
        detail: { isActive: active },
        kind: 'user_action',
        status: 'success',
      },
    );
  } catch (error) {
    actionError.value = describe(error);
  } finally {
    busy.value = null;
  }
}

async function toggleRole(key: string, role: string, enabled: boolean): Promise<void> {
  busy.value = `role:${key}:${role}`;
  actionError.value = null;
  actionOk.value = null;
  try {
    await run(
      () => setModuleRole(key, role, enabled),
      enabled ? 'Rol mostrado' : 'Rol ocultado',
      {
        action: enabled ? 'module.show_to_role' : 'module.hide_from_role',
        module: 'modules',
        entityType: 'module',
        entityId: key,
        detail: { role, enabled },
        kind: 'user_action',
        status: 'success',
      },
    );
  } catch (error) {
    actionError.value = describe(error);
  } finally {
    busy.value = null;
  }
}

function roleLabel(code: string): string {
  return roles.value.find((r) => r.code === code)?.name ?? code;
}

/* ------------------------------- Auditoria -------------------------------- */

const auditRows = ref<AuditLogRecord[]>([]);
const auditLoading = ref(false);
const auditError = ref<string | null>(null);
const auditHasMore = ref(false);
const PAGE_SIZE = 100;

const filters = reactive({
  status: '',
  kind: '',
  module: '',
  search: '',
});

const moduleOptions = computed(() => modules.value.map((m) => ({ key: m.key, label: m.label })));

async function loadAudit(append = false): Promise<void> {
  auditLoading.value = true;
  auditError.value = null;
  try {
    const last = auditRows.value[auditRows.value.length - 1];
    const before = append && last ? last.createdAt : null;
    const rows = await listAuditLog({
      limit: PAGE_SIZE,
      before,
      status: (filters.status || null) as 'success' | 'error' | null,
      kind: (filters.kind || null) as 'user_action' | 'process' | 'system' | null,
      module: filters.module || null,
      search: filters.search.trim() || null,
    });
    auditRows.value = append ? [...auditRows.value, ...rows] : rows;
    auditHasMore.value = rows.length === PAGE_SIZE;
  } catch (error) {
    auditError.value = describe(error);
  } finally {
    auditLoading.value = false;
  }
}

function fmt(iso: string): string {
  try {
    return new Date(iso).toLocaleString('es-CO', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      timeZone: 'America/Bogota',
    });
  } catch {
    return iso;
  }
}

function actorName(row: AuditLogRecord): string {
  if (!row.actor) return '—';
  const full = `${row.actor.name} ${row.actor.lastName}`.trim();
  return full || '—';
}

watch(tab, (value) => {
  if (value === 'audit' && auditRows.value.length === 0) void loadAudit();
});
void loadAudit(tab.value === 'audit');
</script>

<template>
  <section class="dev">
    <header class="dev__head">
      <div class="dev__title">
        <span class="dev__icon"><Icon name="wrench" :size="20" /></span>
        <div>
          <p class="dev__eyebrow">Desarrollador</p>
          <h1>Panel de desarrollo</h1>
          <p class="dev__sub">Controla los módulos de la plataforma y revisa la auditoría.</p>
        </div>
      </div>
      <nav class="dev__tabs" aria-label="Secciones de desarrollo">
        <button
          v-for="item in TABS"
          :key="item.id"
          type="button"
          class="dev__tab"
          :class="{ 'dev__tab--on': tab === item.id }"
          :aria-current="tab === item.id ? 'page' : undefined"
          @click="tab = item.id"
        >
          <Icon :name="item.icon" :size="16" />
          {{ item.label }}
        </button>
      </nav>
    </header>

    <p v-if="actionError" class="dev__alert dev__alert--error">{{ actionError }}</p>

    <!-- Modulos -->
    <template v-if="tab === 'modules'">
      <Card
        level="2"
        icon="wrench"
        title="Apariencia de la recepción"
        hint="Cómo se muestra el formulario al recibir un vehículo. Se aplica a todos los dispositivos."
      >
        <div class="layout__options">
          <button
            v-for="opt in LAYOUT_OPTIONS"
            :key="opt.id"
            type="button"
            class="layout__opt"
            :class="{ 'layout__opt--on': receptionLayout === opt.id }"
            :disabled="busy === 'layout'"
            @click="setReceptionLayout(opt.id)"
          >
            <span class="layout__opt-head">
              <Icon :name="opt.icon" :size="16" />
              <span class="layout__opt-label">{{ opt.label }}</span>
              <Icon v-if="receptionLayout === opt.id" name="check" :size="16" />
            </span>
            <span class="layout__opt-hint">{{ opt.hint }}</span>
          </button>
        </div>
      </Card>

      <Card
        level="2"
        icon="settings"
        title="Módulos"
        :hint="`${modules.length} módulos. Actívalos y elige qué roles los ven.`"
      >
        <EmptyState
          v-if="modules.length === 0"
          icon="settings"
          title="Sin módulos"
          hint="El catálogo de módulos no llegó del servidor."
        />
        <ul v-else class="mods">
          <li v-for="mod in modules" :key="mod.key" class="mods__row" :class="{ 'mods__row--off': !mod.isActive }">
            <div class="mods__info">
              <span class="mods__icon"><Icon :name="(mod.icon as IconName | null) || 'boxes'" :size="16" /></span>
              <div>
                <p class="mods__label">
                  {{ mod.label }}
                  <code class="mods__key">{{ mod.key }}</code>
                </p>
                <p v-if="mod.description" class="mods__desc">{{ mod.description }}</p>
              </div>
            </div>

            <div class="mods__roles">
              <button
                v-for="role in roles"
                :key="role.code"
                type="button"
                class="chip"
                :class="{ 'chip--on': mod.roles.includes(role.code), 'chip--locked': role.code === 'DEVELOPER' }"
                :disabled="role.code === 'DEVELOPER' || busy === `role:${mod.key}:${role.code}`"
                :title="role.code === 'DEVELOPER' ? 'El desarrollador siempre ve todo' : `Mostrar a ${roleLabel(role.code)}`"
                @click="toggleRole(mod.key, role.code, !mod.roles.includes(role.code))"
              >
                {{ roleLabel(role.code) }}
              </button>
            </div>

            <div class="mods__switch">
              <UiButton
                :variant="mod.isActive ? 'primary' : 'outline'"
                size="sm"
                :loading="busy === `active:${mod.key}`"
                :icon="mod.isActive ? 'check' : 'x'"
                @click="toggleActive(mod.key, !mod.isActive)"
              >
                {{ mod.isActive ? 'Activo' : 'Inactivo' }}
              </UiButton>
            </div>
          </li>
        </ul>
      </Card>
    </template>

    <!-- Auditoria -->
    <template v-else>
      <Card level="2" icon="file" title="Auditoría" hint="Acciones de usuario y procesos, con su resultado.">
        <div class="filters">
          <input v-model="filters.search" class="filters__input" type="search" placeholder="Buscar acción, mensaje o entidad…" @keyup.enter="loadAudit(false)" />
          <select v-model="filters.kind" class="filters__input" @change="loadAudit(false)">
            <option value="">Todos los tipos</option>
            <option value="user_action">Acción de usuario</option>
            <option value="process">Proceso</option>
            <option value="system">Sistema</option>
          </select>
          <select v-model="filters.status" class="filters__input" @change="loadAudit(false)">
            <option value="">Todos los resultados</option>
            <option value="success">Éxito</option>
            <option value="error">Fallo</option>
          </select>
          <select v-model="filters.module" class="filters__input" @change="loadAudit(false)">
            <option value="">Todos los módulos</option>
            <option v-for="opt in moduleOptions" :key="opt.key" :value="opt.key">{{ opt.label }}</option>
            <option value="audit">Auditoría</option>
            <option value="modules">Módulos</option>
          </select>
          <UiButton variant="secondary" size="sm" icon="refresh" :loading="auditLoading" @click="loadAudit(false)">
            Actualizar
          </UiButton>
        </div>

        <p v-if="auditError" class="dev__alert dev__alert--error">{{ auditError }}</p>

        <EmptyState
          v-if="!auditLoading && auditRows.length === 0"
          icon="file"
          title="Sin eventos"
          hint="No hay eventos de auditoría para estos filtros."
        />
        <div v-else class="table-wrap">
          <table class="audit">
            <thead>
              <tr>
                <th>Cuándo</th>
                <th>Actor</th>
                <th>Tipo</th>
                <th>Acción</th>
                <th>Módulo</th>
                <th>Resultado</th>
                <th>Mensaje</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in auditRows" :key="row.id" :class="{ 'audit__row--error': row.status === 'error' }">
                <td class="audit__when">{{ fmt(row.createdAt) }}</td>
                <td>
                  <span class="audit__actor">{{ actorName(row) }}</span>
                  <span v-if="row.actorRole" class="audit__role">{{ row.actorRole }}</span>
                </td>
                <td>{{ row.kind }}</td>
                <td>
                  <code>{{ row.action }}</code>
                  <span v-if="row.entityId" class="audit__entity">{{ row.entityType }} · {{ row.entityId }}</span>
                </td>
                <td>{{ row.module || '—' }}</td>
                <td>
                  <span class="pill" :class="row.status === 'error' ? 'pill--error' : 'pill--ok'">
                    {{ row.status === 'error' ? 'Fallo' : 'Éxito' }}
                  </span>
                </td>
                <td class="audit__msg">{{ row.message || '—' }}</td>
              </tr>
            </tbody>
          </table>
          <div v-if="auditHasMore" class="audit__more">
            <UiButton variant="ghost" size="sm" :loading="auditLoading" @click="loadAudit(true)">
              Cargar más
            </UiButton>
          </div>
        </div>
      </Card>
    </template>
  </section>
</template>

<style scoped>
.dev {
  display: flex;
  flex-direction: column;
  gap: 1rem;
  padding: 1rem 0;
}

.dev__head {
  display: flex;
  flex-direction: column;
  gap: 0.9rem;
}

.dev__title {
  display: flex;
  align-items: center;
  gap: 0.8rem;
}

.dev__icon {
  display: grid;
  place-items: center;
  width: 46px;
  height: 46px;
  border-radius: var(--radius-pill);
  background: var(--accent-soft);
  color: var(--accent-text);
  flex: none;
}

.dev__eyebrow {
  font-size: 0.72rem;
  text-transform: uppercase;
  letter-spacing: 0.12em;
  color: var(--muted);
}

.dev__title h1 {
  font-size: 1.3rem;
  font-weight: 800;
  margin: 0.1rem 0;
}

.dev__sub {
  font-size: 0.85rem;
  color: var(--muted);
}

.dev__tabs {
  display: flex;
  gap: 0.4rem;
  flex-wrap: wrap;
}

.dev__tab {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  min-height: 2.2rem;
  padding: 0 0.9rem;
  border-radius: var(--radius-pill);
  border: 1px solid var(--border);
  background: var(--surface-2);
  color: inherit;
  font-weight: 700;
  cursor: pointer;
}

.dev__tab--on {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--on-accent);
}

.dev__alert {
  border-radius: var(--radius-md);
  padding: 0.6rem 0.8rem;
  font-size: 0.85rem;
  font-weight: 600;
}

.dev__alert--error {
  background: var(--danger-soft, #fee2e2);
  color: var(--danger-text, #991b1b);
}

.mods {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.mods__row {
  display: grid;
  grid-template-columns: minmax(0, 1.4fr) minmax(0, 1.6fr) auto;
  align-items: center;
  gap: 0.8rem;
  padding: 0.7rem 0.8rem;
  border-radius: var(--radius-md);
  background: var(--surface-2);
}

.mods__row--off {
  opacity: 0.65;
}

.mods__info {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  min-width: 0;
}

.mods__icon {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: var(--radius-pill);
  background: var(--accent-soft);
  color: var(--accent-text);
  flex: none;
}

.mods__label {
  font-weight: 700;
  display: flex;
  align-items: center;
  gap: 0.4rem;
  flex-wrap: wrap;
}

.mods__key {
  font-size: 0.7rem;
  color: var(--muted);
  background: var(--surface-3);
  border-radius: var(--radius-pill);
  padding: 0.1rem 0.5rem;
}

.mods__desc {
  font-size: 0.78rem;
  color: var(--muted);
}

.mods__roles {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem;
}

.chip {
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--muted);
  border-radius: var(--radius-pill);
  padding: 0.2rem 0.6rem;
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
}

.chip--on {
  background: var(--accent-soft);
  border-color: var(--accent);
  color: var(--accent-text);
}

.chip--locked {
  cursor: not-allowed;
  opacity: 0.7;
}

.layout__options {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr));
  gap: 0.5rem;
}

.layout__opt {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  text-align: left;
  padding: 0.7rem 0.8rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--surface);
  color: var(--text);
  cursor: pointer;
}

.layout__opt:disabled {
  cursor: progress;
  opacity: 0.7;
}

.layout__opt--on {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.layout__opt-head {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  font-weight: 700;
}

.layout__opt-label {
  flex: 1 1 auto;
}

.layout__opt-hint {
  font-size: 0.78rem;
  color: var(--muted);
}

.filters {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin-bottom: 0.8rem;
}

.filters__input {
  min-height: 2.2rem;
  padding: 0 0.7rem;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--surface);
  color: inherit;
  font: inherit;
}

.table-wrap {
  overflow-x: auto;
}

.audit {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.82rem;
}

.audit th,
.audit td {
  text-align: left;
  padding: 0.5rem 0.6rem;
  border-bottom: 1px solid var(--border);
  vertical-align: top;
}

.audit th {
  font-size: 0.72rem;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--muted);
}

.audit__row--error {
  background: var(--danger-soft, #fee2e2);
}

.audit__when {
  white-space: nowrap;
  color: var(--muted);
}

.audit__actor {
  font-weight: 700;
  display: block;
}

.audit__role,
.audit__entity {
  display: block;
  font-size: 0.72rem;
  color: var(--muted);
}

.audit__msg {
  max-width: 22rem;
}

.pill {
  display: inline-block;
  border-radius: var(--radius-pill);
  padding: 0.15rem 0.6rem;
  font-size: 0.72rem;
  font-weight: 700;
}

.pill--ok {
  background: var(--success-soft, #dcfce7);
  color: var(--success-text, #166534);
}

.pill--error {
  background: var(--danger-soft, #fee2e2);
  color: var(--danger-text, #991b1b);
}

@media (max-width: 760px) {
  .mods__row {
    grid-template-columns: 1fr;
  }
}
</style>
