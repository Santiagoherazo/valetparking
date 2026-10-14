<script setup lang="ts">
/**
 * Consola de administracion (solo ADMIN): cuentas de acceso y estaciones de
 * trabajo con su horario de recepcion.
 *
 * La creacion/reseteo de contrasenas pasa por la Edge Function `admin-users`
 * (service_role); el horario es un update normal de `stations` protegido por
 * RLS (`stations.manage` + scope global).
 */

import { computed, onMounted, reactive, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { useRoute, useRouter } from 'vue-router';
import { BILLING_UNITS, SERVICE_TYPES } from '@valetparking/shared';
import Icon from '@/components/Icon.vue';
import StatusBadge from '@/components/StatusBadge.vue';
import UiButton from '@/components/ui/Button.vue';
import Card from '@/components/ui/Card.vue';
import BottomSheet from '@/components/ui/BottomSheet.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import SearchSelect from '@/components/SearchSelect.vue';
import StatTile from '@/components/ui/StatTile.vue';
import StatRail from '@/components/ui/StatRail.vue';
import { useDataStore } from '@/stores/data';
import { useOpsAction } from '@/composables/useOpsAction';
import { required, rule } from '@/lib/validation';
import {
  adminUsers,
  createService,
  createStation,
  listSectors,
  listServices,
  listUserStations,
  listStations,
  listShifts,
  setUserStations,
  updateService,
  updateShift,
  updateStation,
  type SectorOption,
  type ServiceRecord,
  type ShiftRecord,
  type StationOption,
} from '@/core/operations';
import { activeShift } from '@/lib/shifts';

const store = useDataStore();
const { dataset } = storeToRefs(store);
const { busy, error, notice, invalidKeys, validate, run } = useOpsAction();

const STATION_TYPES = [
  { value: 'BANK', label: 'Banco' },
  { value: 'RESTAURANT', label: 'Restaurante' },
  { value: 'HOTEL', label: 'Hotel' },
] as const;

/** El sector de la fila puede quedar vacio, por eso se normaliza en el handler. */
function onSectorChange(p: StationOption, event: Event): void {
  const value = (event.target as HTMLSelectElement).value;
  p.defaultSectorId = value || null;
}

/** Clave de fila para los editores inline (`svc.<id>.name`). */
function rowInvalid(prefix: string, id: string, field: string): boolean {
  return invalidKeys.value.includes(`${prefix}.${id}.${field}`);
}

/** Una ventana horaria cerrada mal: vacio se permite (sin ventana). */
function windowOk(start: string, end: string): boolean {
  if (!start || !end) return true;
  return end > start;
}

type Tab = 'users' | 'services' | 'stations' | 'shifts';
const TABS: Tab[] = ['users', 'services', 'stations', 'shifts'];
const route = useRoute();
const router = useRouter();
const queryTab = (): Tab => {
  const q = route.query.tab;
  return TABS.includes(q as Tab) ? (q as Tab) : 'users';
};
const tab = ref<Tab>(queryTab());
// El menu lateral enlaza a /admin?tab=...: la URL y la pestaña se mantienen sincronizadas.
watch(
  () => route.query.tab,
  () => {
    if (route.path === '/admin') tab.value = queryTab();
  },
);
watch(tab, (value) => {
  if (route.path === '/admin' && route.query.tab !== value) {
    void router.replace({ path: '/admin', query: { tab: value } });
  }
});

const ROLES = ['ADMIN', 'VALET', 'BANCO', 'KEY'] as const;

const users = computed(() => dataset.value.users);

const newOpen = ref(false);
const svcOpen = ref(false);
const stOpen = ref(false);
const pwdOpen = ref(false);
const userQuery = ref('');
const expandedId = ref<string | null>(null);
const filteredUsers = computed(() => {
  const q = userQuery.value.trim().toLowerCase();
  if (!q) return users.value;
  return users.value.filter((u) =>
    `${u.name} ${u.lastName} ${u.email} ${u.role}`.toLowerCase().includes(q),
  );
});
function initials(u: { name?: string | null; lastName?: string | null; email: string }): string {
  const a = (u.name ?? '').trim()[0] ?? '';
  const b = (u.lastName ?? '').trim()[0] ?? '';
  return (a + b || u.email.slice(0, 2)).toUpperCase();
}
function openPassword(id: string): void {
  pwdForm.userId = id;
  pwdOpen.value = true;
}

const userOptions = computed(() =>
  users.value.map((u) => ({
    value: u.id,
    label: u.email,
    hint: `${u.name} ${u.lastName ?? ''}`.trim() || u.role,
  })),
);
const branches = computed(() => dataset.value.branches);

function branchName(id: string | null): string {
  if (!id) return 'Todas las sedes';
  return branches.value.find((b) => b.id === id)?.name ?? '—';
}

/* --------------------------------- Cuentas -------------------------------- */

const userForm = reactive({
  document: '',
  documentType: 'CC',
  password: '',
  roleCode: 'VALET' as string,
  name: '',
  lastName: '',
  phone: '',
  countryCode: '+57',
  branchId: '',
});

function resetUserForm(): void {
  userForm.document = '';
  userForm.documentType = 'CC';
  userForm.password = '';
  userForm.roleCode = 'VALET';
  userForm.name = '';
  userForm.lastName = '';
  userForm.phone = '';
  userForm.countryCode = '+57';
  userForm.branchId = '';
}

const DOC_TYPES = ['CC', 'CE', 'NIT', 'PP', 'TI'] as const;

async function createAccount(): Promise<void> {
  if (
    !validate([
      required('document', 'Documento', userForm.document),
      rule(
        'password',
        'Contraseña',
        userForm.password.length >= 6,
        'La contraseña necesita al menos 6 caracteres.',
      ),
    ])
  ) {
    return;
  }
  const document = userForm.document.trim();
  const email = document.includes('@') ? document : `${document}@valetparking.local`;
  const ok = await run(
    () =>
      adminUsers('create', {
        email,
        password: userForm.password,
        role_code: userForm.roleCode,
        name: userForm.name.trim() || undefined,
        last_name: userForm.lastName.trim() || undefined,
        phone: userForm.phone.trim() ? `${userForm.countryCode}${userForm.phone.trim()}` : null,
        branch_id: userForm.branchId || null,
        document_type: document.includes('@') ? null : userForm.documentType,
        document_number: document.includes('@') ? null : document,
      }),
    'Cuenta creada',
  );
  if (ok !== undefined) {
    resetUserForm();
    newOpen.value = false;
  }
}

const pwdForm = reactive({ userId: '', password: '' });

async function changePassword(): Promise<void> {
  if (
    !validate([
      required('userId', 'Usuario', pwdForm.userId),
      rule(
        'password',
        'Nueva contraseña',
        pwdForm.password.length >= 6,
        'La contraseña necesita al menos 6 caracteres.',
      ),
    ])
  ) {
    return;
  }
  const ok = await run(
    () => adminUsers('update_auth', { user_id: pwdForm.userId, password: pwdForm.password }),
    'Contraseña actualizada',
  );
  if (ok !== undefined) {
    pwdForm.password = '';
    pwdOpen.value = false;
  }
}

async function toggleAccount(id: string, email: string, status: string): Promise<void> {
  const isActive = status === 'ACTIVE';
  const confirmMsg = isActive
    ? `Desactivar la cuenta ${email}?`
    : `Activar la cuenta ${email}?`;
  if (!window.confirm(confirmMsg)) return;
  await run(
    () => adminUsers('toggle_status', { user_id: id }),
    isActive ? 'Cuenta desactivada' : 'Cuenta activada',
  );
}

const editForm = reactive({
  userId: '',
  name: '',
  lastName: '',
  phone: '',
  countryCode: '+57',
  branchId: '',
  roleCode: 'VALET' as string,
});

const editingUser = computed(() => users.value.find((u) => u.id === editForm.userId) ?? null);

function openEdit(u: (typeof users.value)[number]): void {
  const phone = u.phone ?? '';
  const m = phone.match(/^(\+\d+)?\s*(\d.*)$/);
  editForm.userId = u.id;
  editForm.name = u.name;
  editForm.lastName = u.lastName;
  editForm.phone = m?.[2] ?? phone.replace(/^\+\d+/, '');
  editForm.countryCode = m?.[1] ?? '+57';
  editForm.branchId = u.branchId ?? '';
  editForm.roleCode = u.role;
}

function closeEdit(): void {
  editForm.userId = '';
}

async function saveEdit(): Promise<void> {
  if (!editForm.userId) return;
  const ok = await run(
    () =>
      adminUsers('update', {
        user_id: editForm.userId,
        name: editForm.name.trim() || undefined,
        last_name: editForm.lastName.trim() || undefined,
        phone: editForm.phone.trim() ? `${editForm.countryCode}${editForm.phone.trim()}` : null,
        branch_id: editForm.branchId || null,
        role_code: editForm.roleCode,
      }),
    'Cuenta actualizada',
  );
  if (ok !== undefined) closeEdit();
}

/* ---------------------- Asignacion de estaciones a usuarios ---------------- */

const links = ref<Record<string, string[]>>({});

async function loadAssignments(): Promise<void> {
  const rows = await listUserStations();
  const map: Record<string, string[]> = {};
  for (const u of users.value) map[u.id] = [];
  for (const r of rows) (map[r.userId] ??= []).push(r.stationId);
  links.value = map;
}

async function saveAssignments(userId: string): Promise<void> {
  await run(() => setUserStations(userId, links.value[userId] ?? []), 'Estaciones asignadas');
}

/* ------------------------------ Estaciones --------------------------------- */

const stations = ref<StationOption[]>([]);
const sectors = ref<SectorOption[]>([]);
const stationBusy = ref(false);

/** Sectores visibles en un combo: los de la sede indicada. */
function sectorsOf(branchId: string | null): SectorOption[] {
  if (!branchId) return [];
  return sectors.value.filter((sector) => sector.branchId === branchId);
}

const stationForm = reactive({
  code: '',
  name: '',
  branchId: '',
  type: 'BANK',
  defaultSectorId: '',
  receiveStart: '06:00',
  receiveEnd: '22:00',
});

async function loadStations(): Promise<void> {
  stationBusy.value = true;
  try {
    [stations.value, sectors.value] = await Promise.all([listStations(), listSectors()]);
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    stationBusy.value = false;
  }
}

async function saveStation(p: StationOption): Promise<void> {
  if (
    !validate([
      rule(
        `station.${p.id}.receiveEnd`,
        'Hasta',
        windowOk(p.receiveStart, p.receiveEnd),
        'La hora "Hasta" tiene que ser posterior a "Desde".',
      ),
    ])
  ) {
    return;
  }
  await run(
    () =>
      updateStation(p.id, {
        type: p.type,
        defaultSectorId: p.defaultSectorId,
        receiveStart: p.receiveStart,
        receiveEnd: p.receiveEnd,
        isActive: p.isActive,
      }),
    'Estacion guardada',
  );
  await loadStations();
}

async function addStation(): Promise<void> {
  if (
    !validate([
      required('code', 'Codigo', stationForm.code),
      required('name', 'Nombre', stationForm.name),
      required('branchId', 'Sede', stationForm.branchId),
      required('type', 'Tipo', stationForm.type),
      rule(
        'receiveEnd',
        'Hasta',
        windowOk(stationForm.receiveStart, stationForm.receiveEnd),
        'La hora "Hasta" tiene que ser posterior a "Desde".',
      ),
    ])
  ) {
    return;
  }
  const ok = await run(
    () =>
      createStation({
        code: stationForm.code.trim(),
        name: stationForm.name.trim(),
        type: stationForm.type,
        branchId: stationForm.branchId,
        defaultSectorId: stationForm.defaultSectorId || null,
        receiveStart: stationForm.receiveStart,
        receiveEnd: stationForm.receiveEnd,
      }),
    'Estacion creada',
  );
  if (ok !== undefined) {
    stationForm.code = '';
    stationForm.name = '';
    stationForm.defaultSectorId = '';
    stOpen.value = false;
    await loadStations();
  }
}

/* --------------------------------- Turnos ---------------------------------- */

const shifts = ref<ShiftRecord[]>([]);
const shiftsBusy = ref(false);

const currentShift = computed(() => activeShift(dataset.value.shifts));

async function loadShifts(): Promise<void> {
  shiftsBusy.value = true;
  try {
    shifts.value = await listShifts();
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    shiftsBusy.value = false;
  }
}

async function saveShift(s: ShiftRecord): Promise<void> {
  if (
    !validate([
      required(`shift.${s.id}.name`, 'Nombre', s.name),
      required(`shift.${s.id}.startTime`, 'Desde', s.startTime),
      required(`shift.${s.id}.endTime`, 'Hasta', s.endTime),
      rule(
        `shift.${s.id}.endTime`,
        'Hasta',
        windowOk(s.startTime, s.endTime),
        'La hora "Hasta" tiene que ser posterior a "Desde".',
      ),
    ])
  ) {
    return;
  }
  await run(
    () =>
      updateShift(s.id, {
        name: s.name,
        startTime: s.startTime,
        endTime: s.endTime,
        isActive: s.isActive,
      }),
    'Turno guardado',
  );
  await loadShifts();
}

/* ------------------------------- Servicios --------------------------------- */

const services = ref<ServiceRecord[]>([]);
const serviceBusy = ref(false);
const serviceForm = reactive({
  code: '',
  name: '',
  serviceType: SERVICE_TYPES[0] as string,
  billingUnit: BILLING_UNITS[0] as string,
  price: 0,
  taxRate: 0,
});

async function loadServices(): Promise<void> {
  serviceBusy.value = true;
  try {
    services.value = await listServices();
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    serviceBusy.value = false;
  }
}

async function addService(): Promise<void> {
  if (
    !validate([
      required('code', 'Codigo', serviceForm.code),
      required('name', 'Nombre', serviceForm.name),
      rule(
        'price',
        'Precio',
        Number.isFinite(Number(serviceForm.price)) && Number(serviceForm.price) >= 0,
        'El precio no puede ser negativo.',
      ),
      rule(
        'taxRate',
        'IVA',
        Number.isFinite(Number(serviceForm.taxRate)) &&
          Number(serviceForm.taxRate) >= 0 &&
          Number(serviceForm.taxRate) <= 1,
        'El IVA tiene que estar entre 0 y 1.',
      ),
    ])
  ) {
    return;
  }
  const ok = await run(
    () =>
      createService({
        code: serviceForm.code,
        name: serviceForm.name,
        serviceType: serviceForm.serviceType,
        billingUnit: serviceForm.billingUnit,
        price: Number(serviceForm.price) || 0,
        taxRate: Number(serviceForm.taxRate) || 0,
      }),
    'Servicio creado',
  );
  if (ok !== undefined) {
    serviceForm.code = '';
    serviceForm.name = '';
    serviceForm.price = 0;
    svcOpen.value = false;
    await loadServices();
  }
}

async function saveService(s: ServiceRecord): Promise<void> {
  if (
    !validate([
      required(`svc.${s.id}.name`, 'Nombre', s.name),
      rule(
        `svc.${s.id}.price`,
        'Precio',
        Number.isFinite(Number(s.price)) && Number(s.price) >= 0,
        'El precio no puede ser negativo.',
      ),
    ])
  ) {
    return;
  }
  await run(
    () =>
      updateService(s.id, {
        name: s.name,
        serviceType: s.serviceType,
        billingUnit: s.billingUnit,
        price: Number(s.price) || 0,
        taxRate: Number(s.taxRate) || 0,
        isActive: s.isActive,
      }),
    'Servicio guardado',
  );
  await loadServices();
}

onMounted(async () => {
  if (!store.live) return;
  stationForm.branchId = branches.value[0]?.id ?? '';
  await Promise.all([loadStations(), loadServices(), loadAssignments(), loadShifts()]);
});
</script>

<template>
  <section class="stack">
    <Card
      :level="1"
      title="Administración"
      icon="user-cog"
      hint="Cuentas de acceso, catalogo de servicios, estaciones y turnos"
    >
      <StatRail>
        <StatTile label="Cuentas" :value="users.length" icon="users" tone="accent" />
        <StatTile label="Estaciones" :value="stations.length" icon="warehouse" />
        <StatTile
          label="Recibiendo ahora"
          :value="stations.filter((p) => p.acceptsIntake).length"
          icon="circle-check"
          tone="good"
        />
        <StatTile label="Servicios" :value="services.length" icon="boxes" />
        <StatTile label="Turnos" :value="shifts.length" icon="clock" />
        <StatTile label="Turno actual" :value="currentShift ? currentShift.name : 'Sin turno'" icon="timer" />
      </StatRail>

      <template #actions>
        <!--
          Sin roving tabindex: mover el foco con las flechas exigiria handlers en el
          script, y tabindex="-1" dejaria las demas pestanas fuera del recorrido del
          tab. Todos los botones quedan enfocables y `aria-selected` anuncia el estado.
        -->
        <div class="tabs" role="tablist" aria-label="Secciones de administración">
          <button
            id="tab-users"
            type="button"
            role="tab"
            class="tabs__btn"
            :class="{ 'tabs__btn--on': tab === 'users' }"
            :aria-selected="tab === 'users'"
            aria-controls="panel-users"
            @click="tab = 'users'"
          >
            <Icon name="users" :size="14" />
            Cuentas
          </button>
          <button
            id="tab-services"
            type="button"
            role="tab"
            class="tabs__btn"
            :class="{ 'tabs__btn--on': tab === 'services' }"
            :aria-selected="tab === 'services'"
            aria-controls="panel-services"
            @click="tab = 'services'"
          >
            <Icon name="boxes" :size="14" />
            Servicios
          </button>
          <button
            id="tab-stations"
            type="button"
            role="tab"
            class="tabs__btn"
            :class="{ 'tabs__btn--on': tab === 'stations' }"
            :aria-selected="tab === 'stations'"
            aria-controls="panel-stations"
            @click="tab = 'stations'"
          >
            <Icon name="warehouse" :size="14" />
            Estaciones
          </button>
          <button
            id="tab-shifts"
            type="button"
            role="tab"
            class="tabs__btn"
            :class="{ 'tabs__btn--on': tab === 'shifts' }"
            :aria-selected="tab === 'shifts'"
            aria-controls="panel-shifts"
            @click="tab = 'shifts'"
          >
            <Icon name="clock" :size="14" />
            Turnos
          </button>
        </div>
      </template>
    </Card>

    <p v-if="!store.live" class="banner banner--warn alert" role="status">
      <Icon name="info" :size="15" />
      La administración solo funciona en modo en vivo (Supabase).
    </p>
    <p v-if="error" class="banner banner--error alert" role="alert">
      <Icon name="circle-alert" :size="15" />
      {{ error }}
    </p>
    <p v-else-if="notice" class="banner banner--ok alert" role="status">
      <Icon name="circle-check" :size="15" />
      {{ notice }}
    </p>

    <!-- ------------------------------- Cuentas ------------------------------ -->
    <template v-if="tab === 'users'">
      <div id="panel-users" class="panels" role="tabpanel" aria-labelledby="tab-users">
        <BottomSheet v-model="newOpen" title="Nueva cuenta">
          <p class="sheet-note">El documento y la contraseña son las credenciales de acceso.</p>
          <form novalidate class="form form-grid" @submit.prevent="createAccount">
            <label class="field" :class="{ 'field--invalid': invalidKeys.includes('document') }">
              <span class="field__label">Documento</span>
              <input
                v-model="userForm.document"
                class="input"
                type="text"
                required
                placeholder="Ej. 222"
              />
            </label>
            <label class="field">
              <span class="field__label">Tipo documento</span>
              <select v-model="userForm.documentType" class="input">
                <option v-for="d in DOC_TYPES" :key="d" :value="d">{{ d }}</option>
              </select>
            </label>
            <label class="field" :class="{ 'field--invalid': invalidKeys.includes('password') }">
              <span class="field__label">Contraseña (min. 6)</span>
              <input v-model="userForm.password" class="input" type="password" required minlength="6" />
            </label>
            <label class="field">
              <span class="field__label">Rol</span>
              <select v-model="userForm.roleCode" class="input">
                <option v-for="r in ROLES" :key="r" :value="r">{{ r }}</option>
              </select>
            </label>
            <label class="field">
              <span class="field__label">Sede</span>
              <select v-model="userForm.branchId" class="input">
                <option value="">Todas las sedes</option>
                <option v-for="b in branches" :key="b.id" :value="b.id">{{ b.name }}</option>
              </select>
            </label>
            <label class="field">
              <span class="field__label">Nombre</span>
              <input v-model="userForm.name" class="input" type="text" />
            </label>
            <label class="field">
              <span class="field__label">Apellido</span>
              <input v-model="userForm.lastName" class="input" type="text" />
            </label>
            <label class="field">
              <span class="field__label">Teléfono</span>
              <div class="field__row">
                <select v-model="userForm.countryCode" class="input input--code" aria-label="Indicativo de país">
                  <option value="+57">+57 Colombia</option>
                  <option value="+58">+58 Venezuela</option>
                  <option value="+56">+56 Chile</option>
                  <option value="+51">+51 Peru</option>
                  <option value="+593">+593 Ecuador</option>
                  <option value="+52">+52 Mexico</option>
                  <option value="+1">+1 USA/Canadá</option>
                  <option value="+34">+34 España</option>
                  <option value="+507">+507 Panama</option>
                  <option value="+54">+54 Argentina</option>
                </select>
                <input v-model="userForm.phone" class="input" type="tel" placeholder="3001234567" />
              </div>
            </label>
            <div class="field field--action">
              <UiButton type="submit" variant="primary" icon="plus" :loading="busy">
                Crear cuenta
              </UiButton>
            </div>
          </form>
        </BottomSheet>

        <BottomSheet v-model="pwdOpen" title="Restablecer contraseña">
          <p class="sheet-note">Mínimo 6 caracteres.</p>
          <form novalidate class="form form-grid" @submit.prevent="changePassword">
            <label class="field" :class="{ 'field--invalid': invalidKeys.includes('userId') }">
              <span class="field__label">Usuario</span>
              <SearchSelect
                v-model="pwdForm.userId"
                :options="userOptions"
                placeholder="Buscar por correo…"
                aria-label="Usuario"
              />
            </label>
            <label class="field" :class="{ 'field--invalid': invalidKeys.includes('password') }">
              <span class="field__label">Nueva contraseña</span>
              <input v-model="pwdForm.password" class="input" type="password" minlength="6" required />
            </label>
            <div class="field field--action">
              <UiButton type="submit" icon="save" :loading="busy">Actualizar</UiButton>
            </div>
          </form>
        </BottomSheet>

        <Card :level="2" icon="users" title="Usuarios" :hint="`${filteredUsers.length} de ${users.length} cuentas`">
          <template #actions>
            <UiButton size="sm" variant="primary" icon="plus" @click="newOpen = true">Nueva cuenta</UiButton>
          </template>

          <input
            v-model="userQuery"
            class="input ucards__search"
            type="search"
            placeholder="Buscar por nombre, correo o rol"
            aria-label="Buscar usuarios"
          />

          <ul v-if="users.length > 0" class="ucards">
            <li v-for="u in filteredUsers" :key="u.id" class="ucard">
              <div class="ucard__top">
                <span class="ucard__avatar" aria-hidden="true">{{ initials(u) }}</span>
                <span class="ucard__who">
                  <strong>{{ u.name }} {{ u.lastName }}</strong>
                  <small>{{ u.email }}</small>
                </span>
                <StatusBadge :status="u.status" />
              </div>
              <div class="ucard__meta">
                <span class="role">{{ u.role }}</span>
                <span>{{ branchName(u.branchId) }}</span>
                <span v-if="u.phone" class="mono">{{ u.phone }}</span>
              </div>
              <div class="ucard__actions">
                <UiButton size="xs" variant="outline" icon="user-cog" :disabled="busy" @click="openEdit(u)">Editar</UiButton>
                <UiButton size="xs" variant="outline" icon="key" :disabled="busy" @click="openPassword(u.id)">Clave</UiButton>
                <UiButton
                  size="xs"
                  :variant="u.status === 'ACTIVE' ? 'outline' : 'primary'"
                  :icon="u.status === 'ACTIVE' ? 'x' : 'check'"
                  :disabled="busy"
                  @click="toggleAccount(u.id, u.email, u.status)"
                >{{ u.status === 'ACTIVE' ? 'Desactivar' : 'Activar' }}</UiButton>
                <UiButton
                  v-if="['VALET', 'BANCO', 'KEY', 'ADMIN'].includes(u.role)"
                  size="xs"
                  variant="ghost"
                  icon="building"
                  @click="expandedId = expandedId === u.id ? null : u.id"
                >Estaciones</UiButton>
              </div>
              <div v-if="expandedId === u.id" class="ucard__stations">
                <p v-if="stations.length === 0" class="sheet-note">No hay estaciones creadas todavía.</p>
                <label v-for="p in stations" :key="p.id" class="ucard__check">
                  <input
                    type="checkbox"
                    :checked="(links[u.id] ?? []).includes(p.id)"
                    @change="
                      links[u.id] = (($event.target as HTMLInputElement).checked
                        ? [...(links[u.id] ?? []), p.id]
                        : (links[u.id] ?? []).filter((x) => x !== p.id))
                    "
                  />
                  <span>{{ p.name }}</span>
                </label>
                <UiButton size="sm" variant="primary" icon="save" :disabled="busy" @click="saveAssignments(u.id)">
                  Guardar estaciones
                </UiButton>
              </div>
            </li>
          </ul>

          <div v-if="users.length > 0" class="table-wrap table-inset users-desktop">
            <table class="users-table">
              <thead>
                <tr>
                  <th>Nombre</th>
                  <th>Correo</th>
                  <th>Rol</th>
                  <th>Sede</th>
                  <th>Estado</th>
                  <th>Estaciones asignadas</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                <tr v-for="u in users" :key="u.id">
                  <td>
                    <span class="cell-strong">{{ u.name }} {{ u.lastName }}</span>
                    <span v-if="u.phone" class="cell-sub mono">{{ u.phone }}</span>
                  </td>
                  <td class="mono">{{ u.email }}</td>
                  <td><span class="role">{{ u.role }}</span></td>
                  <td>{{ branchName(u.branchId) }}</td>
                  <td><StatusBadge :status="u.status" /></td>
                  <td>
                    <template v-if="['VALET', 'BANCO', 'KEY', 'ADMIN'].includes(u.role)">
                      <div class="assign">
                        <select
                          :value="links[u.id] ?? []"
                          class="input"
                          multiple
                          size="3"
                          :aria-label="`Estaciones asignadas a ${u.name} ${u.lastName}`"
                          @change="links[u.id] = Array.from(($event.target as HTMLSelectElement).selectedOptions, (o) => o.value)"
                        >
                          <option v-for="p in stations" :key="p.id" :value="p.id">{{ p.name }}</option>
                        </select>
                        <UiButton
                          size="xs"
                          variant="outline"
                          icon="save"
                          :disabled="busy"
                          @click="saveAssignments(u.id)"
                        >
                          Guardar
                        </UiButton>
                      </div>
                    </template>
                    <span v-else class="cell-sub">—</span>
                  </td>
                  <td class="act">
                    <div class="act-row">
                      <UiButton
                        size="xs"
                        variant="outline"
                        icon="user-cog"
                        :disabled="busy"
                        :aria-label="`Editar la cuenta ${u.email}`"
                        @click="openEdit(u)"
                      >
                        Editar
                      </UiButton>
                      <UiButton
                        size="xs"
                        :variant="u.status === 'ACTIVE' ? 'outline' : 'primary'"
                        :icon="u.status === 'ACTIVE' ? 'x' : 'check'"
                        :disabled="busy"
                        :aria-label="`${u.status === 'ACTIVE' ? 'Desactivar' : 'Activar'} la cuenta ${u.email}`"
                        @click="toggleAccount(u.id, u.email, u.status)"
                      >
                        {{ u.status === 'ACTIVE' ? 'Desactivar' : 'Activar' }}
                      </UiButton>
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <div v-else class="empty-pad">
            <EmptyState
              icon="users"
              tone="warn"
              title="Sin cuentas registradas"
              hint="El alta de personal empieza por el documento de identidad: el correo se deriva en el servidor."
            >
              <UiButton size="sm" variant="primary" icon="plus" @click="newOpen = true">
                Crear la primera cuenta
              </UiButton>
            </EmptyState>
          </div>

          <div v-if="editingUser" class="modal" @click.self="closeEdit">
            <div class="modal__box">
              <header class="modal__head">
                <h3>Editar cuenta</h3>
                <p class="modal__sub">
                  {{ editingUser.email }} · {{ editingUser.role }}
                </p>
                <button type="button" class="modal__x" @click="closeEdit">×</button>
              </header>
              <form novalidate class="form form-grid" @submit.prevent="saveEdit">
                <label class="field">
                  <span class="field__label">Nombre</span>
                  <input v-model="editForm.name" class="input" type="text" />
                </label>
                <label class="field">
                  <span class="field__label">Apellidos</span>
                  <input v-model="editForm.lastName" class="input" type="text" />
                </label>
                <label class="field">
                  <span class="field__label">Teléfono</span>
                  <div class="phone-row">
                    <select v-model="editForm.countryCode" class="input input--code" aria-label="Codigo de pais">
                      <option value="+57">+57 CO</option>
                      <option value="+52">+52 MX</option>
                      <option value="+56">+56 CL</option>
                      <option value="+54">+54 AR</option>
                      <option value="+51">+51 PE</option>
                      <option value="+593">+593 EC</option>
                      <option value="+1">+1 USA/CA</option>
                      <option value="+34">+34 ES</option>
                      <option value="+507">+507 PA</option>
                    </select>
                    <input v-model="editForm.phone" class="input" type="tel" placeholder="3001234567" />
                  </div>
                </label>
                <label class="field">
                  <span class="field__label">Rol</span>
                  <select v-model="editForm.roleCode" class="input">
                    <option v-for="r in ROLES" :key="r" :value="r">{{ r }}</option>
                  </select>
                </label>
                <label class="field">
                  <span class="field__label">Sede</span>
                  <select v-model="editForm.branchId" class="input">
                    <option value="">Todas las sedes</option>
                    <option v-for="b in branches" :key="b.id" :value="b.id">{{ b.name }}</option>
                  </select>
                </label>
                <div class="field field--action">
                  <UiButton type="submit" variant="primary" icon="save" :loading="busy">
                    Guardar cambios
                  </UiButton>
                </div>
              </form>
              <footer class="modal__foot">
                <UiButton variant="ghost" :disabled="busy" @click="closeEdit">Cancelar</UiButton>
              </footer>
            </div>
          </div>
        </Card>
      </div>
    </template>

    <!-- ------------------------------ Servicios ----------------------------- -->
    <template v-else-if="tab === 'services'">
      <div id="panel-services" class="panels" role="tabpanel" aria-labelledby="tab-services">
        <Card
          :level="2"
          flush
          icon="boxes"
          title="Catálogo de servicios"
          hint="Los servicios activos aparecen en el formulario del BANCO."
        >
          <template #actions>
            <UiButton size="sm" variant="primary" icon="plus" @click="svcOpen = true">Nuevo</UiButton>
          </template>
          <div v-if="services.length > 0" class="table-wrap table-inset">
            <table class="services-table">
              <thead>
                <tr>
                  <th>Código</th>
                  <th>Nombre</th>
                  <th>Tipo</th>
                  <th>Unidad</th>
                  <th class="num">Precio</th>
                  <th>Activo</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                <tr v-for="s in services" :key="s.id">
                  <td class="mono">{{ s.code }}</td>
                  <td :class="{ 'field--invalid': rowInvalid('svc', s.id, 'name') }">
                    <input v-model="s.name" class="input" type="text" :aria-label="`Nombre de ${s.code}`" />
                  </td>
                  <td>
                    <select v-model="s.serviceType" class="input" :aria-label="`Tipo de ${s.code}`">
                      <option v-for="t in SERVICE_TYPES" :key="t" :value="t">{{ t }}</option>
                    </select>
                  </td>
                  <td>
                    <select v-model="s.billingUnit" class="input" :aria-label="`Unidad de ${s.code}`">
                      <option v-for="b in BILLING_UNITS" :key="b" :value="b">{{ b }}</option>
                    </select>
                  </td>
                  <td class="num" :class="{ 'field--invalid': rowInvalid('svc', s.id, 'price') }">
                    <input
                      v-model.number="s.price"
                      class="input input--num"
                      type="number"
                      min="0"
                      :aria-label="`Precio de ${s.code}`"
                    />
                  </td>
                  <td>
                    <div class="check">
                      <input v-model="s.isActive" type="checkbox" :aria-label="`Activar ${s.code}`" />
                    </div>
                  </td>
                  <td class="act">
                    <UiButton size="xs" icon="save" :disabled="busy" @click="saveService(s)">
                      Guardar
                    </UiButton>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <EmptyState
            v-else-if="serviceBusy"
            compact
            icon="loader"
            tone="info"
            title="Cargando catalogo de servicios."
          />

          <div v-else class="empty-pad">
            <EmptyState
              icon="boxes"
              tone="warn"
              title="Sin servicios."
              hint="El catalogo vacio deja al BANCO sin servicios que ofrecer."
            >
              <UiButton size="sm" variant="primary" icon="plus" @click="svcOpen = true">Crear el primero</UiButton>
            </EmptyState>
          </div>
        </Card>

        <BottomSheet v-model="svcOpen" title="Nuevo servicio">
          <form novalidate class="form form-grid" @submit.prevent="addService">
            <label class="field" :class="{ 'field--invalid': invalidKeys.includes('code') }">
              <span class="field__label">Código</span>
              <input v-model="serviceForm.code" class="input" type="text" required />
            </label>
            <label class="field" :class="{ 'field--invalid': invalidKeys.includes('name') }">
              <span class="field__label">Nombre</span>
              <input v-model="serviceForm.name" class="input" type="text" required />
            </label>
            <label class="field">
              <span class="field__label">Tipo</span>
              <select v-model="serviceForm.serviceType" class="input">
                <option v-for="t in SERVICE_TYPES" :key="t" :value="t">{{ t }}</option>
              </select>
            </label>
            <label class="field">
              <span class="field__label">Unidad</span>
              <select v-model="serviceForm.billingUnit" class="input">
                <option v-for="b in BILLING_UNITS" :key="b" :value="b">{{ b }}</option>
              </select>
            </label>
            <label class="field" :class="{ 'field--invalid': invalidKeys.includes('price') }">
              <span class="field__label">Precio</span>
              <input v-model.number="serviceForm.price" class="input" type="number" min="0" />
            </label>
            <label class="field" :class="{ 'field--invalid': invalidKeys.includes('taxRate') }">
              <span class="field__label">IVA (0-1)</span>
              <input v-model.number="serviceForm.taxRate" class="input" type="number" min="0" max="1" step="0.01" placeholder="0" />
            </label>
            <div class="field field--action">
              <UiButton type="submit" variant="primary" icon="plus" :loading="busy">
                Crear servicio
              </UiButton>
            </div>
          </form>
        </BottomSheet>
      </div>
    </template>

    <!-- ------------------------------ Estaciones ---------------------------- -->
    <template v-else-if="tab === 'stations'">
      <div id="panel-stations" class="panels" role="tabpanel" aria-labelledby="tab-stations">
        <Card
          :level="2"
          flush
          icon="warehouse"
          title="Estaciones y horarios"
          hint="Fuera de la ventana de recepción la estación solo entrega vehículos."
        >
          <template #actions>
            <UiButton size="sm" variant="primary" icon="plus" @click="stOpen = true">Nueva</UiButton>
          </template>
          <div v-if="stations.length > 0" class="table-wrap table-inset">
            <table class="stations-table">
              <thead>
                <tr>
                  <th>Estación</th>
                  <th>Sede</th>
                  <th>Sector</th>
                  <th>Desde</th>
                  <th>Hasta</th>
                  <th>Activo</th>
                  <th>Ahora</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                <tr v-for="p in stations" :key="p.id">
                  <td>
                    <span class="cell-strong">{{ p.name }}</span>
                    <span class="cell-sub mono">{{ p.code }} · {{ p.type ?? 'SIN TIPO' }}</span>
                  </td>
                  <td>{{ branchName(p.branchId) }}</td>
                  <td>
                    <select
                      class="input"
                      :value="p.defaultSectorId ?? ''"
                      :aria-label="`Sector por defecto de ${p.name}`"
                      @change="onSectorChange(p, $event)"
                    >
                      <option value="">Sin sector</option>
                      <option v-for="sec in sectorsOf(p.branchId)" :key="sec.id" :value="sec.id">
                        {{ sec.name }}
                      </option>
                    </select>
                  </td>
                  <td :class="{ 'field--invalid': rowInvalid('station', p.id, 'receiveStart') }">
                    <input
                      v-model="p.receiveStart"
                      class="input input--time"
                      type="time"
                      :aria-label="`Hora de inicio de ${p.name}`"
                    />
                  </td>
                  <td :class="{ 'field--invalid': rowInvalid('station', p.id, 'receiveEnd') }">
                    <input
                      v-model="p.receiveEnd"
                      class="input input--time"
                      type="time"
                      :aria-label="`Hora de cierre de ${p.name}`"
                    />
                  </td>
                  <td>
                    <div class="check">
                      <input v-model="p.isActive" type="checkbox" :aria-label="`Activar ${p.name}`" />
                    </div>
                  </td>
                  <td>
                    <span class="pill" :class="p.acceptsIntake ? 'pill--on' : 'pill--off'">
                      <Icon v-if="p.acceptsIntake" name="circle-check" :size="12" />
                      <Icon v-else name="circle-x" :size="12" />
                      {{ p.acceptsIntake ? 'Recibiendo' : 'Cerrado' }}
                    </span>
                  </td>
                  <td class="act">
                    <UiButton size="xs" icon="save" :disabled="busy" @click="saveStation(p)">
                      Guardar
                    </UiButton>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <EmptyState
            v-else-if="stationBusy"
            compact
            icon="loader"
            tone="info"
            title="Cargando estaciones."
          />

          <div v-else class="empty-pad">
            <EmptyState
              icon="warehouse"
              tone="warn"
              title="Sin estaciones."
              hint="Sin estaciones no se pueden asignar usuarios ni recibir vehículos."
            >
              <UiButton size="sm" variant="primary" icon="plus" @click="stOpen = true">Crear la primera</UiButton>
            </EmptyState>
          </div>
        </Card>

        <BottomSheet v-model="stOpen" title="Nueva estación">
          <form novalidate class="form form-grid" @submit.prevent="addStation">
            <label class="field" :class="{ 'field--invalid': invalidKeys.includes('code') }">
              <span class="field__label">Código</span>
              <input v-model="stationForm.code" class="input" type="text" required />
            </label>
            <label class="field" :class="{ 'field--invalid': invalidKeys.includes('name') }">
              <span class="field__label">Nombre</span>
              <input v-model="stationForm.name" class="input" type="text" required />
            </label>
            <label class="field" :class="{ 'field--invalid': invalidKeys.includes('branchId') }">
              <span class="field__label">Sede</span>
              <select
                v-model="stationForm.branchId"
                class="input"
                required
                @change="stationForm.defaultSectorId = ''"
              >
                <option value="" disabled>Seleccione...</option>
                <option v-for="b in branches" :key="b.id" :value="b.id">{{ b.name }}</option>
              </select>
            </label>
            <label class="field" :class="{ 'field--invalid': invalidKeys.includes('type') }">
              <span class="field__label">Tipo</span>
              <select v-model="stationForm.type" class="input" required>
                <option v-for="t in STATION_TYPES" :key="t.value" :value="t.value">
                  {{ t.label }}
                </option>
              </select>
            </label>
            <label class="field">
              <span class="field__label">Sector por defecto</span>
              <select
                v-model="stationForm.defaultSectorId"
                class="input"
                :disabled="!stationForm.branchId"
              >
                <option value="">Sin sector</option>
                <option v-for="sec in sectorsOf(stationForm.branchId)" :key="sec.id" :value="sec.id">
                  {{ sec.name }}
                </option>
              </select>
            </label>
            <label class="field">
              <span class="field__label">Desde</span>
              <input v-model="stationForm.receiveStart" class="input" type="time" />
            </label>
            <label class="field" :class="{ 'field--invalid': invalidKeys.includes('receiveEnd') }">
              <span class="field__label">Hasta</span>
              <input v-model="stationForm.receiveEnd" class="input" type="time" />
            </label>
            <div class="field field--action">
              <UiButton type="submit" variant="primary" icon="plus" :loading="busy">
                Crear estación
              </UiButton>
            </div>
          </form>
        </BottomSheet>
      </div>
    </template>

    <!-- -------------------------------- Turnos ------------------------------ -->
    <template v-else-if="tab === 'shifts'">
      <div id="panel-shifts" class="panels" role="tabpanel" aria-labelledby="tab-shifts">
        <Card
          :level="2"
          flush
          icon="clock"
          title="Turnos operativos"
          hint="Fuera de turno, quien cierre la operación se encarga de las solicitudes de retiro pendientes."
        >
          <div class="banner-zone">
            <p v-if="currentShift" class="banner banner--info alert" role="status">
              <Icon name="info" :size="15" />
              <span>
                Turno actual: <strong>{{ currentShift.name }}</strong>
                ({{ currentShift.startTime }}–{{ currentShift.endTime }})
              </span>
            </p>
            <p v-else class="banner banner--warn alert" role="status">
              <Icon name="warning" :size="15" />
              <span>No hay turno activo en este momento.</span>
            </p>
          </div>

          <div v-if="shifts.length > 0" class="table-wrap table-inset">
            <table class="shifts-table">
              <thead>
                <tr>
                  <th>Código</th>
                  <th>Nombre</th>
                  <th>Desde</th>
                  <th>Hasta</th>
                  <th>Activo</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                <tr v-for="s in shifts" :key="s.id">
                  <td class="mono">{{ s.code }}</td>
                  <td :class="{ 'field--invalid': rowInvalid('shift', s.id, 'name') }">
                    <input v-model="s.name" class="input" type="text" :aria-label="`Nombre de ${s.code}`" />
                  </td>
                  <td :class="{ 'field--invalid': rowInvalid('shift', s.id, 'startTime') }">
                    <input
                      v-model="s.startTime"
                      class="input input--time"
                      type="time"
                      :aria-label="`Hora de inicio de ${s.code}`"
                    />
                  </td>
                  <td :class="{ 'field--invalid': rowInvalid('shift', s.id, 'endTime') }">
                    <input
                      v-model="s.endTime"
                      class="input input--time"
                      type="time"
                      :aria-label="`Hora de cierre de ${s.code}`"
                    />
                  </td>
                  <td>
                    <div class="check">
                      <input v-model="s.isActive" type="checkbox" :aria-label="`Activar ${s.code}`" />
                    </div>
                  </td>
                  <td class="act">
                    <UiButton size="xs" icon="save" :disabled="busy" @click="saveShift(s)">
                      Guardar
                    </UiButton>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <EmptyState
            v-else-if="shiftsBusy"
            compact
            icon="loader"
            tone="info"
            title="Cargando turnos operativos."
          />

          <EmptyState v-else compact icon="clock" tone="warn" title="Sin turnos configurados." />
        </Card>
      </div>
    </template>
  </section>
</template>

<style scoped>
.stack {
  display: flex;
  flex-direction: column;
  gap: 0.9rem;
  min-width: 0;
}

.panels {
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
  min-width: 0;
}

.stat-tiles {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 0.7rem;
}

/* --------------------------------- Pestanas -------------------------------- */

.tabs {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(6.4rem, 1fr));
  gap: 0.3rem;
  padding: 0.3rem;
  background: var(--surface-2);
  border: 1px solid transparent;
  border-radius: var(--radius-lg);
  max-width: 100%;
  overflow: visible;
}

