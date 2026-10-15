<script setup lang="ts">
/**
 * Cronograma operativo (solo ADMIN/DEVELOPER).
 *
 * Calendario dinamico con vistas mes / semana / dia, navegacion como en
 * Google Calendar y edicion por modal. Cada entrada asocia una FECHA con un
 * TURNO, un PUESTO (estacion con su ubicacion) y una PERSONA con su rol.
 *
 * Se apoya en operaciones (list* / create* / update* / delete*) y en el
 * dataset vivo; su propio estado de escritura vive en `useOpsAction`.
 */

import { computed, onMounted, reactive, ref, watch } from 'vue';
import Icon from '@/components/Icon.vue';
import UiButton from '@/components/ui/Button.vue';
import Card from '@/components/ui/Card.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import SearchSelect from '@/components/SearchSelect.vue';
import type { SearchOption } from '@/components/SearchSelect.vue';
import { useOpsAction } from '@/composables/useOpsAction';
import { required } from '@/lib/validation';
import {
  createScheduleEntry,
  deleteScheduleEntry,
  listBranches,
  listScheduleEntries,
  listShifts,
  listStaffOptions,
  listStations,
  updateScheduleEntry,
  type BranchRecord,
  type ScheduleEntryRecord,
  type ShiftRecord,
  type StaffOption,
  type StationOption,
} from '@/core/operations';

const { busy, error, notice, invalidKeys, validate, run, clear } = useOpsAction();

type ViewMode = 'month' | 'week' | 'day';
const VIEWS: { id: ViewMode; label: string }[] = [
  { id: 'month', label: 'Mes' },
  { id: 'week', label: 'Semana' },
  { id: 'day', label: 'Día' },
];
const view = ref<ViewMode>('month');
const cursor = ref<Date>(startOfDay(new Date()));
const loading = ref(false);

/* ------------------------------- Catalogos -------------------------------- */

const branches = ref<BranchRecord[]>([]);
const shifts = ref<ShiftRecord[]>([]);
const stations = ref<StationOption[]>([]);
const staff = ref<StaffOption[]>([]);
const entries = ref<ScheduleEntryRecord[]>([]);

const branchById = computed(() => new Map(branches.value.map((b) => [b.id, b])));
const shiftById = computed(() => new Map(shifts.value.map((s) => [s.id, s])));
const stationById = computed(() => new Map(stations.value.map((s) => [s.id, s])));
const staffById = computed(() => new Map(staff.value.map((s) => [s.id, s])));

const activeShifts = computed(() => shifts.value.filter((s) => s.isActive));
const orderedShifts = computed(() =>
  [...activeShifts.value].sort((a, b) => a.startTime.localeCompare(b.startTime)),
);

const ROLES = ['VALET', 'KEY', 'BANCO'] as const;

/** Opciones con busqueda para el puesto (nombre + sede + ubicacion). */
const stationOptions = computed<SearchOption[]>(() =>
  [...stations.value]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((s) => {
      const branch = s.branchId ? branchById.value.get(s.branchId)?.name : '';
      const parts = [branch, s.code].filter(Boolean).join(' · ');
      const geo = s.latitude != null && s.longitude != null ? 'con ubicación' : 'sin ubicación';
      return { value: s.id, label: s.name, hint: `${parts} · ${geo}` };
    }),
);

/** Opciones con busqueda para la persona (nombre + roles). */
const staffOptions = computed<SearchOption[]>(() =>
  [...staff.value]
    .sort((a, b) => `${a.name} ${a.lastName}`.localeCompare(`${b.name} ${b.lastName}`))
    .map((u) => ({
      value: u.id,
      label: `${u.name} ${u.lastName}`.trim(),
      hint: u.roles.join(' / '),
    })),
);

/* ------------------------------ Colores turno ----------------------------- */

const SHIFT_COLORS = ['#d91e18', '#1f5fcc', '#0b7a54', '#8f5509', '#7a3fcc', '#0d8f8f'];

function shiftIndex(shiftId: string): number {
  const i = orderedShifts.value.findIndex((s) => s.id === shiftId);
  return i === -1 ? orderedShifts.value.length : i;
}
function shiftColor(shiftId: string): string {
  return SHIFT_COLORS[shiftIndex(shiftId) % SHIFT_COLORS.length] ?? '#d91e18';
}

