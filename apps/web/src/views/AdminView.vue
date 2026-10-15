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
import type { IconName } from '@/components/Icon.vue';
import StatusBadge from '@/components/StatusBadge.vue';
import UiButton from '@/components/ui/Button.vue';
import Card from '@/components/ui/Card.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import SearchSelect from '@/components/SearchSelect.vue';
import ScheduleCalendar from '@/components/ScheduleCalendar.vue';
import StatTile from '@/components/ui/StatTile.vue';
import StatRail from '@/components/ui/StatRail.vue';
import { useDataStore } from '@/stores/data';
import { useOpsAction } from '@/composables/useOpsAction';
import { ADMIN_TAB_MODULES, isModuleVisible } from '@/lib/modules';
import { required, rule } from '@/lib/validation';
import {
  adminUsers,
  createBranch,
  createService,
  createStation,
  createParkingLot,
  deleteBranch,
  deleteParkingLot,
  listBranches,
  listSectors,
  listServices,
  listUserStations,
  listStations,
  listParkingLots,
  listShifts,
  listShiftClosures,
  setSectorParkingLot,
  setUserRoles,
  setUserStations,
  updateBranch,
  updateService,
  updateShift,
  updateStation,
  updateParkingLot,
  type BranchRecord,
  type SectorOption,
  type ServiceRecord,
  type ShiftRecord,
  type ShiftClosureRecord,
  type StationOption,
  type ParkingLotOption,
} from '@/core/operations';
import { activeShift } from '@/lib/shifts';
import { dateTime, money } from '@/lib/format';

const store = useDataStore();
const { dataset } = storeToRefs(store);
const { busy, error, notice, invalidKeys, validate, run } = useOpsAction();

const STATION_TYPES = [
  { value: 'BANK', label: 'Banco' },
  { value: 'RESTAURANT', label: 'Restaurante' },
  { value: 'HOTEL', label: 'Hotel' },
  { value: 'REFERENCE', label: 'Referencia' },
] as const;

/** Una ventana horaria cerrada mal: vacio se permite (sin ventana). */
function windowOk(start: string, end: string): boolean {
  if (!start || !end) return true;
  return end > start;
}

type Tab = 'sedes' | 'users' | 'services' | 'stations' | 'parking' | 'shifts' | 'cronograma' | 'novedades';
const VALID_TABS: readonly Tab[] = [
  'sedes',
  'users',
  'services',
  'stations',
  'parking',
  'shifts',
  'cronograma',
  'novedades',
];

const route = useRoute();
const router = useRouter();

/** Tab inicial a partir de `?tab=` (los enlaces del menu lateral lo usan). */
function tabFromQuery(): Tab {
  const value = route.query.tab;
  return typeof value === 'string' && (VALID_TABS as readonly string[]).includes(value)
    ? (value as Tab)
    : 'sedes';
}
const tab = ref<Tab>(tabFromQuery());

// Deep links del shell (`/admin?tab=users`) y de la barra del admin.
watch(
  () => route.query.tab,
  () => {
    tab.value = tabFromQuery();
  },
);

// Al navegar dentro de la seccion se refleja en la URL para poder compartirla.
watch(tab, (value) => {
  if (route.query.tab !== value) {
    void router.replace({ query: { ...route.query, tab: value } });
  }
});

/**
 * Navegacion lateral del admin. Agrupa las secciones por area para que cada
 * cosa tenga un lugar predecible. El orden sigue el flujo fisico de una sede:
 * primero donde opera (sede/estaciones/parqueaderos), luego como opera (turnos),
 * el catalogo de servicios y por ultimo el acceso.
 */
interface AdminNavItem {
  id: Tab;
  label: string;
  icon: IconName;
  hint: string;
}
interface AdminNavGroup {
  section: string;
  items: AdminNavItem[];
}
const ADMIN_NAV: AdminNavGroup[] = [
  {
    section: 'Sede y espacios',
    items: [
      { id: 'sedes', label: 'Sedes', icon: 'building', hint: 'Datos y capacidad de cada sede' },
      { id: 'stations', label: 'Estaciones', icon: 'warehouse', hint: 'Puntos de recepción y horario' },
      { id: 'parking', label: 'Parqueaderos', icon: 'parking', hint: 'Ubicaciones y sectores' },
    ],
  },
  {
    section: 'Operación',
    items: [
      { id: 'shifts', label: 'Turnos', icon: 'clock', hint: 'Horarios del personal' },
      {
        id: 'cronograma',
        label: 'Cronograma',
        icon: 'calendar',
        hint: 'Turnos, puestos y personal por fecha',
      },
      {
        id: 'novedades',
        label: 'Novedades',
        icon: 'warning',
        hint: 'Daños reportados en las entregas',
      },
    ],
  },
  {
    section: 'Catálogo',
    items: [{ id: 'services', label: 'Servicios', icon: 'boxes', hint: 'Precios y cobro' }],
  },
  {
    section: 'Acceso',
    items: [{ id: 'users', label: 'Cuentas', icon: 'users', hint: 'Usuarios, roles y estaciones' }],
  },
];

/** Navegacion filtrada por visibilidad de modulos (el DEVELOPER ve todo). */
const visibleAdminNav = computed<AdminNavGroup[]>(() =>
  ADMIN_NAV.map((group) => ({
    ...group,
    items: group.items.filter((item) => {
      const key = ADMIN_TAB_MODULES[item.id];
      return !key || isModuleVisible(key);
    }),
  })).filter((group) => group.items.length > 0),
);

/** Descripcion corta de la seccion activa (para el encabezado del panel). */
const activeSection = computed(
  () => visibleAdminNav.value.flatMap((g) => g.items).find((i) => i.id === tab.value) ?? null,
);

// Si el modulo de la seccion activa no es visible, saltar a la primera visible.
watch(
  visibleAdminNav,
  (groups) => {
    const ids = groups.flatMap((g) => g.items.map((i) => i.id));
    const first = ids[0];
    if (first && !ids.includes(tab.value)) {
      tab.value = first;
    }
  },
  { immediate: true },
);

/**
 * Alta de entidades en un modal. Antes cada formulario "Nuevo …" vivia debajo
 * de su tabla y habia que bajar para crear. Ahora se abre desde el boton
 * "+ Nuevo" de la cabecera de la lista, sobre la misma vista.
 */
type NewKind = 'account' | 'password' | 'service' | 'station' | 'parking' | 'branch';
const newModal = ref<NewKind | null>(null);

/**
 * Corre el alta y cierra el modal solo si salio bien. Si `validate` o `run`
 * dejaron un `error`, el modal queda abierto para corregir.
 */
async function submitNew(handler: () => Promise<void>): Promise<void> {
  await handler();
  if (!error.value) newModal.value = null;
}

const ROLES = ['ADMIN', 'DEVELOPER', 'VALET', 'BANCO', 'KEY'] as const;

const users = computed(() => dataset.value.users);

const userOptions = computed(() =>
  users.value.map((u) => ({
    value: u.id,
    label: u.email,
    hint: `${u.name} ${u.lastName ?? ''}`.trim() || u.roles.join(' + '),
  })),
);
const branches = computed(() => dataset.value.branches);

function branchName(id: string | null): string {
  if (!id) return 'Todas las sedes';
  return branches.value.find((b) => b.id === id)?.name ?? '—';
}

/* ---------------------------------- Sedes ---------------------------------- */

const sedes = ref<BranchRecord[]>([]);
const sedesBusy = ref(false);
const sedesForm = reactive({
  code: '',
  name: '',
  city: '',
  address: '',
  totalCapacity: 0,
  timezone: 'America/Bogota',
});

async function loadBranches(): Promise<void> {
  sedesBusy.value = true;
  try {
    sedes.value = await listBranches();
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    sedesBusy.value = false;
  }
}

/** Refresca el catálogo local y el dataset global (los combos de sede lo usan). */
async function refreshBranches(): Promise<void> {
  await store.reloadCoalesced({ freshAfter: true });
  await loadBranches();
}

async function addBranch(): Promise<void> {
  if (
    !validate([
      required('branchCode', 'Código', sedesForm.code),
      required('branchName', 'Nombre', sedesForm.name),
      rule(
        'branchCapacity',
        'Capacidad',
        Number.isInteger(Number(sedesForm.totalCapacity)) && Number(sedesForm.totalCapacity) >= 0,
        'La capacidad no puede ser negativa.',
      ),
    ])
  ) {
    return;
  }
  const ok = await run(
    () =>
      createBranch({
        code: sedesForm.code.trim(),
        name: sedesForm.name.trim(),
        city: sedesForm.city.trim() || null,
        address: sedesForm.address.trim() || null,
        totalCapacity: Number(sedesForm.totalCapacity) || 0,
        timezone: sedesForm.timezone.trim() || 'America/Bogota',
      }),
    'Sede creada',
  );
  if (ok !== undefined) {
    sedesForm.code = '';
    sedesForm.name = '';
    sedesForm.city = '';
    sedesForm.address = '';
    sedesForm.totalCapacity = 0;
    await refreshBranches();
  }
}

const editBranch = ref<BranchRecord | null>(null);

function openBranch(b: BranchRecord): void {
  editBranch.value = { ...b };
}

