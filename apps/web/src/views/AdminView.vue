<script setup lang="ts">
/**
 * Consola de administracion (solo ADMIN): cuentas de acceso y estaciones de
 * trabajo con su horario de recepcion.
 *
 * La creacion/reseteo de contrasenas pasa por la Edge Function `admin-users`
 * (service_role); el horario es un update normal de `stations` protegido por
 * RLS (`stations.manage` + scope global).
 */

import { computed, onMounted, reactive, ref } from 'vue';
import { storeToRefs } from 'pinia';
import { BILLING_UNITS, SERVICE_TYPES } from '@valetparking/shared';
import { useDataStore } from '@/stores/data';
import { useOpsAction } from '@/composables/useOpsAction';
import {
  adminUsers,
  createService,
  createStation,
  listServices,
  listUserStations,
  listStations,
  listShifts,
  setUserStations,
  updateService,
  updateShift,
  updateStation,
  type ServiceRecord,
  type ShiftRecord,
  type StationOption,
} from '@/core/operations';
import { activeShift } from '@/lib/shifts';

const store = useDataStore();
const { dataset } = storeToRefs(store);
const { busy, error, notice, run } = useOpsAction();

type Tab = 'users' | 'services' | 'stations' | 'shifts';
const tab = ref<Tab>('users');

const ROLES = ['ADMIN', 'VALET', 'BANCO', 'KEY', 'CUSTOMER'] as const;

const users = computed(() => dataset.value.users);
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
  userForm.branchId = '';
}

const DOC_TYPES = ['CC', 'CE', 'NIT', 'PP', 'TI'] as const;

async function createAccount(): Promise<void> {
  const document = userForm.document.trim();
  if (!document || userForm.password.length < 6) {
    return;
  }
  const email = document.includes('@') ? document : `${document}@valetparking.local`;
  const ok = await run(
    () =>
      adminUsers('create', {
        email,
        password: userForm.password,
        role_code: userForm.roleCode,
        name: userForm.name.trim() || undefined,
        last_name: userForm.lastName.trim() || undefined,
        phone: userForm.phone.trim() || null,
        branch_id: userForm.branchId || null,
        document_type: document.includes('@') ? null : userForm.documentType,
        document_number: document.includes('@') ? null : document,
      }),
    'Cuenta creada',
  );
  if (ok !== undefined) resetUserForm();
}

const pwdForm = reactive({ userId: '', password: '' });

async function changePassword(): Promise<void> {
  if (!pwdForm.userId || pwdForm.password.length < 6) return;
  const ok = await run(
    () => adminUsers('update_auth', { user_id: pwdForm.userId, password: pwdForm.password }),
    'Contrasena actualizada',
  );
  if (ok !== undefined) pwdForm.password = '';
}