/* ------------------------------ Fechas (util) ----------------------------- */

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}
function ymd(d: Date): string {
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}
function addDays(d: Date, n: number): Date {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}
function startOfMonth(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}
function startOfWeek(d: Date): Date {
  const day = (d.getDay() + 6) % 7; // lunes = 0
  return addDays(startOfDay(d), -day);
}
function isSameDay(a: Date, b: Date): boolean {
  return ymd(a) === ymd(b);
}

const today = startOfDay(new Date());
const WEEKDAYS = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
const MONTHS = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
];

/* -------------------------------- Vistas ---------------------------------- */

const monthDays = computed<Date[]>(() => {
  const start = startOfWeek(startOfMonth(cursor.value));
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
});
const weekDays = computed<Date[]>(() => {
  const start = startOfWeek(cursor.value);
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
});

const range = computed(() => {
  if (view.value === 'month') {
    const days = monthDays.value;
    return {
      from: ymd(days[0] ?? cursor.value),
      to: ymd(days[days.length - 1] ?? cursor.value),
    };
  }
  if (view.value === 'week') {
    const days = weekDays.value;
    return { from: ymd(days[0] ?? cursor.value), to: ymd(days[6] ?? cursor.value) };
  }
  const d = ymd(cursor.value);
  return { from: d, to: d };
});

const periodLabel = computed(() => {
  if (view.value === 'month') {
    return `${MONTHS[cursor.value.getMonth()]} ${cursor.value.getFullYear()}`;
  }
  if (view.value === 'week') {
    const a = weekDays.value[0] ?? cursor.value;
    const b = weekDays.value[6] ?? cursor.value;
    if (a.getMonth() === b.getMonth()) {
      return `${a.getDate()}–${b.getDate()} de ${MONTHS[a.getMonth()]} ${a.getFullYear()}`;
    }
    return `${a.getDate()} ${MONTHS[a.getMonth()]} – ${b.getDate()} ${MONTHS[b.getMonth()]} ${b.getFullYear()}`;
  }
  return `${cursor.value.getDate()} de ${MONTHS[cursor.value.getMonth()]} ${cursor.value.getFullYear()}`;
});

const entriesByDate = computed(() => {
  const map = new Map<string, ScheduleEntryRecord[]>();
  for (const e of entries.value) {
    const list = map.get(e.entryDate) ?? [];
    list.push(e);
    map.set(e.entryDate, list);
  }
  return map;
});

function dayEntries(d: Date): ScheduleEntryRecord[] {
  return entriesByDate.value.get(ymd(d)) ?? [];
}

function entriesFor(dateYmd: string, shiftId: string): ScheduleEntryRecord[] {
  return (entriesByDate.value.get(dateYmd) ?? []).filter((e) => e.shiftId === shiftId);
}

function personName(userId: string): string {
  const u = staffById.value.get(userId);
  return u ? `${u.name} ${u.lastName}`.trim() : 'Sin asignar';
}

function stationName(stationId: string): string {
  return stationById.value.get(stationId)?.name ?? 'Puesto';
}

function stationPlace(stationId: string): string {
  const s = stationById.value.get(stationId);
  if (!s) return '';
  const branch = s.branchId ? branchById.value.get(s.branchId)?.name : '';
  const geo =
    s.latitude != null && s.longitude != null
      ? `${s.latitude.toFixed(4)}, ${s.longitude.toFixed(4)}`
      : '';
  return [branch, geo].filter(Boolean).join(' · ');
}

/* ------------------------------ Navegacion -------------------------------- */

function goStep(delta: number): void {
  if (view.value === 'month') {
    cursor.value = new Date(cursor.value.getFullYear(), cursor.value.getMonth() + delta, 1);
  } else if (view.value === 'week') {
    cursor.value = addDays(cursor.value, delta * 7);
  } else {
    cursor.value = addDays(cursor.value, delta);
  }
}
function goToday(): void {
  cursor.value = startOfDay(new Date());
}
function openDay(d: Date): void {
  cursor.value = startOfDay(d);
  view.value = 'day';
}

/* -------------------------------- Carga ----------------------------------- */

