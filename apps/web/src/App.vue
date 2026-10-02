<script setup lang="ts">
/**
 * Shell de la aplicacion: navegacion, barra de filtros y reloj.
 *
 * El reloj no es decorativo: los datos estan anclados a "ahora" y varias vistas
 * comparan contra la hora actual, asi que refrescarlo cada minuto mantiene
 * coherentes los tiempos relativos.
 *
 * Las rutas `meta.public` (login/registro) se renderizan sin shell.
 */

import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { RouterLink, RouterView, useRoute, useRouter } from 'vue-router';
import FilterBar from '@/components/FilterBar.vue';
import AppUpdateGate from '@/components/AppUpdateGate.vue';
import { useDataStore } from '@/stores/data';
import { useAuthStore } from '@/stores/auth';
import { DEMO_SEEDS } from '@/data/dataset';
import { time, dateLong } from '@/lib/format';
import logo from '@/assets/logo-cars-parking.png';

const store = useDataStore();
const auth = useAuthStore();
const route = useRoute();
const router = useRouter();

interface NavItem {
  to: string;
  label: string;
}

interface NavGroup {
  section: string;
  items: NavItem[];
}

const ADMIN_NAV: NavGroup[] = [
  {
    section: 'Tableros',
    items: [
      { to: '/', label: 'Resumen' },
      { to: '/operacion', label: 'Operacion en vivo' },
      { to: '/ordenes', label: 'Ordenes' },
      { to: '/espacios', label: 'Espacios' },
      { to: '/kpis', label: '112 KPIs' },
    ],
  },
  {
    section: 'Operar',
    items: [
      { to: '/operar/ordenes', label: 'Ordenes' },
      { to: '/operar/parqueo', label: 'Parqueo' },
      { to: '/operar/pagos', label: 'Pagos' },
      { to: '/operar/inspecciones', label: 'Inspecciones' },
      { to: '/operar/asignaciones', label: 'Asignaciones' },
    ],
  },
  {
    section: 'Administracion',
    items: [{ to: '/admin', label: 'Cuentas y puntos' }],
  },
];

/** Navegacion minima por rol: cada uno ve solo su estacion de trabajo. */
const ROLE_NAV: Record<string, NavGroup[]> = {
  ADMIN: ADMIN_NAV,
  VALET: [{ section: 'Mi trabajo', items: [{ to: '/', label: 'Mis traslados' }] }],
  BANCO: [{ section: 'Mi punto', items: [{ to: '/', label: 'Recibir vehiculos' }] }],
  KEY: [{ section: 'Parqueadero', items: [{ to: '/', label: 'Estacionar' }] }],
};

const ROLE_LABEL: Record<string, string> = {
  ADMIN: 'Administrador',
  VALET: 'Valet',
  BANCO: 'Banco',
  KEY: 'Key',
};

const isAdmin = computed(() => auth.role === 'ADMIN');
const nav = computed<NavGroup[]>(() => ROLE_NAV[auth.role ?? ''] ?? ADMIN_NAV);
const roleLabel = computed(() => (auth.role ? ROLE_LABEL[auth.role] ?? auth.role : 'Sin rol'));

const showShell = computed(() => !route.meta.public && auth.isAuthenticated);

const now = ref(new Date());
let timer: ReturnType<typeof setInterval> | undefined;

onMounted(() => {
  timer = setInterval(() => {
    now.value = new Date();
  }, 30000);
});

onBeforeUnmount(() => {
  if (timer) clearInterval(timer);
});

const clock = computed(() => `${dateLong(now.value.toISOString())} · ${time(now.value.toISOString())}`);

const seed = ref(DEMO_SEEDS[0] as number);

function regenerate(): void {
  store.regenerate(seed.value);
}

async function logout(): Promise<void> {
  await auth.signOut();
  await router.push('/login');
}
</script>