async function removeAccount(id: string, email: string): Promise<void> {
  if (!window.confirm(`Eliminar la cuenta ${email}?`)) return;
  await run(() => adminUsers('delete', { user_id: id }), 'Cuenta eliminada');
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
const stationBusy = ref(false);
const stationForm = reactive({
  code: '',
  name: '',
  branchId: '',
  receiveStart: '06:00',
  receiveEnd: '22:00',
});

async function loadStations(): Promise<void> {
  stationBusy.value = true;
  try {
    stations.value = await listStations();
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    stationBusy.value = false;
  }
}

async function saveStation(p: StationOption): Promise<void> {
  await run(
    () =>
      updateStation(p.id, {
        receiveStart: p.receiveStart,
        receiveEnd: p.receiveEnd,
        isActive: p.isActive,
      }),
    'Horario guardado',
  );
  await loadStations();
}

async function addStation(): Promise<void> {
  if (!stationForm.code.trim() || !stationForm.name.trim() || !stationForm.branchId) return;
  const ok = await run(
    () =>
      createStation({
        code: stationForm.code.trim(),
        name: stationForm.name.trim(),
        branchId: stationForm.branchId,
        receiveStart: stationForm.receiveStart,
        receiveEnd: stationForm.receiveEnd,
      }),
    'Estacion creada',
  );
  if (ok !== undefined) {
    stationForm.code = '';
    stationForm.name = '';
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
  taxRate: 0.19,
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
  if (!serviceForm.code.trim() || !serviceForm.name.trim()) return;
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

async function saveService(s: ServiceRecord): Promise<void> {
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
  <section class="admin">
    <header class="admin__head">
      <h1 class="section-title">Administracion</h1>
      <div class="tabs">
        <button
          type="button"
          class="tabs__btn"
          :class="{ 'tabs__btn--on': tab === 'users' }"
          @click="tab = 'users'"
        >
          Cuentas
        </button>
        <button
          type="button"
          class="tabs__btn"
          :class="{ 'tabs__btn--on': tab === 'services' }"
          @click="tab = 'services'"
        >
          Servicios
        </button>
        <button
          type="button"
          class="tabs__btn"
          :class="{ 'tabs__btn--on': tab === 'stations' }"
          @click="tab = 'stations'"
        >
          Estaciones
        </button>
        <button
          type="button"
          class="tabs__btn"
          :class="{ 'tabs__btn--on': tab === 'shifts' }"
          @click="tab = 'shifts'"
        >
          Turnos
        </button>
      </div>
    </header>

    <p v-if="!store.live" class="banner banner--warn">
      La administracion solo funciona en modo en vivo (Supabase).
    </p>
    <p v-if="error" class="banner banner--error">{{ error }}</p>
    <p v-else-if="notice" class="banner banner--ok">{{ notice }}</p>

    <!-- ------------------------------- Cuentas ------------------------------ -->
    <template v-if="tab === 'users'">
      <div class="card">
        <div class="card__head">
          <h2>Nueva cuenta</h2>
          <p class="card__hint">El documento y la contrasena son las credenciales de acceso.</p>
        </div>
        <form class="form form-grid" @submit.prevent="createAccount">
          <label class="field">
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
          <label class="field">
            <span class="field__label">Contrasena (min. 6)</span>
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
            <span class="field__label">Telefono</span>
            <input v-model="userForm.phone" class="input" type="tel" />
          </label>
          <div class="field field--action">
            <button class="btn btn--primary" type="submit" :disabled="busy">
              {{ busy ? 'Creando...' : 'Crear cuenta' }}
            </button>
          </div>
        </form>
      </div>

      <div class="card">
        <div class="card__head">
          <h2>Restablecer contrasena</h2>
        </div>
        <form class="form form-grid" @submit.prevent="changePassword">
          <label class="field">
            <span class="field__label">Usuario</span>
            <select v-model="pwdForm.userId" class="input" required>
              <option value="" disabled>Seleccione...</option>
              <option v-for="u in users" :key="u.id" :value="u.id">
                {{ u.email }} · {{ u.role }}
              </option>
            </select>
          </label>
          <label class="field">
            <span class="field__label">Nueva contrasena</span>
            <input v-model="pwdForm.password" class="input" type="password" minlength="6" required />
          </label>
          <div class="field field--action">
            <button class="btn" type="submit" :disabled="busy">Actualizar</button>
          </div>
        </form>
      </div>

      <div class="card">
        <div class="card__head">
          <h2>Usuarios</h2>
          <span class="card__hint">{{ users.length }} cuentas</span>
        </div>
        <div class="table-wrap">
          <table>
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
                <td>{{ u.name }} {{ u.lastName }}</td>
                <td class="mono">{{ u.email }}</td>
                <td>{{ u.role }}</td>
                <td>{{ branchName(u.branchId) }}</td>
                <td>{{ u.status }}</td>
                <td>
                  <template v-if="['VALET', 'BANCO', 'KEY', 'ADMIN'].includes(u.role)">
                    <div class="assign">
                      <select v-model="links[u.id]" class="input" multiple size="3">
                        <option v-for="p in stations" :key="p.id" :value="p.id">{{ p.name }}</option>
                      </select>
                      <button
                        class="btn btn--tiny"
                        type="button"
                        :disabled="busy"
                        @click="saveAssignments(u.id)"
                      >
                        Guardar
                      </button>
                    </div>
                  </template>
                </td>
                <td>
                  <button
                    class="btn btn--danger btn--tiny"
                    type="button"
                    :disabled="busy"
                    @click="removeAccount(u.id, u.email)"
                  >
                    Eliminar
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </template>

    <!-- ------------------------------ Servicios ----------------------------- -->
    <template v-else-if="tab === 'services'">
      <div class="card">
        <div class="card__head">
          <h2>Catalogo de servicios</h2>
          <p class="card__hint">Los servicios activos aparecen en el formulario del BANCO.</p>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Codigo</th>
                <th>Nombre</th>
                <th>Tipo</th>
                <th>Unidad</th>
                <th>Precio</th>
                <th>Activo</th>
                <th />
              </tr>
            </thead>
            <tbody>
              <tr v-for="s in services" :key="s.id">
                <td class="mono">{{ s.code }}</td>
                <td><input v-model="s.name" class="input" type="text" /></td>
                <td>
                  <select v-model="s.serviceType" class="input">
                    <option v-for="t in SERVICE_TYPES" :key="t" :value="t">{{ t }}</option>
                  </select>
                </td>
                <td>
                  <select v-model="s.billingUnit" class="input">
                    <option v-for="b in BILLING_UNITS" :key="b" :value="b">{{ b }}</option>
                  </select>
                </td>
                <td><input v-model.number="s.price" class="input input--num" type="number" min="0" /></td>
                <td><input v-model="s.isActive" type="checkbox" /></td>
                <td>
                  <button class="btn btn--tiny" type="button" :disabled="busy" @click="saveService(s)">
                    Guardar
                  </button>
                </td>
              </tr>
              <tr v-if="!serviceBusy && services.length === 0">
                <td colspan="7" class="empty">Sin servicios.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card__head">
          <h2>Nuevo servicio</h2>
        </div>
        <form class="form form-grid" @submit.prevent="addService">
          <label class="field">
            <span class="field__label">Codigo</span>
            <input v-model="serviceForm.code" class="input" type="text" required />
          </label>
          <label class="field">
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
          <label class="field">
            <span class="field__label">Precio</span>
            <input v-model.number="serviceForm.price" class="input" type="number" min="0" />
          </label>
          <label class="field">
            <span class="field__label">IVA (0-1)</span>
            <input v-model.number="serviceForm.taxRate" class="input" type="number" min="0" max="1" step="0.01" />
          </label>
          <div class="field field--action">
            <button class="btn btn--primary" type="submit" :disabled="busy">Crear servicio</button>
          </div>
        </form>
      </div>
    </template>

    <!-- ------------------------------ Estaciones ---------------------------- -->
    <template v-else-if="tab === 'stations'">
      <div class="card">
        <div class="card__head">
          <h2>Horarios de recepcion</h2>
          <p class="card__hint">Fuera de esta ventana la estacion solo entrega vehiculos.</p>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Estacion</th>
                <th>Sede</th>
                <th>Desde</th>
                <th>Hasta</th>
                <th>Activo</th>
                <th>Ahora</th>
                <th />
              </tr>
            </thead>
            <tbody>
              <tr v-for="p in stations" :key="p.id">
                <td>{{ p.name }}<span class="mono"> · {{ p.code }}</span></td>
                <td>{{ branchName(p.branchId) }}</td>
                <td><input v-model="p.receiveStart" class="input input--time" type="time" /></td>
                <td><input v-model="p.receiveEnd" class="input input--time" type="time" /></td>
                <td>
                  <input v-model="p.isActive" type="checkbox" />
                </td>
                <td>
                  <span :class="p.acceptsIntake ? 'pill pill--on' : 'pill'">
                    {{ p.acceptsIntake ? 'Recibiendo' : 'Cerrado' }}
                  </span>
                </td>
                <td>
                  <button class="btn btn--tiny" type="button" :disabled="busy" @click="saveStation(p)">
                    Guardar
                  </button>
                </td>
              </tr>
              <tr v-if="!stationBusy && stations.length === 0">
                <td colspan="7" class="empty">Sin estaciones.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card__head">
          <h2>Nueva estacion</h2>
        </div>
        <form class="form form-grid" @submit.prevent="addStation">
          <label class="field">
            <span class="field__label">Codigo</span>
            <input v-model="stationForm.code" class="input" type="text" required />
          </label>
          <label class="field">
            <span class="field__label">Nombre</span>
            <input v-model="stationForm.name" class="input" type="text" required />
          </label>
          <label class="field">
            <span class="field__label">Sede</span>
            <select v-model="stationForm.branchId" class="input" required>
              <option value="" disabled>Seleccione...</option>
              <option v-for="b in branches" :key="b.id" :value="b.id">{{ b.name }}</option>
            </select>
          </label>
          <label class="field">
            <span class="field__label">Desde</span>
            <input v-model="stationForm.receiveStart" class="input" type="time" />
          </label>
          <label class="field">
            <span class="field__label">Hasta</span>
            <input v-model="stationForm.receiveEnd" class="input" type="time" />
          </label>
          <div class="field field--action">
            <button class="btn btn--primary" type="submit" :disabled="busy">Crear estacion</button>
          </div>
        </form>
      </div>
    </template>

    <!-- -------------------------------- Turnos ------------------------------ -->
    <template v-else-if="tab === 'shifts'">
      <div class="card">
        <div class="card__head">
          <h2>Turnos operativos</h2>
          <p class="card__hint">
            Fuera de turno, quien cierre la operacion se encarga de las solicitudes de retiro
            pendientes.
          </p>
        </div>
        <p v-if="currentShift" class="banner banner--info">
          Turno actual: <strong>{{ currentShift.name }}</strong>
          ({{ currentShift.startTime }}–{{ currentShift.endTime }})
        </p>
        <p v-else class="banner banner--warn">No hay turno activo en este momento.</p>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Codigo</th>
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
                <td><input v-model="s.name" class="input" type="text" /></td>
                <td><input v-model="s.startTime" class="input input--time" type="time" /></td>
                <td><input v-model="s.endTime" class="input input--time" type="time" /></td>
                <td><input v-model="s.isActive" type="checkbox" /></td>
                <td>
                  <button class="btn btn--tiny" type="button" :disabled="busy" @click="saveShift(s)">
                    Guardar
                  </button>
                </td>
              </tr>
              <tr v-if="!shiftsBusy && shifts.length === 0">
                <td colspan="6" class="empty">Sin turnos configurados.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.admin {
  display: flex;
  flex-direction: column;
  gap: 0.9rem;
}

.admin__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  flex-wrap: wrap;
}

.tabs {
  display: flex;
  gap: 0.3rem;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 0.2rem;
}

.tabs__btn {
  background: transparent;
  border: 0;
  border-radius: 6px;
  color: var(--text-2);
  cursor: pointer;
  font-family: inherit;
  font-size: 0.8rem;
  padding: 0.32rem 0.7rem;
}

.tabs__btn--on {
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 600;
}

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

.pill {
  border: 1px solid var(--border);
  border-radius: 999px;
  font-size: 0.66rem;
  padding: 0.12rem 0.5rem;
  color: var(--muted);
}

.pill--on {
  color: var(--good);
  background: var(--good-soft);
  border-color: var(--good-line);
}
</style>