async function loadCatalog(): Promise<void> {
  loading.value = true;
  try {
    const [b, s, st, u] = await Promise.all([
      listBranches(),
      listShifts(),
      listStations(),
      listStaffOptions(),
    ]);
    branches.value = b;
    shifts.value = s;
    stations.value = st;
    staff.value = u.filter((p) => p.roles.some((r) => r === 'VALET' || r === 'KEY' || r === 'BANCO'));
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    loading.value = false;
  }
}

async function loadEntries(): Promise<void> {
  try {
    entries.value = await listScheduleEntries(range.value.from, range.value.to);
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  }
}

watch(range, () => {
  void loadEntries();
});

onMounted(async () => {
  await loadCatalog();
  await loadEntries();
});

/* --------------------------------- Modal ---------------------------------- */

const modal = ref(false);
const form = reactive({
  id: null as string | null,
  entryDate: '',
  shiftId: '',
  stationId: '',
  userId: '',
  role: 'VALET' as string,
  notes: '',
});

function openCreate(dateYmd?: string, shiftId?: string): void {
  clear();
  form.id = null;
  form.entryDate = dateYmd ?? ymd(cursor.value);
  form.shiftId = shiftId ?? orderedShifts.value[0]?.id ?? '';
  form.stationId = stations.value[0]?.id ?? '';
  form.userId = '';
  form.role = 'VALET';
  form.notes = '';
  modal.value = true;
}

function openEdit(entry: ScheduleEntryRecord): void {
  clear();
  form.id = entry.id;
  form.entryDate = entry.entryDate;
  form.shiftId = entry.shiftId;
  form.stationId = entry.stationId;
  form.userId = entry.userId;
  form.role = entry.role;
  form.notes = entry.notes ?? '';
  modal.value = true;
}

/** Al elegir persona, se propone su rol primario si aplica. */
function onPersonChange(userId: string): void {
  form.userId = userId;
  const u = staffById.value.get(userId);
  if (u && ROLES.includes(u.role as (typeof ROLES)[number])) {
    form.role = u.role;
  }
}

const modalTitle = computed(() => (form.id ? 'Editar turno asignado' : 'Nueva asignación'));

async function save(): Promise<void> {
  if (
    !validate([
      required('entryDate', 'Fecha', form.entryDate),
      required('shiftId', 'Turno', form.shiftId),
      required('stationId', 'Puesto', form.stationId),
      required('userId', 'Persona', form.userId),
      required('role', 'Rol', form.role),
    ])
  ) {
    return;
  }
  const station = stationById.value.get(form.stationId);
  const branchId = station?.branchId ?? null;
  const payload = {
    entryDate: form.entryDate,
    shiftId: form.shiftId,
    stationId: form.stationId,
    userId: form.userId,
    role: form.role,
    branchId,
    notes: form.notes.trim() || null,
  };
  const result = form.id
    ? await run(() => updateScheduleEntry(form.id as string, payload), 'Asignación actualizada')
    : await run(() => createScheduleEntry(payload), 'Asignación creada');
  if (result === undefined && error.value) return;
  modal.value = false;
  await loadEntries();
}

async function remove(): Promise<void> {
  if (!form.id) return;
  const id = form.id;
  const result = await run(() => deleteScheduleEntry(id), 'Asignación eliminada');
  if (result === undefined && error.value) return;
  modal.value = false;
  await loadEntries();
}
</script>