.tabs::-webkit-scrollbar {
  display: none;
}

:root[data-theme='dark'] .tabs {
  border-color: var(--border);
}

.tabs__btn {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  min-height: var(--tap);
  padding: 0 1.05rem;
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--radius-pill);
  color: var(--text-2);
  font-family: inherit;
  font-size: 0.85rem;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color 0.15s ease,
    color 0.15s ease;
}

.tabs__btn:hover {
  background: var(--surface-3);
  color: var(--text);
}

.tabs__btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

/* Activo = relleno en acento: no basta un cambio de tono. */
.tabs__btn--on,
.tabs__btn--on:hover {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--on-accent);
  font-weight: 700;
}

/* --------------------------------- Banners --------------------------------- */

.alert {
  display: flex;
  align-items: flex-start;
  gap: 0.4rem;
}

.alert > span {
  min-width: 0;
}

.banner-zone {
  padding: 0 1.05rem;
}

/* -------------------------------- Formularios ------------------------------ */

.field--action {
  display: flex;
  align-items: flex-end;
}

.input--time {
  width: 6.5rem;
}

.input--num {
  width: 7rem;
}

.assign {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  min-width: 9rem;
}

.assign select {
  min-height: 3.2rem;
}

/* Enlace de receso al formulario asociado desde el estado vacio. */
.jump {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  min-height: var(--tap);
  padding: 0 1rem;
  border: 1px solid transparent;
  border-radius: var(--radius-pill);
  background: var(--accent-soft);
  color: var(--accent-text);
  font-size: 0.78rem;
  font-weight: 600;
}