<template>
  <RouterView v-if="!showShell" />

  <div v-else class="shell">
    <aside class="shell__side">
      <div class="brand">
        <img class="brand__mark" :src="logo" alt="Cars Parking" />
        <div>
          <p class="brand__name">ValetParking</p>
          <p class="brand__sub">Panel de operacion</p>
        </div>
      </div>

      <nav class="nav">
        <template v-for="group in nav" :key="group.section">
          <p class="nav__section">{{ group.section }}</p>
          <RouterLink v-for="item in group.items" :key="item.to" :to="item.to" class="nav__link">
            {{ item.label }}
          </RouterLink>
        </template>
      </nav>

      <div class="shell__foot">
        <div class="who">
          <p class="who__name">{{ auth.displayName || 'Sesion' }}</p>
          <p class="who__role">{{ roleLabel }}</p>
        </div>

        <p v-if="store.live" class="mode-tag mode-tag--live">En vivo · Supabase</p>
        <p v-else class="mode-tag">Demo · datos simulados</p>

        <div v-if="!store.live" class="seed">
          <label class="seed__label" for="seed">Semilla</label>
          <select id="seed" v-model.number="seed" class="seed__select">
            <option v-for="s in DEMO_SEEDS" :key="s" :value="s">{{ s }}</option>
          </select>
          <button type="button" class="seed__btn" @click="regenerate">Regenerar</button>
        </div>

        <button v-if="auth.requiresAuth" type="button" class="seed__btn" @click="logout">
          Cerrar sesion
        </button>
      </div>
    </aside>

    <div class="shell__main">
      <header class="topbar">
        <p class="topbar__clock">{{ clock }}</p>
        <p v-if="isAdmin" class="topbar__scope">
          {{ store.activeBranch?.name ?? 'Todas las sedes' }} · {{ store.rangeLabel }}
          <span class="topbar__dot" />
          {{ store.totals.orders }} ordenes · {{ store.totals.occupied }}/{{ store.totals.spaces }} espacios
        </p>
        <p v-else class="topbar__scope">
          {{ roleLabel }} <span class="topbar__dot" /> estacion de trabajo
        </p>
      </header>

      <div v-if="isAdmin" class="shell__filters">
        <FilterBar />
      </div>

      <main class="shell__content">
        <p v-if="store.isLoading" class="empty">Cargando datos desde Supabase...</p>
        <p v-else-if="store.loadError" class="empty state--error">
          No se pudieron cargar los datos: {{ store.loadError }}
        </p>
        <RouterView v-slot="{ Component }">
          <component :is="Component" />
        </RouterView>
      </main>
    </div>
  </div>

  <AppUpdateGate />
</template>

<style scoped>
.shell {
  display: grid;
  grid-template-columns: 232px 1fr;
  min-height: 100vh;
}

/* ------------------------------ Sidebar ------------------------------ */

.shell__side {
  background: var(--surface);
  border-right: 1px solid var(--border);
  padding: 1.1rem 0.9rem;
  display: flex;
  flex-direction: column;
  gap: 1.4rem;
  position: sticky;
  top: 0;
  height: 100vh;
}

.brand {
  display: flex;
  align-items: center;
  gap: 0.65rem;
}

.brand__mark {
  width: 32px;
  height: 32px;
  border-radius: 8px;
  background: #f4f5f7;
  padding: 3px;
  object-fit: contain;
  flex: none;
}

.brand__name {
  font-weight: 600;
  font-size: 0.92rem;
  line-height: 1.2;
}

.brand__sub {
  font-size: 0.68rem;
  color: var(--muted);
}

.nav {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
}

.nav__section {
  font-size: 0.6rem;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--muted);
  margin: 0.55rem 0 0.2rem;
}

.nav__section:first-child {
  margin-top: 0;
}

.nav__link {
  padding: 0.48rem 0.6rem;
  border-radius: 6px;
  color: var(--text-2);
  font-size: 0.84rem;
  border-left: 2px solid transparent;
}

.nav__link:hover {
  background: var(--surface-2);
  color: var(--text);
  text-decoration: none;
}

.nav__link.router-link-active {
  background: var(--accent-soft);
  color: var(--accent);
  border-left-color: var(--accent);
  font-weight: 600;
}

.shell__foot {
  margin-top: auto;
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}

.who {
  display: flex;
  flex-direction: column;
}

.who__name {
  font-size: 0.78rem;
  font-weight: 600;
}

.who__role {
  font-size: 0.66rem;
  color: var(--muted);
}

.mode-tag {
  font-size: 0.66rem;
  color: var(--warn);
  background: var(--warn-soft);
  border: 1px solid var(--warn-line);
  border-radius: 5px;
  padding: 0.2rem 0.4rem;
  text-align: center;
}

.mode-tag--live {
  color: var(--good);
  background: var(--good-soft);
  border-color: var(--good-line);
}

.state--error {
  color: var(--bad);
}

.seed {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}

.seed__label {
  font-size: 0.62rem;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--muted);
}

.seed__select,
.seed__btn {
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: 6px;
  color: var(--text);
  font-size: 0.78rem;
  padding: 0.32rem 0.45rem;
  font-family: inherit;
}

.seed__btn {
  cursor: pointer;
}

.seed__btn:hover {
  background: var(--surface-3);
}

/* ------------------------------- Main ------------------------------- */

.shell__main {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  padding: 0.7rem 1.1rem;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
  flex-wrap: wrap;
}

.topbar__clock {
  font-family: var(--mono);
  font-size: 0.78rem;
  color: var(--text-2);
}

.topbar__scope {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-size: 0.74rem;
  color: var(--muted);
}

.topbar__dot {
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: var(--muted);
}

.shell__filters {
  padding: 0.85rem 1.1rem 0;
}

.shell__content {
  padding: 0.85rem 1.1rem 2rem;
  flex: 1;
}

@media (max-width: 900px) {
  .shell {
    grid-template-columns: 1fr;
  }

  .shell__side {
    position: static;
    height: auto;
    flex-direction: row;
    align-items: center;
    flex-wrap: wrap;
  }

  .nav {
    flex-direction: row;
    flex-wrap: wrap;
  }

  .shell__foot {
    margin-top: 0;
    flex-direction: row;
    align-items: flex-end;
  }
}
</style>