async function saveBranch(): Promise<void> {
  const b = editBranch.value;
  if (!b) return;
  if (
    !validate([
      required('branch.name', 'Nombre', b.name),
      rule(
        'branch.capacity',
        'Capacidad',
        Number.isInteger(Number(b.totalCapacity)) && Number(b.totalCapacity) >= 0,
        'La capacidad no puede ser negativa.',
      ),
    ])
  ) {
    return;
  }
  const ok = await run(
    () =>
      updateBranch(b.id, {
        name: b.name,
        city: b.city,
        address: b.address,
        totalCapacity: Number(b.totalCapacity) || 0,
        timezone: b.timezone,
        isActive: b.isActive,
      }),
    'Sede guardada',
  );
  if (ok !== undefined) {
    editBranch.value = null;
    await refreshBranches();
  }
}

async function removeBranch(b: BranchRecord): Promise<void> {
  const confirmed = window.confirm(
    `Eliminar la sede ${b.name}? Se quitarán sus parqueaderos, sectores y espacios asociados.`,
  );
  if (!confirmed) return;
  const ok = await run(() => deleteBranch(b.id), 'Sede eliminada');
  if (ok !== undefined) {
    editBranch.value = null;
    await refreshBranches();
  }
}

/* --------------------------------- Cuentas -------------------------------- */

const userForm = reactive({
  document: '',
  documentType: 'CC',
  password: '',
  roleCodes: ['VALET'] as string[],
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
  userForm.roleCodes = ['VALET'];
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
      rule('roleCodes', 'Roles', userForm.roleCodes.length > 0, 'Selecciona al menos un rol.'),
    ])
  ) {
    return;
  }
  const document = userForm.document.trim();
  const email = document.includes('@') ? document : `${document}@valetparking.local`;
  const roleCodes = [...userForm.roleCodes];
  const created = await run(async () => {
    const res = await adminUsers<{ id: string }>('create', {
      email,
      password: userForm.password,
      role_code: roleCodes[0],
      name: userForm.name.trim() || undefined,
      last_name: userForm.lastName.trim() || undefined,
      phone: userForm.phone.trim() ? `${userForm.countryCode}${userForm.phone.trim()}` : null,
      branch_id: userForm.branchId || null,
      document_type: document.includes('@') ? null : userForm.documentType,
      document_number: document.includes('@') ? null : document,
    });
    if (roleCodes.length > 1) await setUserRoles(res.id, roleCodes);
    return res;
  }, 'Cuenta creada');
  if (created !== undefined) resetUserForm();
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
  if (ok !== undefined) pwdForm.password = '';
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
  roleCodes: ['VALET'] as string[],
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
  editForm.roleCodes = u.roles.length > 0 ? [...u.roles] : [u.role];
}

function closeEdit(): void {
  editForm.userId = '';
}

async function saveEdit(): Promise<void> {
  if (!editForm.userId) return;
  if (!validate([rule('roleCodes', 'Roles', editForm.roleCodes.length > 0, 'Selecciona al menos un rol.')])) {
    return;
  }
  const roleCodes = [...editForm.roleCodes];
  const userId = editForm.userId;
  const stationIds = links.value[userId] ?? [];
  const ok = await run(async () => {
    await adminUsers('update', {
      user_id: userId,
      name: editForm.name.trim() || undefined,
      last_name: editForm.lastName.trim() || undefined,
      phone: editForm.phone.trim() ? `${editForm.countryCode}${editForm.phone.trim()}` : null,
      branch_id: editForm.branchId || null,
      role_code: roleCodes[0],
    });
    await setUserRoles(userId, roleCodes);
    await setUserStations(userId, stationIds);
  }, 'Cuenta actualizada');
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

/* ------------------------------ Estaciones --------------------------------- */

const stations = ref<StationOption[]>([]);
const sectors = ref<SectorOption[]>([]);
const stationBusy = ref(false);

/** Sectores visibles en un combo: los de la sede indicada. */
function sectorsOf(branchId: string | null): SectorOption[] {
  if (!branchId) return [];
  return sectors.value.filter((sector) => sector.branchId === branchId);
}

/** Nombre del sector por defecto de una estacion (o "Sin sector"). */
function sectorName(branchId: string | null, sectorId: string | null): string {
  if (!sectorId) return 'Sin sector';
  return sectorsOf(branchId).find((sector) => sector.id === sectorId)?.name ?? 'Sin sector';
}

const stationForm = reactive({
  code: '',
  name: '',
  branchId: '',
  type: 'BANK',
  defaultSectorId: '',
  latitude: null as number | null,
  longitude: null as number | null,
  radiusM: 150,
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

/** Borrador de edicion: se copia la fila para poder cancelar sin ensuciarla. */
const editStation = ref<StationOption | null>(null);

function openStation(p: StationOption): void {
  editStation.value = { ...p };
}

async function saveStation(): Promise<void> {
  const p = editStation.value;
  if (!p) return;
  if (
    !validate([
      rule(
        'station.radius',
        'Radio',
        Number(p.radiusM) >= 20 && Number(p.radiusM) <= 5000,
        'El radio debe estar entre 20 y 5000 metros.',
      ),
      rule(
        'station.receiveEnd',
        'Hasta',
        windowOk(p.receiveStart, p.receiveEnd),
        'La hora "Hasta" tiene que ser posterior a "Desde".',
      ),
    ])
  ) {
    return;
  }
  const ok = await run(
    () =>
      updateStation(p.id, {
        name: p.name,
        type: p.type,
        branchId: p.branchId ?? undefined,
        defaultSectorId: p.defaultSectorId || null,
        latitude: coord(p.latitude),
        longitude: coord(p.longitude),
        radiusM: Number(p.radiusM) || 150,
        receiveStart: p.receiveStart,
        receiveEnd: p.receiveEnd,
        isActive: p.isActive,
      }),
    'Estacion guardada',
  );
  if (ok !== undefined) {
    editStation.value = null;
    await loadStations();
  }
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
        latitude: coord(stationForm.latitude),
        longitude: coord(stationForm.longitude),
        radiusM: Number(stationForm.radiusM) || 150,
        receiveStart: stationForm.receiveStart,
        receiveEnd: stationForm.receiveEnd,
      }),
    'Estacion creada',
  );
  if (ok !== undefined) {
    stationForm.code = '';
    stationForm.name = '';
    stationForm.defaultSectorId = '';
    stationForm.latitude = null;
    stationForm.longitude = null;
    await loadStations();
  }
}

/* ------------------------------- Parqueaderos ------------------------------ */

const lots = ref<ParkingLotOption[]>([]);
const lotBusy = ref(false);
const locating = ref<string | null>(null);
const lotForm = reactive({
  branchId: '',
  code: '',
  name: '',
  address: '',
  latitude: null as number | null,
  longitude: null as number | null,
  radiusM: 150,
});

/** Parqueaderos de una sede (para el combo de sectores). */
function lotsOf(branchId: string): ParkingLotOption[] {
  return lots.value.filter((lot) => lot.branchId === branchId);
}

/** Normaliza un campo de coordenada: vacio cuenta como "sin ubicacion". */
function coord(value: number | null): number | null {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

async function loadLots(): Promise<void> {
  lotBusy.value = true;
  try {
    lots.value = await listParkingLots();
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    lotBusy.value = false;
  }
}

async function addLot(): Promise<void> {
  if (
    !validate([
      required('lotCode', 'Codigo', lotForm.code),
      required('lotName', 'Nombre', lotForm.name),
      required('lotBranch', 'Sede', lotForm.branchId),
      rule(
        'lotRadius',
        'Radio',
        Number(lotForm.radiusM) >= 20 && Number(lotForm.radiusM) <= 5000,
        'El radio debe estar entre 20 y 5000 metros.',
      ),
    ])
  ) {
    return;
  }
  const ok = await run(
    () =>
      createParkingLot({
        branchId: lotForm.branchId,
        code: lotForm.code.trim(),
        name: lotForm.name.trim(),
        address: lotForm.address.trim() || null,
        latitude: coord(lotForm.latitude),
        longitude: coord(lotForm.longitude),
        radiusM: Number(lotForm.radiusM) || 150,
      }),
    'Parqueadero creado',
  );
  if (ok !== undefined) {
    lotForm.code = '';
    lotForm.name = '';
    lotForm.address = '';
    lotForm.latitude = null;
    lotForm.longitude = null;
    await loadLots();
  }
}

const editLot = ref<ParkingLotOption | null>(null);

function openLot(l: ParkingLotOption): void {
  editLot.value = { ...l };
}

async function saveLot(): Promise<void> {
  const l = editLot.value;
  if (!l) return;
  if (
    !validate([
      required('lot.name', 'Nombre', l.name),
      rule(
        'lot.radius',
        'Radio',
        Number(l.radiusM) >= 20 && Number(l.radiusM) <= 5000,
        'El radio debe estar entre 20 y 5000 metros.',
      ),
    ])
  ) {
    return;
  }
  const ok = await run(
    () =>
      updateParkingLot(l.id, {
        name: l.name,
        address: l.address,
        latitude: coord(l.latitude),
        longitude: coord(l.longitude),
        radiusM: Number(l.radiusM) || 150,
        isActive: l.isActive,
      }),
    'Parqueadero guardado',
  );
  if (ok !== undefined) {
    editLot.value = null;
    await loadLots();
  }
}

async function removeLot(l: ParkingLotOption): Promise<void> {
  if (!window.confirm(`Eliminar el parqueadero ${l.name}?`)) return;
  await run(() => deleteParkingLot(l.id), 'Parqueadero eliminado');
  await loadLots();
}

/**
 * Toma la ubicacion actual para la geocerca: pararse en el parqueadero y
 * capturar sus coordenadas evita escribir latitud/longitud a mano.
 */
function captureLocation(
  target: { latitude: number | null; longitude: number | null },
  key: string,
): void {
  if (!('geolocation' in navigator)) {
    error.value = 'Este dispositivo no soporta geolocalización.';
    return;
  }
  locating.value = key;
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      target.latitude = Number(pos.coords.latitude.toFixed(6));
      target.longitude = Number(pos.coords.longitude.toFixed(6));
      locating.value = null;
    },
    () => {
      error.value = 'No se pudo obtener la ubicación. Revisa el permiso de ubicación.';
      locating.value = null;
    },
    { enableHighAccuracy: true, timeout: 15_000 },
  );
}