<template>
  <div class="sch">
    <Card
      title="Cronograma"
      icon="calendar"
      hint="Turnos, puestos (con su ubicación) y personal por fecha"
      flush
    >
      <template #actions>
        <div class="sch__views" role="group" aria-label="Vista del calendario">
          <button
            v-for="v in VIEWS"
            :key="v.id"
            type="button"
            class="sch__view"
            :class="{ 'sch__view--on': view === v.id }"
            :aria-pressed="view === v.id"
            @click="view = v.id"
          >
            {{ v.label }}
          </button>
        </div>
        <UiButton size="sm" variant="primary" icon="plus" @click="openCreate()">
          Nueva
        </UiButton>
      </template>

      <div class="sch__bar">
        <div class="sch__nav">
          <button type="button" class="sch__arrow" aria-label="Anterior" @click="goStep(-1)">
            <Icon name="chevron-left" :size="16" />
          </button>
          <button type="button" class="sch__today" @click="goToday">Hoy</button>
          <button type="button" class="sch__arrow" aria-label="Siguiente" @click="goStep(1)">
            <Icon name="chevron-right" :size="16" />
          </button>
        </div>
        <p class="sch__period">{{ periodLabel }}</p>
      </div>

      <p v-if="error" class="banner banner--error alert" role="alert">
        <Icon name="circle-alert" :size="15" />
        {{ error }}
      </p>
      <p v-else-if="notice" class="banner banner--ok alert" role="status">
        <Icon name="circle-check" :size="15" />
        {{ notice }}
      </p>

      <div v-if="loading" class="sch__loading">
        <EmptyState title="Cargando cronograma…" icon="loader" compact />
      </div>

      <!-- ------------------------------- Mes ------------------------------- -->
      <div v-else-if="view === 'month'" class="sch-month">
        <div class="sch-month__head">
          <span v-for="name in WEEKDAYS" :key="name" class="sch-month__weekday">{{ name }}</span>
        </div>
        <div class="sch-month__grid">
          <div
            v-for="day in monthDays"
            :key="ymd(day)"
            class="sch-day"
            :class="{
              'sch-day--out': day.getMonth() !== cursor.getMonth(),
              'sch-day--today': isSameDay(day, today),
            }"
          >
            <div class="sch-day__top">
              <button type="button" class="sch-day__num" @click="openDay(day)">
                {{ day.getDate() }}
              </button>
              <button
                type="button"
                class="sch-day__add"
                aria-label="Agregar asignación"
                @click="openCreate(ymd(day))"
              >
                <Icon name="plus" :size="13" />
              </button>
            </div>
            <ul class="sch-day__list">
              <li
                v-for="e in dayEntries(day).slice(0, 3)"
                :key="e.id"
                class="sch-chip"
                :style="{ borderColor: shiftColor(e.shiftId) }"
                @click="openEdit(e)"
              >
                <span class="sch-chip__dot" :style="{ background: shiftColor(e.shiftId) }" />
                <span class="sch-chip__text">
                  {{ shiftById.get(e.shiftId)?.code ?? '' }} · {{ personName(e.userId) }}
                </span>
              </li>
            </ul>
            <button
              v-if="dayEntries(day).length > 3"
              type="button"
              class="sch-day__more"
              @click="openDay(day)"
            >
              +{{ dayEntries(day).length - 3 }} más
            </button>
          </div>
        </div>
      </div>

      <!-- ------------------------------ Semana ----------------------------- -->
      <div v-else-if="view === 'week'" class="sch-week">
        <div class="sch-week__grid">
          <div class="sch-week__corner"></div>
          <div
            v-for="day in weekDays"
            :key="ymd(day)"
            class="sch-week__day"
            :class="{ 'sch-week__day--today': isSameDay(day, today) }"
          >
            <span class="sch-week__wd">{{ WEEKDAYS[(day.getDay() + 6) % 7] }}</span>
            <button type="button" class="sch-week__num" @click="openDay(day)">
              {{ day.getDate() }}
            </button>
          </div>

          <template v-for="shift in orderedShifts" :key="shift.id">
            <div class="sch-week__shift" :style="{ borderLeftColor: shiftColor(shift.id) }">
              <span class="sch-week__code">{{ shift.code }}</span>
              <span class="sch-week__time">{{ shift.startTime }}–{{ shift.endTime }}</span>
            </div>
            <div
              v-for="day in weekDays"
              :key="shift.id + ymd(day)"
              class="sch-week__cell"
              @click="openCreate(ymd(day), shift.id)"
            >
              <button
                v-for="e in entriesFor(ymd(day), shift.id)"
                :key="e.id"
                type="button"
                class="sch-week__event"
                :style="{ borderColor: shiftColor(e.shiftId), background: shiftColor(e.shiftId) + '14' }"
                @click.stop="openEdit(e)"
              >
                <strong>{{ personName(e.userId) }}</strong>
                <span>{{ stationName(e.stationId) }}</span>
                <em>{{ e.role }}</em>
              </button>
            </div>
          </template>
        </div>
      </div>

      <!-- ------------------------------- Día ------------------------------- -->
      <div v-else class="sch-dayview">
        <section v-for="shift in orderedShifts" :key="shift.id" class="sch-dayview__shift">
          <header class="sch-dayview__head" :style="{ borderLeftColor: shiftColor(shift.id) }">
            <div>
              <strong>{{ shift.code }} · {{ shift.name }}</strong>
              <span class="sch-dayview__time">{{ shift.startTime }}–{{ shift.endTime }}</span>
            </div>
            <UiButton size="xs" variant="outline" icon="plus" @click="openCreate(ymd(cursor), shift.id)">
              Añadir
            </UiButton>
          </header>
          <ul v-if="entriesFor(ymd(cursor), shift.id).length" class="sch-list">
            <li
              v-for="e in entriesFor(ymd(cursor), shift.id)"
              :key="e.id"
              class="sch-list__item"
              @click="openEdit(e)"
            >
              <span class="sch-chip__dot" :style="{ background: shiftColor(e.shiftId) }" />
              <div class="sch-list__body">
                <strong>{{ personName(e.userId) }}</strong>
                <span class="sch-list__meta">
                  <Icon name="pin" :size="13" />
                  {{ stationName(e.stationId) }}
                  <em v-if="stationPlace(e.stationId)" class="sch-list__place">
                    {{ stationPlace(e.stationId) }}
                  </em>
                </span>
              </div>
              <span class="sch-list__role">{{ e.role }}</span>
            </li>
          </ul>
          <p v-else class="sch-dayview__empty">Sin personal asignado en este turno.</p>
        </section>
      </div>
    </Card>

    <!-- --------------------------------- Modal -------------------------------- -->
    <div v-if="modal" class="modal" @click.self="modal = false">
      <div class="modal__box">
        <header class="modal__head">
          <h3>{{ modalTitle }}</h3>
          <p class="modal__sub">Elige el turno, el puesto y la persona que lo cubre.</p>
          <button type="button" class="modal__x" @click="modal = false">×</button>
        </header>
        <form novalidate class="form form-grid" @submit.prevent="save">
          <label class="field" :class="{ 'field--invalid': invalidKeys.includes('entryDate') }">
            <span class="field__label">Fecha</span>
            <input v-model="form.entryDate" class="input" type="date" required />
          </label>

          <label class="field" :class="{ 'field--invalid': invalidKeys.includes('shiftId') }">
            <span class="field__label">Turno</span>
            <select v-model="form.shiftId" class="input" required>
              <option value="" disabled>Selecciona un turno</option>
              <option v-for="s in orderedShifts" :key="s.id" :value="s.id">
                {{ s.code }} · {{ s.startTime }}–{{ s.endTime }}
              </option>
            </select>
          </label>

          <div
            class="field field--wide"
            :class="{ 'field--invalid': invalidKeys.includes('stationId') }"
          >
            <span class="field__label">Puesto (estación con ubicación)</span>
            <SearchSelect
              v-model="form.stationId"
              :options="stationOptions"
              placeholder="Buscar puesto…"
              aria-label="Puesto"
            />
          </div>

          <div
            class="field field--wide"
            :class="{ 'field--invalid': invalidKeys.includes('userId') }"
          >
            <span class="field__label">Persona</span>
            <SearchSelect
              :model-value="form.userId"
              :options="staffOptions"
              placeholder="Buscar persona…"
              aria-label="Persona"
              @update:model-value="onPersonChange"
            />
          </div>

          <label class="field" :class="{ 'field--invalid': invalidKeys.includes('role') }">
            <span class="field__label">Rol en el puesto</span>
            <select v-model="form.role" class="input" required>
              <option v-for="r in ROLES" :key="r" :value="r">{{ r }}</option>
            </select>
          </label>

          <label class="field field--wide">
            <span class="field__label">Notas (opcional)</span>
            <input v-model="form.notes" class="input" type="text" placeholder="Ej. cubre relevo" />
          </label>

          <div class="modal__foot">
            <UiButton
              v-if="form.id"
              variant="danger"
              icon="trash"
              type="button"
              :disabled="busy"
              @click="remove"
            >
              Eliminar
            </UiButton>
            <span class="modal__spacer"></span>
            <UiButton variant="ghost" type="button" @click="modal = false">Cancelar</UiButton>
            <UiButton variant="primary" type="submit" :loading="busy">
              {{ form.id ? 'Guardar' : 'Crear' }}
            </UiButton>
          </div>
        </form>
      </div>
    </div>
  </div>