.jump:hover {
  text-decoration: none;
  background: var(--accent);
  color: var(--on-accent);
}

.jump:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

/* --------------------------------- Tablas ---------------------------------- */

.table-inset {
  margin: 0 1.05rem;
  max-width: calc(100% - 2.1rem);
  border: 1px solid transparent;
  border-radius: var(--radius-lg);
  background: var(--surface-2);
  -webkit-overflow-scrolling: touch;
}

:root[data-theme='dark'] .table-inset {
  border-color: var(--border);
}

.table-inset tbody td {
  border-bottom-color: var(--surface-3);
}

/* Anchos minimos: el scroll horizontal se vuelve un recurso, no un corte. */
.users-table {
  min-width: 1020px;
}

.services-table {
  min-width: 900px;
}

.stations-table {
  min-width: 860px;
}

.shifts-table {
  min-width: 760px;
}

.empty-pad {
  padding: 0.95rem 1.05rem 1.05rem;
}

.cell-strong {
  display: block;
  color: var(--text);
  font-weight: 500;
}

.cell-sub {
  display: block;
  font-size: 0.66rem;
  color: var(--muted);
}

.role {
  display: inline-block;
  padding: 0.12rem 0.6rem;
  border-radius: var(--radius-pill);
  background: var(--surface-3);
  font-family: var(--mono);
  font-size: 0.66rem;
  font-weight: 600;
  color: var(--text-2);
}