/** Asigna (o quita, con "Sin parqueadero") el parqueadero de un sector. */
async function onSectorLot(s: SectorOption, event: Event): Promise<void> {
  const value = (event.target as HTMLSelectElement).value || null;
  s.parkingLotId = value;
  await run(() => setSectorParkingLot(s.id, value), 'Sector asignado');
}

/* --------------------------------- Turnos ---------------------------------- */

const shifts = ref<ShiftRecord[]>([]);
const shiftsBusy = ref(false);
const closures = ref<ShiftClosureRecord[]>([]);
const closuresBusy = ref(false);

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

/** Cierres de caja automaticos: el turno que termino y como quedo su caja. */
async function loadClosures(): Promise<void> {
  closuresBusy.value = true;
  try {
    closures.value = await listShiftClosures(null, 24);
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    closuresBusy.value = false;
  }
}

function closureShiftName(shiftId: string): string {
  return shifts.value.find((s) => s.id === shiftId)?.name ?? '—';
}

function closureDate(iso: string): string {
  return new Date(`${iso}T00:00:00`).toLocaleDateString('es-CO', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function closureAt(iso: string): string {
  return new Date(iso).toLocaleString('es-CO', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/* ------------------------------- Novedades --------------------------------- */

function orderById(orderId: string) {
  return dataset.value.orders.find((o) => o.id === orderId);
}

function claimPlate(orderId: string): string {
  const vehicleId = orderById(orderId)?.vehicleId;
  return dataset.value.vehicles.find((v) => v.id === vehicleId)?.plate ?? '—';
}

function claimClient(orderId: string): string {
  const customerId = orderById(orderId)?.userId;
  const customer = dataset.value.customers.find((c) => c.id === customerId);
  return customer ? `${customer.name} ${customer.lastName}`.trim() : '—';
}

const CLAIM_STATUS_LABELS: Record<string, string> = {
  OPEN: 'Abierta',
  IN_REVIEW: 'En revisión',
  APPROVED: 'Aprobada',
  PAID: 'Pagada',
  REJECTED: 'Rechazada',
};

/** Daños reportados en las entregas, mas recientes primero. */
const damageClaims = computed(() =>
  [...dataset.value.damageClaims].sort((a, b) => b.openedAt.localeCompare(a.openedAt)),
);

const editShift = ref<ShiftRecord | null>(null);

function openShift(s: ShiftRecord): void {
  editShift.value = { ...s };
}

async function saveShift(): Promise<void> {
  const s = editShift.value;
  if (!s) return;
  if (
    !validate([
      required('shift.name', 'Nombre', s.name),
      required('shift.startTime', 'Desde', s.startTime),
      required('shift.endTime', 'Hasta', s.endTime),
      rule(
        'shift.endTime',
        'Hasta',
        windowOk(s.startTime, s.endTime),
        'La hora "Hasta" tiene que ser posterior a "Desde".',
      ),
    ])
  ) {
    return;
  }
  const ok = await run(
    () =>
      updateShift(s.id, {
        name: s.name,
        startTime: s.startTime,
        endTime: s.endTime,
        isActive: s.isActive,
      }),
    'Turno guardado',
  );
  if (ok !== undefined) {
    editShift.value = null;
    await loadShifts();
  }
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
    await loadServices();
  }
}

const editService = ref<ServiceRecord | null>(null);

function openService(s: ServiceRecord): void {
  editService.value = { ...s };
}

async function saveService(): Promise<void> {
  const s = editService.value;
  if (!s) return;
  if (
    !validate([
      required('service.name', 'Nombre', s.name),
      rule(
        'service.price',
        'Precio',
        Number.isFinite(Number(s.price)) && Number(s.price) >= 0,
        'El precio no puede ser negativo.',
      ),
    ])
  ) {
    return;
  }
  const ok = await run(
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
  if (ok !== undefined) {
    editService.value = null;
    await loadServices();
  }
}

/* --------------------------------- Filtros --------------------------------- */

/**
 * Busqueda insensible a mayusculas y tildes: comparar "medellin" contra
 * "Medellín" es lo esperable. Se normaliza a NFD y se quitan los diacriticos.
 */
function normalize(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function matches(query: string, fields: Array<string | null | undefined>): boolean {
  const q = normalize(query.trim());
  if (!q) return true;
  return fields.some((f) => normalize(f ?? '').includes(q));
}

const userQuery = ref('');
const filteredUsers = computed(() =>
  users.value.filter((u) =>
    matches(userQuery.value, [u.name, u.lastName, u.email, u.phone, u.roles.join(' ')]),
  ),
);

const serviceQuery = ref('');
const filteredServices = computed(() =>
  services.value.filter((s) =>
    matches(serviceQuery.value, [s.code, s.name, s.serviceType]),
  ),
);

const stationQuery = ref('');
const filteredStations = computed(() =>
  stations.value.filter((p) =>
    matches(stationQuery.value, [p.name, p.code, p.type, branchName(p.branchId)]),
  ),
);

const lotQuery = ref('');
const filteredLots = computed(() =>
  lots.value.filter((l) =>
    matches(lotQuery.value, [l.name, l.code, l.address, branchName(l.branchId)]),
  ),
);

const sedeQuery = ref('');
const filteredSedes = computed(() =>
  sedes.value.filter((b) =>
    matches(sedeQuery.value, [b.name, b.code, b.city, b.address]),
  ),
);

const shiftQuery = ref('');
const filteredShifts = computed(() =>
  shifts.value.filter((s) => matches(shiftQuery.value, [s.name, s.code])),
);

/* ------------------------------- Métricas ---------------------------------- */

interface AdminStat {
  label: string;
  value: string | number;
  icon: IconName;
  tone?: 'neutral' | 'good' | 'warn' | 'accent' | 'ink';
}

/**
 * Las metricas de la cabecera cambian segun la seccion: los conteos globales
 * de las 6 areas competian por atencion y no aportaban al trabajo en curso.
 */
const statTiles = computed<AdminStat[]>(() => {
  switch (tab.value) {
    case 'sedes': {
      const capacidad = sedes.value.reduce((sum, b) => sum + b.totalCapacity, 0);
      return [
        { label: 'Sedes', value: sedes.value.length, icon: 'building', tone: 'accent' },
        { label: 'Activas', value: sedes.value.filter((b) => b.isActive).length, icon: 'circle-check', tone: 'good' },
        { label: 'Capacidad total', value: capacidad, icon: 'parking' },
      ];
    }
    case 'stations': {
      const branchCount = new Set(stations.value.map((p) => p.branchId).filter(Boolean)).size;
      return [
        { label: 'Estaciones', value: stations.value.length, icon: 'warehouse', tone: 'accent' },
        {
          label: 'Recibiendo ahora',
          value: stations.value.filter((p) => p.acceptsIntake).length,
          icon: 'circle-check',
          tone: 'good',
        },
        { label: 'Sedes con estación', value: branchCount, icon: 'building' },
      ];
    }
    case 'parking': {
      const sinParqueadero = sectors.value.filter((s) => !s.parkingLotId).length;
      return [
        { label: 'Parqueaderos', value: lots.value.length, icon: 'parking', tone: 'accent' },
        { label: 'Sectores', value: sectors.value.length, icon: 'boxes' },
        {
          label: 'Sectores sin parqueadero',
          value: sinParqueadero,
          icon: 'circle-alert',
          tone: sinParqueadero > 0 ? 'warn' : 'good',
        },
      ];
    }
    case 'services': {
      const tipos = new Set(services.value.map((s) => s.serviceType)).size;
      return [
        { label: 'Servicios', value: services.value.length, icon: 'boxes', tone: 'accent' },
        { label: 'Activos', value: services.value.filter((s) => s.isActive).length, icon: 'circle-check', tone: 'good' },
        { label: 'Tipos', value: tipos, icon: 'hash' },
      ];
    }
    case 'shifts':
      return [
        { label: 'Turnos', value: shifts.value.length, icon: 'clock', tone: 'accent' },
        { label: 'Activos', value: shifts.value.filter((s) => s.isActive).length, icon: 'circle-check', tone: 'good' },
        {
          label: 'Turno actual',
          value: currentShift.value ? currentShift.value.name : 'Sin turno',
          icon: 'timer',
          tone: currentShift.value ? 'ink' : 'warn',
        },
      ];
    case 'cronograma':
      return [
        { label: 'Turnos activos', value: shifts.value.filter((s) => s.isActive).length, icon: 'clock', tone: 'accent' },
        { label: 'Puestos', value: stations.value.length, icon: 'warehouse' },
        { label: 'Personal', value: users.value.length, icon: 'users' },
      ];
    case 'users':
    default: {
      const roles = new Set(users.value.flatMap((u) => u.roles)).size;
      return [
        { label: 'Cuentas', value: users.value.length, icon: 'users', tone: 'accent' },
        { label: 'Activas', value: users.value.filter((u) => u.status === 'ACTIVE').length, icon: 'circle-check', tone: 'good' },
        { label: 'Roles', value: roles, icon: 'shield' },
      ];
    }
  }
});

/**
 * Carga perezosa: cada seccion trae solo los datos que necesita, la primera
 * vez que se abre. Asi entrar al admin no dispara las seis consultas ni
 * cuando solo se va a mirar una seccion.
 */
const loadedTabs = new Set<Tab>();

async function loadTab(value: Tab): Promise<void> {
  if (!store.live || loadedTabs.has(value)) return;
  loadedTabs.add(value);
  switch (value) {
    case 'sedes':
      await loadBranches();
      break;
    case 'users':
      await loadAssignments();
      break;
    case 'services':
      await loadServices();
      break;
    case 'stations':
      await loadStations();
      break;
    case 'parking':
      await loadLots();
      break;
    case 'shifts':
      await Promise.all([loadShifts(), loadClosures()]);
      break;
    case 'cronograma':
      await Promise.all([loadStations(), loadShifts()]);
      break;
  }
}

onMounted(async () => {
  if (!store.live) return;
  stationForm.branchId = branches.value[0]?.id ?? '';
  lotForm.branchId = branches.value[0]?.id ?? '';
  await loadTab(tab.value);
});

// Al cambiar de seccion se cargan sus datos la primera vez (cache por tab).
watch(tab, (value) => {
  void loadTab(value);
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
        <StatTile
          v-for="stat in statTiles"
          :key="stat.label"
          :label="stat.label"
          :value="stat.value"
          :icon="stat.icon"
          :tone="stat.tone"
        />
      </StatRail>
    </Card>

    <div class="admin">
      <nav class="admin__rail" aria-label="Secciones de administración">
        <template v-for="group in visibleAdminNav" :key="group.section">
          <p class="admin__section">{{ group.section }}</p>
          <button
            v-for="item in group.items"
            :key="item.id"
            type="button"
            class="admin__link"
            :class="{ 'admin__link--on': tab === item.id }"
            :aria-current="tab === item.id ? 'page' : undefined"
            @click="tab = item.id"
          >
            <Icon :name="item.icon" :size="16" />
            <span class="admin__label">{{ item.label }}</span>
          </button>
        </template>
      </nav>

      <div class="admin__panel">
        <header v-if="activeSection" class="admin__head">
          <h2 class="admin__title">{{ activeSection.label }}</h2>
          <p class="admin__hint">{{ activeSection.hint }}</p>
        </header>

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

    <!-- ------------------------------ Cronograma ---------------------------- -->
    <ScheduleCalendar v-if="tab === 'cronograma'" />

    <!-- ------------------------------- Cuentas ------------------------------ -->
    <template v-if="tab === 'users'">
      <div id="panel-users" class="panels">
        <div v-if="newModal === 'account'" class="modal" @click.self="newModal = null">
          <div class="modal__box">
            <header class="modal__head">
              <h3>Nueva cuenta</h3>
              <p class="modal__sub">
                El documento y la contraseña son las credenciales de acceso.
              </p>
              <button type="button" class="modal__x" @click="newModal = null">×</button>
            </header>
            <form novalidate class="form form-grid" @submit.prevent="submitNew(createAccount)">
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
            <div class="field field--roles" :class="{ 'field--invalid': invalidKeys.includes('roleCodes') }">
              <span class="field__label">Roles (el primero es el principal)</span>
              <div class="rolechecks">
                <label v-for="r in ROLES" :key="r" class="rolecheck">
                  <input type="checkbox" :value="r" v-model="userForm.roleCodes" />
                  <span>{{ r }}</span>
                </label>
              </div>
            </div>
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
              <UiButton type="button" variant="ghost" :disabled="busy" @click="newModal = null">
                Cancelar
              </UiButton>
            </div>
            </form>
          </div>
        </div>

        <div v-if="newModal === 'password'" class="modal" @click.self="newModal = null">
          <div class="modal__box">
            <header class="modal__head">
              <h3>Restablecer contraseña</h3>
              <p class="modal__sub">Minimo 6 caracteres.</p>
              <button type="button" class="modal__x" @click="newModal = null">×</button>
            </header>
            <form novalidate class="form form-grid" @submit.prevent="submitNew(changePassword)">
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
              <UiButton type="button" variant="ghost" :disabled="busy" @click="newModal = null">
                Cancelar
              </UiButton>
            </div>
            </form>
          </div>
        </div>

        <Card
          :level="2"
          flush
          icon="users"
          title="Usuarios"
          :hint="`${filteredUsers.length} de ${users.length} cuentas`"
        >
          <template #actions>
            <input
              v-model="userQuery"
              class="input input--search"
              type="search"
              placeholder="Buscar cuenta…"
              aria-label="Buscar cuentas"
            />
            <UiButton size="sm" variant="primary" icon="plus" :disabled="busy" @click="newModal = 'account'">
              Nueva cuenta
            </UiButton>
            <UiButton size="sm" variant="outline" icon="key" :disabled="busy" @click="newModal = 'password'">
              Contraseña
            </UiButton>
          </template>
          <div v-if="users.length > 0" class="table-wrap table-inset">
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
                <tr v-if="filteredUsers.length === 0">
                  <td colspan="7" class="empty-row">Sin cuentas que coincidan con la búsqueda.</td>
                </tr>
                <tr v-for="u in filteredUsers" :key="u.id">
                  <td>
                    <span class="cell-strong">{{ u.name }} {{ u.lastName }}</span>
                    <span v-if="u.phone" class="cell-sub mono">{{ u.phone }}</span>
                  </td>
                  <td class="mono">{{ u.email }}</td>
                  <td>
                    <span class="rolechips">
                      <span v-for="r in u.roles" :key="r" class="role">{{ r }}</span>
                    </span>
                  </td>
                  <td>{{ branchName(u.branchId) }}</td>
                  <td><StatusBadge :status="u.status" /></td>
                  <td>
                    <template
                      v-if="['VALET', 'BANCO', 'KEY', 'ADMIN', 'DEVELOPER'].includes(u.role)"
                    >
                      <span v-if="(links[u.id]?.length ?? 0) === 0" class="cell-sub">Sin asignar</span>
                      <span v-else class="cell-sub">{{ links[u.id]?.length }} asignadas</span>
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
              <button class="jump" type="button" @click="newModal = 'account'">
                <Icon name="plus" :size="14" />
                Crear la primera cuenta
              </button>
            </EmptyState>
          </div>

          <div v-if="editingUser" class="modal" @click.self="closeEdit">
            <div class="modal__box">
              <header class="modal__head">
                <h3>Editar cuenta</h3>
                <p class="modal__sub">
                  {{ editingUser.email }} · {{ editingUser.roles.join(' + ') }}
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
                <div class="field field--roles" :class="{ 'field--invalid': invalidKeys.includes('roleCodes') }">
                  <span class="field__label">Roles (el primero es el principal)</span>
                  <div class="rolechecks">
                    <label v-for="r in ROLES" :key="r" class="rolecheck">
                      <input type="checkbox" :value="r" v-model="editForm.roleCodes" />
                      <span>{{ r }}</span>
                    </label>
                  </div>
                </div>
                <label class="field">
                  <span class="field__label">Sede</span>
                  <select v-model="editForm.branchId" class="input">
                    <option value="">Todas las sedes</option>
                    <option v-for="b in branches" :key="b.id" :value="b.id">{{ b.name }}</option>
                  </select>
                </label>
                <div
                  v-if="['VALET', 'BANCO', 'KEY', 'ADMIN', 'DEVELOPER'].includes(editingUser.role)"
                  class="field field--roles"
                >
                  <span class="field__label">Estaciones asignadas</span>
                  <select
                    v-model="links[editingUser.id]"
                    class="input"
                    multiple
                    size="5"
                    :aria-label="`Estaciones asignadas a ${editingUser.name} ${editingUser.lastName}`"
                  >
                    <option v-for="p in stations" :key="p.id" :value="p.id">{{ p.name }}</option>
                  </select>
                </div>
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
      <div id="panel-services" class="panels">
        <Card
          :level="2"
          flush
          icon="boxes"
          title="Catalogo de servicios"
          :hint="`${filteredServices.length} de ${services.length} · los activos aparecen en el formulario del BANCO.`"
        >
          <template #actions>
            <input
              v-model="serviceQuery"
              class="input input--search"
              type="search"
              placeholder="Buscar servicio…"
              aria-label="Buscar servicios"
            />
            <UiButton size="sm" variant="primary" icon="plus" :disabled="busy" @click="newModal = 'service'">
              Nuevo servicio
            </UiButton>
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
                <tr v-if="filteredServices.length === 0">
                  <td colspan="7" class="empty-row">Sin servicios que coincidan con la búsqueda.</td>
                </tr>
                <tr v-for="s in filteredServices" :key="s.id">
                  <td class="mono">{{ s.code }}</td>
                  <td><span class="cell-strong">{{ s.name }}</span></td>
                  <td>{{ s.serviceType }}</td>
                  <td>{{ s.billingUnit }}</td>
                  <td class="num mono">{{ s.price.toLocaleString('es-CO') }}</td>
                  <td>{{ s.isActive ? 'Activo' : 'Inactivo' }}</td>
                  <td class="act">
                    <UiButton
                      size="xs"
                      variant="outline"
                      icon="settings"
                      :disabled="busy"
                      :aria-label="`Editar el servicio ${s.code}`"
                      @click="openService(s)"
                    >
                      Editar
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
              <button class="jump" type="button" @click="newModal = 'service'">
                <Icon name="plus" :size="14" />
                Crear el primero
              </button>
            </EmptyState>
          </div>
        </Card>

        <div v-if="newModal === 'service'" class="modal" @click.self="newModal = null">
          <div class="modal__box">
            <header class="modal__head">
              <h3>Nuevo servicio</h3>
              <p class="modal__sub">Se suma al catalogo que ofrece el BANCO.</p>
              <button type="button" class="modal__x" @click="newModal = null">×</button>
            </header>
            <form novalidate class="form form-grid" @submit.prevent="submitNew(addService)">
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
              <UiButton type="button" variant="ghost" :disabled="busy" @click="newModal = null">
                Cancelar
              </UiButton>
            </div>
            </form>
          </div>
        </div>

        <div v-if="editService" class="modal" @click.self="editService = null">
          <div class="modal__box">
            <header class="modal__head">
              <h3>Editar servicio</h3>
              <p class="modal__sub">{{ editService.code }} · {{ editService.serviceType }}</p>
              <button type="button" class="modal__x" @click="editService = null">×</button>
            </header>
            <form novalidate class="form form-grid" @submit.prevent="saveService">
              <label class="field" :class="{ 'field--invalid': invalidKeys.includes('service.name') }">
                <span class="field__label">Nombre</span>
                <input v-model="editService.name" class="input" type="text" required />
              </label>
              <label class="field">
                <span class="field__label">Tipo</span>
                <select v-model="editService.serviceType" class="input">
                  <option v-for="t in SERVICE_TYPES" :key="t" :value="t">{{ t }}</option>
                </select>
              </label>
              <label class="field">
                <span class="field__label">Unidad</span>
                <select v-model="editService.billingUnit" class="input">
                  <option v-for="b in BILLING_UNITS" :key="b" :value="b">{{ b }}</option>
                </select>
              </label>
              <label class="field" :class="{ 'field--invalid': invalidKeys.includes('service.price') }">
                <span class="field__label">Precio</span>
                <input v-model.number="editService.price" class="input" type="number" min="0" />
              </label>
              <label class="field">
                <span class="field__label">IVA (0-1)</span>
                <input
                  v-model.number="editService.taxRate"
                  class="input"
                  type="number"
                  min="0"
                  max="1"
                  step="0.01"
                  placeholder="0"
                />
              </label>
              <label class="field field--check">
                <input v-model="editService.isActive" type="checkbox" />
                <span>Activo</span>
              </label>
              <div class="field field--action">
                <UiButton type="submit" variant="primary" icon="save" :loading="busy">
                  Guardar cambios
                </UiButton>
                <UiButton type="button" variant="ghost" :disabled="busy" @click="editService = null">
                  Cancelar
                </UiButton>
              </div>
            </form>
          </div>
        </div>
      </div>
    </template>

    <!-- ------------------------------ Estaciones ---------------------------- -->
    <template v-else-if="tab === 'stations'">
      <div id="panel-stations" class="panels">
        <Card
          :level="2"
          flush
          icon="warehouse"
          title="Horarios de recepción"
          :hint="`${filteredStations.length} de ${stations.length} · fuera de la ventana la estación solo entrega.`"
        >
          <template #actions>
            <input
              v-model="stationQuery"
              class="input input--search"
              type="search"
              placeholder="Buscar estación…"
              aria-label="Buscar estaciones"
            />
            <UiButton size="sm" variant="primary" icon="plus" :disabled="busy" @click="newModal = 'station'">
              Nueva estación
            </UiButton>
          </template>
          <div v-if="stations.length > 0" class="table-wrap table-inset">
            <table class="stations-table">
              <thead>
                <tr>
                  <th>Estación</th>
                  <th>Sede</th>
                  <th>Sector</th>
                  <th>Latitud</th>
                  <th>Longitud</th>
                  <th>Radio (m)</th>
                  <th>Desde</th>
                  <th>Hasta</th>
                  <th>Activo</th>
                  <th>Ahora</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                <tr v-if="filteredStations.length === 0">
                  <td colspan="11" class="empty-row">Sin estaciones que coincidan con la búsqueda.</td>
                </tr>
                <tr v-for="p in filteredStations" :key="p.id">
                  <td>
                    <span class="cell-strong">{{ p.name }}</span>
                    <span class="cell-sub mono">{{ p.code }} · {{ p.type ?? 'SIN TIPO' }}</span>
                  </td>
                  <td>{{ branchName(p.branchId) }}</td>
                  <td>{{ sectorName(p.branchId, p.defaultSectorId) }}</td>
                  <td class="mono">{{ coord(p.latitude) ?? '—' }}</td>
                  <td class="mono">{{ coord(p.longitude) ?? '—' }}</td>
                  <td class="num mono">{{ p.radiusM }} m</td>
                  <td class="mono">{{ p.receiveStart }}</td>
                  <td class="mono">{{ p.receiveEnd }}</td>
                  <td>{{ p.isActive ? 'Activo' : 'Inactivo' }}</td>
                  <td>
                    <span class="pill" :class="p.acceptsIntake ? 'pill--on' : 'pill--off'">
                      <Icon v-if="p.acceptsIntake" name="circle-check" :size="12" />
                      <Icon v-else name="circle-x" :size="12" />
                      {{ p.acceptsIntake ? 'Recibiendo' : 'Cerrado' }}
                    </span>
                  </td>
                  <td class="act">
                    <UiButton
                      size="xs"
                      icon="pin"
                      :loading="locating === `station-${p.id}`"
                      @click="captureLocation(p, `station-${p.id}`)"
                    >
                      Ubicar
                    </UiButton>
                    <UiButton
                      size="xs"
                      variant="outline"
                      icon="settings"
                      :disabled="busy"
                      :aria-label="`Editar la estación ${p.name}`"
                      @click="openStation(p)"
                    >
                      Editar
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
              <button class="jump" type="button" @click="newModal = 'station'">
                <Icon name="plus" :size="14" />
                Crear la primera
              </button>
            </EmptyState>
          </div>
        </Card>

        <div v-if="newModal === 'station'" class="modal" @click.self="newModal = null">
          <div class="modal__box">
            <header class="modal__head">
              <h3>Nueva estación</h3>
              <p class="modal__sub">Punto de recepción con su sede, sector y horario.</p>
              <button type="button" class="modal__x" @click="newModal = null">×</button>
            </header>
            <form novalidate class="form form-grid" @submit.prevent="submitNew(addStation)">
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
            <label class="field" :class="{ 'field--invalid': invalidKeys.includes('radius') }">
              <span class="field__label">Radio de la geocerca (m)</span>
              <input
                v-model.number="stationForm.radiusM"
                class="input"
                type="number"
                min="20"
                max="5000"
              />
            </label>
            <div class="field field--coords">
              <span class="field__label">Ubicación (geocerca)</span>
              <div class="coords">
                <input
                  v-model.number="stationForm.latitude"
                  class="input"
                  type="number"
                  step="0.000001"
                  placeholder="Latitud"
                />
                <input
                  v-model.number="stationForm.longitude"
                  class="input"
                  type="number"
                  step="0.000001"
                  placeholder="Longitud"
                />
                <UiButton
                  type="button"
                  size="xs"
                  icon="pin"
                  :loading="locating === 'station-new'"
                  @click="captureLocation(stationForm, 'station-new')"
                >
                  Ubicar
                </UiButton>
              </div>
            </div>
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
              <UiButton type="button" variant="ghost" :disabled="busy" @click="newModal = null">
                Cancelar
              </UiButton>
            </div>
            </form>
          </div>
        </div>

        <div v-if="editStation" class="modal" @click.self="editStation = null">
          <div class="modal__box">
            <header class="modal__head">
              <h3>Editar estación</h3>
              <p class="modal__sub">{{ editStation.code }} · {{ branchName(editStation.branchId) }}</p>
              <button type="button" class="modal__x" @click="editStation = null">×</button>
            </header>
            <form novalidate class="form form-grid" @submit.prevent="saveStation">
              <label class="field">
                <span class="field__label">Nombre</span>
                <input v-model="editStation.name" class="input" type="text" required />
              </label>
              <label class="field">
                <span class="field__label">Sede</span>
                <select
                  v-model="editStation.branchId"
                  class="input"
                  required
                  @change="editStation && (editStation.defaultSectorId = null)"
                >
                  <option v-for="b in branches" :key="b.id" :value="b.id">{{ b.name }}</option>
                </select>
              </label>
              <label class="field">
                <span class="field__label">Tipo</span>
                <select v-model="editStation.type" class="input" required>
                  <option v-for="t in STATION_TYPES" :key="t.value" :value="t.value">
                    {{ t.label }}
                  </option>
                </select>
              </label>
              <label class="field">
                <span class="field__label">Sector por defecto</span>
                <select v-model="editStation.defaultSectorId" class="input">
                  <option :value="null">Sin sector</option>
                  <option v-for="sec in sectorsOf(editStation.branchId)" :key="sec.id" :value="sec.id">
                    {{ sec.name }}
                  </option>
                </select>
              </label>
              <label class="field" :class="{ 'field--invalid': invalidKeys.includes('station.radius') }">
                <span class="field__label">Radio de la geocerca (m)</span>
                <input
                  v-model.number="editStation.radiusM"
                  class="input"
                  type="number"
                  min="20"
                  max="5000"
                />
              </label>
              <div class="field field--coords">
                <span class="field__label">Ubicación (geocerca)</span>
                <div class="coords">
                  <input
                    v-model.number="editStation.latitude"
                    class="input"
                    type="number"
                    step="0.000001"
                    placeholder="Latitud"
                  />
                  <input
                    v-model.number="editStation.longitude"
                    class="input"
                    type="number"
                    step="0.000001"
                    placeholder="Longitud"
                  />
                  <UiButton
                    type="button"
                    size="xs"
                    icon="pin"
                    :loading="locating === `station-${editStation.id}`"
                    @click="captureLocation(editStation, `station-${editStation.id}`)"
                  >
                    Ubicar
                  </UiButton>
                </div>
              </div>
              <label class="field">
                <span class="field__label">Desde</span>
                <input v-model="editStation.receiveStart" class="input" type="time" />
              </label>
              <label class="field" :class="{ 'field--invalid': invalidKeys.includes('station.receiveEnd') }">
                <span class="field__label">Hasta</span>
                <input v-model="editStation.receiveEnd" class="input" type="time" />
              </label>
              <label class="field field--check">
                <input v-model="editStation.isActive" type="checkbox" />
                <span>Activo</span>
              </label>
              <div class="field field--action">
                <UiButton type="submit" variant="primary" icon="save" :loading="busy">
                  Guardar cambios
                </UiButton>
                <UiButton type="button" variant="ghost" :disabled="busy" @click="editStation = null">
                  Cancelar
                </UiButton>
              </div>
            </form>
          </div>
        </div>
      </div>
    </template>

    <!-- ----------------------------- Parqueaderos --------------------------- -->
    <template v-else-if="tab === 'parking'">
      <div id="panel-parking" class="panels">
        <Card
          :level="2"
          flush
          icon="parking"
          title="Parqueaderos"
          :hint="`${filteredLots.length} de ${lots.length} · cada parqueadero tiene una geocerca para el seguimiento GPS.`"
        >
          <template #actions>
            <input
              v-model="lotQuery"
              class="input input--search"
              type="search"
              placeholder="Buscar parqueadero…"
              aria-label="Buscar parqueaderos"
            />
            <UiButton size="sm" variant="primary" icon="plus" :disabled="busy" @click="newModal = 'parking'">
              Nuevo parqueadero
            </UiButton>
          </template>
          <div v-if="lots.length > 0" class="table-wrap table-inset">
            <table class="stations-table">
              <thead>
                <tr>
                  <th>Parqueadero</th>
                  <th>Sede</th>
                  <th>Dirección</th>
                  <th>Latitud</th>
                  <th>Longitud</th>
                  <th>Radio (m)</th>
                  <th>Activo</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                <tr v-if="filteredLots.length === 0">
                  <td colspan="8" class="empty-row">Sin parqueaderos que coincidan con la búsqueda.</td>
                </tr>
                <tr v-for="l in filteredLots" :key="l.id">
                  <td>
                    <span class="cell-strong">{{ l.name }}</span>
                    <span class="cell-sub mono">{{ l.code }}</span>
                  </td>
                  <td>{{ branchName(l.branchId) }}</td>
                  <td>{{ l.address || '—' }}</td>
                  <td class="mono">{{ coord(l.latitude) ?? '—' }}</td>
                  <td class="mono">{{ coord(l.longitude) ?? '—' }}</td>
                  <td class="num mono">{{ l.radiusM }} m</td>
                  <td>{{ l.isActive ? 'Activo' : 'Inactivo' }}</td>
                  <td class="act">
                    <UiButton
                      size="xs"
                      icon="pin"
                      :loading="locating === `lot-${l.id}`"
                      @click="captureLocation(l, `lot-${l.id}`)"
                    >
                      Ubicar
                    </UiButton>
                    <UiButton
                      size="xs"
                      variant="outline"
                      icon="settings"
                      :disabled="busy"
                      :aria-label="`Editar el parqueadero ${l.name}`"
                      @click="openLot(l)"
                    >
                      Editar
                    </UiButton>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <EmptyState
            v-else-if="lotBusy"
            compact
            icon="loader"
            tone="info"
            title="Cargando parqueaderos."
          />

          <div v-else class="empty-pad">
            <EmptyState
              icon="parking"
              tone="warn"
              title="Sin parqueaderos."
              hint="Crea un parqueadero con su ubicación para activar el seguimiento."
            >
              <button class="jump" type="button" @click="newModal = 'parking'">
                <Icon name="plus" :size="14" />
                Crear el primero
              </button>
            </EmptyState>
          </div>
        </Card>

        <div v-if="newModal === 'parking'" class="modal" @click.self="newModal = null">
          <div class="modal__box">
            <header class="modal__head">
              <h3>Nuevo parqueadero</h3>
              <p class="modal__sub">Ubicación y radio de la geocerca para el seguimiento GPS.</p>
              <button type="button" class="modal__x" @click="newModal = null">×</button>
            </header>
            <form novalidate class="form form-grid" @submit.prevent="submitNew(addLot)">
            <label class="field" :class="{ 'field--invalid': invalidKeys.includes('lotCode') }">
              <span class="field__label">Código</span>
              <input v-model="lotForm.code" class="input" type="text" required />
            </label>
            <label class="field" :class="{ 'field--invalid': invalidKeys.includes('lotName') }">
              <span class="field__label">Nombre</span>
              <input v-model="lotForm.name" class="input" type="text" required />
            </label>
            <label class="field" :class="{ 'field--invalid': invalidKeys.includes('lotBranch') }">
              <span class="field__label">Sede</span>
              <select v-model="lotForm.branchId" class="input" required>
                <option value="" disabled>Seleccione...</option>
                <option v-for="b in branches" :key="b.id" :value="b.id">{{ b.name }}</option>
              </select>
            </label>
            <label class="field">
              <span class="field__label">Dirección</span>
              <input v-model="lotForm.address" class="input" type="text" />
            </label>
            <label class="field" :class="{ 'field--invalid': invalidKeys.includes('lotRadius') }">
              <span class="field__label">Radio de la geocerca (m)</span>
              <input v-model.number="lotForm.radiusM" class="input" type="number" min="20" max="5000" />
            </label>
            <div class="field field--coords">
              <span class="field__label">Ubicación (geocerca)</span>
              <div class="coords">
                <input
                  v-model.number="lotForm.latitude"
                  class="input"
                  type="number"
                  step="0.000001"
                  placeholder="Latitud"
                />
                <input
                  v-model.number="lotForm.longitude"
                  class="input"
                  type="number"
                  step="0.000001"
                  placeholder="Longitud"
                />
                <UiButton
                  size="sm"
                  icon="pin"
                  :loading="locating === 'new-lot'"
                  @click="captureLocation(lotForm, 'new-lot')"
                >
                  Usar mi ubicación
                </UiButton>
              </div>
            </div>
            <div class="field field--action">
              <UiButton type="submit" variant="primary" icon="plus" :loading="busy">
                Crear parqueadero
              </UiButton>
              <UiButton type="button" variant="ghost" :disabled="busy" @click="newModal = null">
                Cancelar
              </UiButton>
            </div>
            </form>
          </div>
        </div>

        <div v-if="editLot" class="modal" @click.self="editLot = null">
          <div class="modal__box">
            <header class="modal__head">
              <h3>Editar parqueadero</h3>
              <p class="modal__sub">{{ editLot.code }} · {{ branchName(editLot.branchId) }}</p>
              <button type="button" class="modal__x" @click="editLot = null">×</button>
            </header>
            <form novalidate class="form form-grid" @submit.prevent="saveLot">
              <label class="field" :class="{ 'field--invalid': invalidKeys.includes('lot.name') }">
                <span class="field__label">Nombre</span>
                <input v-model="editLot.name" class="input" type="text" required />
              </label>
              <label class="field">
                <span class="field__label">Dirección</span>
                <input v-model="editLot.address" class="input" type="text" />
              </label>
              <label class="field" :class="{ 'field--invalid': invalidKeys.includes('lot.radius') }">
                <span class="field__label">Radio de la geocerca (m)</span>
                <input v-model.number="editLot.radiusM" class="input" type="number" min="20" max="5000" />
              </label>
              <div class="field field--coords">
                <span class="field__label">Ubicación (geocerca)</span>
                <div class="coords">
                  <input
                    v-model.number="editLot.latitude"
                    class="input"
                    type="number"
                    step="0.000001"
                    placeholder="Latitud"
                  />
                  <input
                    v-model.number="editLot.longitude"
                    class="input"
                    type="number"
                    step="0.000001"
                    placeholder="Longitud"
                  />
                  <UiButton
                    type="button"
                    size="xs"
                    icon="pin"
                    :loading="locating === `lot-${editLot.id}`"
                    @click="captureLocation(editLot, `lot-${editLot.id}`)"
                  >
                    Ubicar
                  </UiButton>
                </div>
              </div>
              <label class="field field--check">
                <input v-model="editLot.isActive" type="checkbox" />
                <span>Activo</span>
              </label>
              <div class="field field--action">
                <UiButton type="submit" variant="primary" icon="save" :loading="busy">
                  Guardar cambios
                </UiButton>
                <UiButton type="button" variant="ghost" :disabled="busy" @click="editLot = null">
                  Cancelar
                </UiButton>
                <UiButton
                  type="button"
                  variant="danger"
                  icon="trash"
                  :disabled="busy"
                  @click="removeLot(editLot!)"
                >
                  Eliminar
                </UiButton>
              </div>
            </form>
          </div>
        </div>

        <Card
          :level="2"
          flush
          icon="warehouse"
          title="Sectores y su parqueadero"
          hint="Asigna cada sector a un parqueadero para agrupar sus espacios."
        >
          <div v-if="sectors.length > 0" class="table-wrap table-inset">
            <table class="stations-table">
              <thead>
                <tr>
                  <th>Sector</th>
                  <th>Sede</th>
                  <th>Parqueadero</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="s in sectors" :key="s.id">
                  <td>
                    <span class="cell-strong">{{ s.name }}</span>
                    <span class="cell-sub mono">{{ s.code }}</span>
                  </td>
                  <td>{{ branchName(s.branchId) }}</td>
                  <td>
                    <select
                      class="input"
                      :value="s.parkingLotId ?? ''"
                      :aria-label="`Parqueadero de ${s.name}`"
                      @change="onSectorLot(s, $event)"
                    >
                      <option value="">Sin parqueadero</option>
                      <option v-for="l in s.branchId ? lotsOf(s.branchId) : []" :key="l.id" :value="l.id">
                        {{ l.name }}
                      </option>
                    </select>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <EmptyState
            v-else
            compact
            icon="loader"
            tone="info"
            title="Cargando sectores."
          />
        </Card>
      </div>
    </template>

    <!-- -------------------------------- Turnos ------------------------------ -->
    <template v-else-if="tab === 'shifts'">
      <div id="panel-shifts" class="panels">
        <Card
          :level="2"
          flush
          icon="clock"
          title="Turnos operativos"
          :hint="`${filteredShifts.length} de ${shifts.length} · fuera de turno, quien cierre la operación atiende los retiros pendientes.`"
        >
          <template #actions>
            <input
              v-model="shiftQuery"
              class="input input--search"
              type="search"
              placeholder="Buscar turno…"
              aria-label="Buscar turnos"
            />
          </template>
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
                <tr v-if="filteredShifts.length === 0">
                  <td colspan="6" class="empty-row">Sin turnos que coincidan con la búsqueda.</td>
                </tr>
                <tr v-for="s in filteredShifts" :key="s.id">
                  <td class="mono">{{ s.code }}</td>
                  <td><span class="cell-strong">{{ s.name }}</span></td>
                  <td class="mono">{{ s.startTime }}</td>
                  <td class="mono">{{ s.endTime }}</td>
                  <td>{{ s.isActive ? 'Activo' : 'Inactivo' }}</td>
                  <td class="act">
                    <UiButton
                      size="xs"
                      variant="outline"
                      icon="settings"
                      :disabled="busy"
                      :aria-label="`Editar el turno ${s.code}`"
                      @click="openShift(s)"
                    >
                      Editar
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

        <Card
          :level="2"
          flush
          icon="banknote"
          title="Cierres de caja"
          hint="Al terminar cada turno se cierra la caja y los vehículos sin entregar pasan al personal del turno entrante."
        >
          <div v-if="closures.length > 0" class="table-wrap table-inset">
            <table class="shifts-table">
              <thead>
                <tr>
                  <th>Turno</th>
                  <th>Día</th>
                  <th>Cierre</th>
                  <th>Cobrado</th>
                  <th>Pendientes</th>
                  <th>Reasignados</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="c in closures" :key="c.id">
                  <td><span class="cell-strong">{{ closureShiftName(c.shiftId) }}</span></td>
                  <td class="mono">{{ closureDate(c.entryDate) }}</td>
                  <td class="mono">{{ closureAt(c.closedAt) }}</td>
                  <td class="mono">{{ money(c.collected) }}</td>
                  <td class="mono">{{ c.pending }}</td>
                  <td class="mono">{{ c.reassigned }}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <EmptyState
            v-else-if="closuresBusy"
            compact
            icon="loader"
            tone="info"
            title="Cargando cierres de caja."
          />

          <EmptyState
            v-else
            compact
            icon="banknote"
            tone="neutral"
            title="Aún no hay cierres de caja."
            hint="Se registran automáticamente al terminar cada turno."
          />
        </Card>

        <div v-if="editShift" class="modal" @click.self="editShift = null">
          <div class="modal__box">
            <header class="modal__head">
              <h3>Editar turno</h3>
              <p class="modal__sub">{{ editShift.code }}</p>
              <button type="button" class="modal__x" @click="editShift = null">×</button>
            </header>
            <form novalidate class="form form-grid" @submit.prevent="saveShift">
              <label class="field" :class="{ 'field--invalid': invalidKeys.includes('shift.name') }">
                <span class="field__label">Nombre</span>
                <input v-model="editShift.name" class="input" type="text" required />
              </label>
              <label class="field" :class="{ 'field--invalid': invalidKeys.includes('shift.startTime') }">
                <span class="field__label">Desde</span>
                <input v-model="editShift.startTime" class="input" type="time" required />
              </label>
              <label class="field" :class="{ 'field--invalid': invalidKeys.includes('shift.endTime') }">
                <span class="field__label">Hasta</span>
                <input v-model="editShift.endTime" class="input" type="time" required />
              </label>
              <label class="field field--check">
                <input v-model="editShift.isActive" type="checkbox" />
                <span>Activo</span>
              </label>
              <div class="field field--action">
                <UiButton type="submit" variant="primary" icon="save" :loading="busy">
                  Guardar cambios
                </UiButton>
                <UiButton type="button" variant="ghost" :disabled="busy" @click="editShift = null">
                  Cancelar
                </UiButton>
              </div>
            </form>
          </div>
        </div>
      </div>
    </template>

    <!-- --------------------------------- Sedes ------------------------------ -->
    <template v-else-if="tab === 'sedes'">
      <div id="panel-sedes" class="panels">
        <Card
          :level="2"
          flush
          icon="building"
          title="Sedes"
          :hint="`${filteredSedes.length} de ${sedes.length} · cada sede agrupa sus parqueaderos, estaciones y cuentas.`"
        >
          <template #actions>
            <input
              v-model="sedeQuery"
              class="input input--search"
              type="search"
              placeholder="Buscar sede…"
              aria-label="Buscar sedes"
            />
            <UiButton size="sm" variant="primary" icon="plus" :disabled="busy" @click="newModal = 'branch'">
              Nueva sede
            </UiButton>
          </template>
          <div v-if="sedes.length > 0" class="table-wrap table-inset">
            <table class="stations-table">
              <thead>
                <tr>
                  <th>Sede</th>
                  <th>Ciudad</th>
                  <th>Dirección</th>
                  <th>Capacidad</th>
                  <th>Zona horaria</th>
                  <th>Activa</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                <tr v-if="filteredSedes.length === 0">
                  <td colspan="7" class="empty-row">Sin sedes que coincidan con la búsqueda.</td>
                </tr>
                <tr v-for="b in filteredSedes" :key="b.id">
                  <td>
                    <span class="cell-strong">{{ b.name }}</span>
                    <span class="cell-sub mono">{{ b.code }}</span>
                  </td>
                  <td>{{ b.city || '—' }}</td>
                  <td>{{ b.address || '—' }}</td>
                  <td class="num mono">{{ b.totalCapacity }}</td>
                  <td class="mono">{{ b.timezone }}</td>
                  <td>{{ b.isActive ? 'Activa' : 'Inactiva' }}</td>
                  <td class="act">
                    <UiButton
                      size="xs"
                      variant="outline"
                      icon="settings"
                      :disabled="busy"
                      :aria-label="`Editar la sede ${b.name}`"
                      @click="openBranch(b)"
                    >
                      Editar
                    </UiButton>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <EmptyState
            v-else-if="sedesBusy"
            compact
            icon="loader"
            tone="info"
            title="Cargando sedes."
          />

          <div v-else class="empty-pad">
            <EmptyState
              icon="building"
              tone="warn"
              title="Sin sedes."
              hint="Crea la primera sede para empezar a organizar tus lugares."
            >
              <button class="jump" type="button" @click="newModal = 'branch'">
                <Icon name="plus" :size="14" />
                Crear la primera
              </button>
            </EmptyState>
          </div>
        </Card>

        <div v-if="newModal === 'branch'" class="modal" @click.self="newModal = null">
          <div class="modal__box">
            <header class="modal__head">
              <h3>Nueva sede</h3>
              <p class="modal__sub">Agrupa sus parqueaderos, estaciones y cuentas.</p>
              <button type="button" class="modal__x" @click="newModal = null">×</button>
            </header>
            <form novalidate class="form form-grid" @submit.prevent="submitNew(addBranch)">
            <label class="field" :class="{ 'field--invalid': invalidKeys.includes('branchCode') }">
              <span class="field__label">Código</span>
              <input v-model="sedesForm.code" class="input" type="text" placeholder="33" required />
            </label>
            <label class="field" :class="{ 'field--invalid': invalidKeys.includes('branchName') }">
              <span class="field__label">Nombre</span>
              <input
                v-model="sedesForm.name"
                class="input"
                type="text"
                placeholder="Sede 33"
                required
              />
            </label>
            <label class="field">
              <span class="field__label">Ciudad</span>
              <input v-model="sedesForm.city" class="input" type="text" placeholder="Medellín" />
            </label>
            <label class="field">
              <span class="field__label">Dirección</span>
              <input v-model="sedesForm.address" class="input" type="text" />
            </label>
            <label
              class="field"
              :class="{ 'field--invalid': invalidKeys.includes('branchCapacity') }"
            >
              <span class="field__label">Capacidad (vehículos)</span>
              <input v-model.number="sedesForm.totalCapacity" class="input" type="number" min="0" />
            </label>
            <label class="field">
              <span class="field__label">Zona horaria</span>
              <input v-model="sedesForm.timezone" class="input" type="text" />
            </label>
            <div class="field field--action">
              <UiButton type="submit" variant="primary" icon="plus" :loading="busy">
                Crear sede
              </UiButton>
              <UiButton type="button" variant="ghost" :disabled="busy" @click="newModal = null">
                Cancelar
              </UiButton>
            </div>
            </form>
          </div>
        </div>

        <div v-if="editBranch" class="modal" @click.self="editBranch = null">
          <div class="modal__box">
            <header class="modal__head">
              <h3>Editar sede</h3>
              <p class="modal__sub">{{ editBranch.code }}</p>
              <button type="button" class="modal__x" @click="editBranch = null">×</button>
            </header>
            <form novalidate class="form form-grid" @submit.prevent="saveBranch">
              <label class="field" :class="{ 'field--invalid': invalidKeys.includes('branch.name') }">
                <span class="field__label">Nombre</span>
                <input v-model="editBranch.name" class="input" type="text" required />
              </label>
              <label class="field">
                <span class="field__label">Ciudad</span>
                <input v-model="editBranch.city" class="input" type="text" />
              </label>
              <label class="field">
                <span class="field__label">Dirección</span>
                <input v-model="editBranch.address" class="input" type="text" />
              </label>
              <label class="field" :class="{ 'field--invalid': invalidKeys.includes('branch.capacity') }">
                <span class="field__label">Capacidad (vehículos)</span>
                <input v-model.number="editBranch.totalCapacity" class="input" type="number" min="0" />
              </label>
              <label class="field">
                <span class="field__label">Zona horaria</span>
                <input v-model="editBranch.timezone" class="input" type="text" />
              </label>
              <label class="field field--check">
                <input v-model="editBranch.isActive" type="checkbox" />
                <span>Activa</span>
              </label>
              <div class="field field--action">
                <UiButton type="submit" variant="primary" icon="save" :loading="busy">
                  Guardar cambios
                </UiButton>
                <UiButton type="button" variant="ghost" :disabled="busy" @click="editBranch = null">
                  Cancelar
                </UiButton>
                <UiButton
                  type="button"
                  variant="danger"
                  icon="trash"
                  :disabled="busy"
                  @click="removeBranch(editBranch!)"
                >
                  Eliminar
                </UiButton>
              </div>
            </form>
          </div>
        </div>
      </div>
    </template>

    <!-- ------------------------------ Novedades ----------------------------- -->
    <template v-else-if="tab === 'novedades'">
      <div id="panel-novedades" class="panels">
        <Card
          :level="2"
          icon="warning"
          title="Novedades"
          :hint="`${damageClaims.length} daño(s) reportado(s) en las entregas.`"
        >
          <ul v-if="damageClaims.length" class="claim-list">
            <li v-for="claim in damageClaims" :key="claim.id" class="claim">
              <div class="claim__top">
                <span class="claim__plate">{{ claimPlate(claim.orderId) }}</span>
                <StatusBadge
                  :status="claim.status"
                  :label="CLAIM_STATUS_LABELS[claim.status] ?? claim.status"
                />
              </div>
              <p class="claim__note">{{ claim.description }}</p>
              <dl class="claim__facts">
                <div>
                  <dt>Orden</dt>
                  <dd>{{ orderById(claim.orderId)?.orderNumber ?? '—' }}</dd>
                </div>
                <div>
                  <dt>Cliente</dt>
                  <dd>{{ claimClient(claim.orderId) }}</dd>
                </div>
                <div>
                  <dt>Reportada</dt>
                  <dd>{{ dateTime(claim.openedAt) }}</dd>
                </div>
              </dl>
            </li>
          </ul>
          <EmptyState
            v-else
            compact
            icon="circle-check"
            tone="neutral"
            title="Sin novedades registradas."
            hint="Cuando el equipo reporte un daño en una entrega aparecerá aquí."
          />
        </Card>
      </div>
    </template>
      </div>
    </div>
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

/* ------------------------ Navegacion vertical del admin -------------------- */

.admin {
  display: grid;
  grid-template-columns: 15.5rem minmax(0, 1fr);
  gap: 1rem;
  align-items: start;
  min-width: 0;
}

.admin__rail {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  padding: 0.5rem;
  background: var(--surface-2);
  border: 1px solid transparent;
  border-radius: var(--radius-lg);
}

:root[data-theme='dark'] .admin__rail {
  border-color: var(--border);
}

.admin__section {
  margin: 0.75rem 0 0.2rem;
  padding-left: 0.7rem;
  font-size: 0.64rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--muted);
}

.admin__section:first-child {
  margin-top: 0.15rem;
}

.admin__link {
  display: flex;
  align-items: center;
  gap: 0.65rem;
  min-height: var(--tap);
  padding: 0.5rem 0.8rem;
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--radius-pill);
  color: var(--text-2);
  font-family: inherit;
  font-size: 0.88rem;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
  transition:
    background-color 0.15s ease,
    color 0.15s ease;
}

.admin__link:hover {
  background: var(--surface-3);
  color: var(--text);
}

.admin__link:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.admin__link--on,
.admin__link--on:hover {
  background: var(--ink);
  color: var(--on-ink);
  font-weight: 700;
}

.admin__label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.admin__panel {
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
  min-width: 0;
}

.admin__head {
  min-width: 0;
}

.admin__title {
  margin: 0;
  font-size: 1.05rem;
  font-weight: 700;
  color: var(--text);
}

.admin__hint {
  margin: 0.15rem 0 0;
  font-size: 0.82rem;
  color: var(--muted);
}

/*
 * En pantallas angostas el rail pasa a una fila con scroll horizontal: misma
 * navegacion, sin ocupar media pantalla. Los titulos de grupo se ocultan para
 * no romper el flujo de chips.
 */
@media (max-width: 900px) {
  .admin {
    grid-template-columns: minmax(0, 1fr);
  }

  .admin__rail {
    flex-direction: row;
    flex-wrap: nowrap;
    align-items: center;
    overflow-x: auto;
    scrollbar-width: none;
    -webkit-overflow-scrolling: touch;
  }

  .admin__rail::-webkit-scrollbar {
    display: none;
  }

  .admin__section {
    display: none;
  }

  .admin__link {
    flex: none;
    border-radius: var(--radius-pill);
  }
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
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 0.5rem;
}

.input--time {
  width: 6.5rem;
}

.input--num {
  width: 7rem;
}

/* Buscador de la cabecera de cada lista: compacto, pero con un minimo util. */
.input--search {
  width: 12rem;
  max-width: 100%;
  min-height: var(--tap);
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

/* Boton de receso al alta asociada, desde el estado vacio. */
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
  font-family: inherit;
  font-size: 0.78rem;
  font-weight: 600;
  cursor: pointer;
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

/* Fila unica de "sin resultados" cuando un filtro deja la tabla vacia. */
.empty-row {
  padding: 1.1rem 1.05rem !important;
  color: var(--muted);
  font-size: 0.85rem;
  text-align: center;
  background: transparent !important;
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

.rolechips {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 0.25rem;
}

.field--roles {
  grid-column: 1 / -1;
}

.rolechecks {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}

/* Casilla simple dentro de un formulario de modal (p. ej. "Activo"). */
.field--check {
  flex-direction: row;
  align-items: center;
  gap: 0.5rem;
  min-height: var(--tap);
  cursor: pointer;
}

.field--check input {
  accent-color: var(--accent);
  width: 1.15rem;
  height: 1.15rem;
  cursor: pointer;
}

.rolecheck {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  padding: 0.3rem 0.65rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-pill);
  background: var(--surface-2);
  font-size: 0.72rem;
  font-weight: 600;
  color: var(--text-2);
  cursor: pointer;
}

.rolecheck input {
  accent-color: var(--ink);
  cursor: pointer;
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

/* Geocerca: latitud/longitud + boton "usar mi ubicacion" en una fila. */
.field--coords {
  grid-column: 1 / -1;
}

.coords {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  align-items: center;
}

.coords .input {
  flex: 1 1 8rem;
}

/* ------------------------------- Novedades --------------------------------- */

.claim-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.claim {
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
  padding: 0.9rem 1rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--surface-2);
}

.claim__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}

.claim__plate {
  font-family: var(--mono);
  font-size: 0.9rem;
  font-weight: 600;
  letter-spacing: 0.06em;
  color: var(--text);
}

.claim__note {
  font-size: 0.9rem;
  color: var(--text);
}

.claim__facts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
  gap: 0.5rem 0.9rem;
  margin: 0;
}

.claim__facts div {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
  min-width: 0;
}

.claim__facts dt {
  font-size: 0.68rem;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--muted);
}

.claim__facts dd {
  margin: 0;
  font-size: 0.82rem;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>