</template>

<style scoped>
.sch {
  display: contents;
}

.sch__views {
  display: inline-flex;
  background: var(--surface-2);
  border-radius: var(--radius-pill);
  padding: 2px;
}

.sch__view {
  border: 0;
  background: transparent;
  color: var(--muted);
  font-size: 0.78rem;
  font-weight: 600;
  padding: 0.35rem 0.75rem;
  border-radius: var(--radius-pill);
  cursor: pointer;
}

.sch__view--on {
  background: var(--surface);
  color: var(--text);
  box-shadow: var(--shadow-soft);
}

.sch__bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  flex-wrap: wrap;
  padding: 0.75rem 1.05rem 0.25rem;
}

.sch__nav {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
}

.sch__arrow,
.sch__today {
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text);
  border-radius: var(--radius-md);
  cursor: pointer;
}

.sch__arrow {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
}

.sch__today {
  padding: 0.35rem 0.85rem;
  font-size: 0.8rem;
  font-weight: 600;
}

.sch__arrow:hover,
.sch__today:hover {
  background: var(--surface-2);
}

.sch__period {
  font-size: 0.95rem;
  font-weight: 700;
  text-transform: capitalize;
}

.sch__loading {
  padding: 1rem 1.05rem 1.25rem;
}

/* ---------------------------------- Mes ----------------------------------- */