.act {
  width: 1%;
  white-space: nowrap;
}

.check {
  display: flex;
  align-items: center;
  justify-content: flex-start;
}

.check input {
  accent-color: var(--accent);
  width: 1.15rem;
  height: 1.15rem;
  cursor: pointer;
}

.check input:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.pill {
  display: inline-flex;
  align-items: center;
  gap: 0.28rem;
  border: 1px solid transparent;
  border-radius: var(--radius-pill);
  font-size: 0.7rem;
  font-weight: 600;
  padding: 0.2rem 0.65rem;
  color: var(--muted);
}

.pill--on {
  color: var(--good);
  background: var(--good-soft);
}

.pill--off {
  color: var(--muted);
  background: var(--surface-3);
}

/* --------------------------------- Modal editar -------------------------------- */

.act-row {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}

.phone-row {
  display: flex;
  gap: 0.4rem;
}

.input--code {
  width: 7.5rem;
  flex: none;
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
  width: min(520px, 100%);
  max-height: 92dvh;
  overflow-y: auto;
  border-radius: var(--radius-xl) var(--radius-xl) 0 0;
  background: var(--surface);
  border: 1px solid transparent;
  box-shadow: var(--shadow-pop);
  padding-bottom: var(--safe-bottom);
}

:root[data-theme='dark'] .modal__box {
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

.modal__x:hover {
  background: var(--surface-2);
  color: var(--text);
}

.modal__foot {
  display: flex;
  justify-content: flex-end;
  padding: 0.6rem 1.2rem 1.2rem;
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

@media (max-width: 600px) {
  .stat-tiles {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .table-inset {
    margin: 0 0.75rem;
    max-width: calc(100% - 1.5rem);
  }

  .banner-zone {
    padding: 0 0.75rem;
  }
}

.sheet-note {
  margin: 0 0 0.9rem;
  color: var(--muted);
  font-size: 0.88rem;
}

.ucards__search {
  width: 100%;
  margin-bottom: 0.8rem;
}

.ucards {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 0.6rem;
}

.ucard {
  background: var(--surface-2);
  border-radius: var(--radius-md);
  padding: 0.8rem 0.9rem;
  display: grid;
  gap: 0.6rem;
}

.ucard__top {
  display: flex;
  align-items: center;
  gap: 0.7rem;
}

.ucard__avatar {
  flex: none;
  width: 2.6rem;
  height: 2.6rem;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background: var(--ink);
  color: var(--on-ink);
  font-weight: 800;
  font-size: 0.85rem;
}

.ucard__who {
  flex: 1;
  min-width: 0;
  display: grid;
}

.ucard__who strong {
  font-size: 0.95rem;
}

.ucard__who small {
  color: var(--muted);
  font-size: 0.76rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ucard__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem 0.8rem;
  color: var(--text-2);
  font-size: 0.82rem;
}

.ucard__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}

.ucard__stations {
  display: grid;
  gap: 0.2rem;
  padding-top: 0.6rem;
  border-top: 1px dashed var(--border-strong);
}

.ucard__check {
  display: flex;
  align-items: center;
  gap: 0.7rem;
  min-height: var(--tap);
  font-size: 0.92rem;
}

.ucard__check input {
  width: 1.2rem;
  height: 1.2rem;
  accent-color: var(--accent);
}

@media (max-width: 700px) {
  :deep(.card__head:has(.tabs)) {
    flex-direction: column;
    align-items: stretch;
  }

  :deep(.card__head:has(.tabs) .card__actions) {
    width: 100%;
    max-width: 100%;
  }

  .tabs {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    width: 100%;
  }
}

@media (min-width: 701px) {
  .ucards {
    display: none;
  }
}

@media (max-width: 700px) {
  .users-desktop {
    display: none;
  }
}
</style>