.sch-month {
  padding: 0.5rem 0.75rem 1rem;
}

.sch-month__head {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 4px;
  padding: 0 2px 0.35rem;
}

.sch-month__weekday {
  font-size: 0.66rem;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
  text-align: center;
}

.sch-month__grid {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 4px;
}

.sch-day {
  min-height: 96px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 4px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--surface);
  overflow: hidden;
}

.sch-day--out {
  background: var(--surface-2);
  opacity: 0.6;
}

.sch-day--today {
  border-color: var(--accent);
  box-shadow: inset 0 0 0 1px var(--accent-line);
}

.sch-day__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.sch-day__num {
  border: 0;
  background: transparent;
  color: var(--text);
  font-size: 0.78rem;
  font-weight: 700;
  cursor: pointer;
  border-radius: var(--radius-xs);
  padding: 1px 4px;
}

.sch-day--today .sch-day__num {
  background: var(--accent);
  color: var(--on-accent);
}

.sch-day__add {
  border: 0;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  border-radius: var(--radius-xs);
  opacity: 0;
}

.sch-day:hover .sch-day__add {
  opacity: 1;
}

.sch-day__add:hover {
  background: var(--surface-3);
  color: var(--text);
}

.sch-day__list {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-height: 0;
}

.sch-chip {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 2px 4px;
  border-left: 3px solid var(--border-strong);
  border-radius: 5px;
  background: var(--surface-2);
  cursor: pointer;
  font-size: 0.68rem;
  line-height: 1.2;
}

.sch-chip:hover {
  background: var(--surface-3);
}

.sch-chip__dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: none;
}

.sch-chip__text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sch-day__more {
  border: 0;
  background: transparent;
  color: var(--accent-text);
  font-size: 0.66rem;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
  padding: 0 4px;
}

/* --------------------------------- Semana --------------------------------- */

.sch-week {
  padding: 0.5rem 0.75rem 1rem;
  overflow-x: auto;
}

.sch-week__grid {
  display: grid;
  grid-template-columns: 6.5rem repeat(7, minmax(96px, 1fr));
  gap: 3px;
  min-width: 720px;
}

.sch-week__corner {
  background: transparent;
}

.sch-week__day {
  display: flex;
  align-items: baseline;
  justify-content: center;
  gap: 0.3rem;
  padding: 0.25rem;
  border-radius: var(--radius-sm);
}

.sch-week__day--today {
  background: var(--accent-soft);
}

.sch-week__wd {
  font-size: 0.64rem;
  text-transform: uppercase;
  color: var(--muted);
}

.sch-week__num {
  border: 0;
  background: transparent;
  font-weight: 700;
  color: var(--text);
  cursor: pointer;
}

.sch-week__shift {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 1px;
  padding: 0.35rem 0.5rem;
  border-left: 4px solid var(--border-strong);
  border-radius: var(--radius-xs);
  background: var(--surface-2);
}

.sch-week__code {
  font-weight: 700;
  font-size: 0.8rem;
}

.sch-week__time {
  font-size: 0.66rem;
  color: var(--muted);
}

.sch-week__cell {
  min-height: 60px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 3px;
  border: 1px dashed var(--border);
  border-radius: var(--radius-xs);
  cursor: pointer;
}

.sch-week__cell:hover {
  background: var(--surface-2);
}

.sch-week__event {
  display: flex;
  flex-direction: column;
  gap: 0;
  text-align: left;
  border: 0;
  border-left: 3px solid var(--accent);
  border-radius: 5px;
  padding: 3px 5px;
  cursor: pointer;
  font-size: 0.68rem;
  color: var(--text);
}

.sch-week__event strong {
  font-size: 0.7rem;
}

.sch-week__event span,
.sch-week__event em {
  color: var(--muted);
  font-style: normal;
  font-size: 0.63rem;
}

/* ----------------------------------- Día ---------------------------------- */

.sch-dayview {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  padding: 0.5rem 1.05rem 1.25rem;
}

.sch-dayview__shift {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.sch-dayview__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.4rem 0.6rem;
  border-left: 4px solid var(--border-strong);
  background: var(--surface-2);
  border-radius: var(--radius-xs);
}

.sch-dayview__time {
  margin-left: 0.5rem;
  font-size: 0.72rem;
  color: var(--muted);
}

.sch-dayview__empty {
  font-size: 0.78rem;
  color: var(--muted);
  padding-left: 0.6rem;
}

.sch-list {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}

.sch-list__item {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  padding: 0.5rem 0.65rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  cursor: pointer;
}

.sch-list__item:hover {
  background: var(--surface-2);
}

.sch-list__body {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  flex: 1;
}

.sch-list__meta {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 0.72rem;
  color: var(--muted);
}

.sch-list__place {
  font-style: normal;
  opacity: 0.8;
}

.sch-list__role {
  font-size: 0.66rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  color: var(--accent-text);
  background: var(--accent-soft);
  border-radius: var(--radius-pill);
  padding: 2px 8px;
}

/* ---------------------------------- Modal ---------------------------------- */

.field--wide {
  grid-column: 1 / -1;
}

.modal {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  padding: 0;
  overflow-y: auto;
  background: var(--overlay);
  backdrop-filter: blur(2px);
}

.modal__box {
  width: min(560px, 100%);
  max-height: 92dvh;
  overflow-y: auto;
  border-radius: var(--radius-xl) var(--radius-xl) 0 0;
  background: var(--surface);
  border: 1px solid transparent;
  box-shadow: var(--shadow-pop);
  padding-bottom: var(--safe-bottom);
}

:global(:root[data-theme='dark']) .modal__box {
  border-color: var(--border);
}

.modal__head {
  display: grid;
  grid-template-columns: 1fr auto;
  align-items: center;
  gap: 0.25rem 0.75rem;
  padding: 1.1rem 1.2rem 0.75rem;
}

.modal__head h3 {
  margin: 0;
  font-size: 1.1rem;
  font-weight: 800;
  line-height: 1.3;
}

.modal__sub {
  margin: 0;
  grid-column: 1;
  font-size: 0.85rem;
  color: var(--muted);
}

.modal__x {
  grid-column: 2;
  grid-row: 1 / span 2;
  align-self: center;
  justify-self: center;
  width: var(--tap);
  height: var(--tap);
  border: 0;
  border-radius: 50%;
  background: var(--surface-2);
  color: var(--muted);
  font-size: 1.15rem;
  line-height: 1;
  cursor: pointer;
}

.modal__foot {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding-top: 0.4rem;
}

.modal__spacer {
  flex: 1;
}

.modal :deep(.form-grid) {
  padding: 0 1.2rem 1.2rem;
}

@media (min-width: 700px) {
  .modal {
    align-items: center;
    padding: 1rem;
  }

  .modal__box {
    border-radius: var(--radius-xl);
  }
}

@media (max-width: 640px) {
  .sch-day {
    min-height: 72px;
  }

  .sch-chip__text {
    font-size: 0.62rem;
  }
}
</style>
