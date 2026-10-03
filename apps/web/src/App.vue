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
import NotificationPrompt from '@/components/NotificationPrompt.vue';
import { useDataStore } from '@/stores/data';
import { useAuthStore } from '@/stores/auth';
import { DEMO_SEEDS } from '@/data/dataset';
import { listUserStations, listStations, removePushToken } from '@/core/operations';
import { releasePushToken } from '@/lib/notifications';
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
    items: [{ to: '/admin', label: 'Cuentas y estaciones' }],
  },
];

/** Navegacion minima por rol: cada uno ve solo su estacion de trabajo. */
const ROLE_NAV: Record<string, NavGroup[]> = {
  ADMIN: ADMIN_NAV,
  VALET: [{ section: 'Mi trabajo', items: [{ to: '/', label: 'Mis traslados' }] }],
  KEY: [{ section: 'Parqueadero', items: [{ to: '/', label: 'Estacionar' }] }],
};

const ROLE_LABEL: Record<string, string> = {
  ADMIN: 'Administrador',
  VALET: 'Valet',
  BANCO: 'Banco',
  KEY: 'Key',
};

const isAdmin = computed(() => auth.role === 'ADMIN');
const myStation = ref('');
const nav = computed<NavGroup[]>(() => {
  if (auth.role === 'BANCO') {
    return [{ section: 'Banco', items: [{ to: '/', label: myStation.value || 'Mi estación' }] }];
  }
  return ROLE_NAV[auth.role ?? ''] ?? ADMIN_NAV;
});
const roleLabel = computed(() => (auth.role ? ROLE_LABEL[auth.role] ?? auth.role : 'Sin rol'));

async function loadMyStation(): Promise<void> {
  if (auth.role !== 'BANCO' || !store.live) return;
  try {
    const [links, stations] = await Promise.all([listUserStations(), listStations()]);
    const mine = links.find((l) => l.userId === auth.profile?.id);
    myStation.value = (mine && stations.find((p) => p.id === mine.stationId)?.name) || '';
  } catch {
    myStation.value = '';
  }
}

const showShell = computed(() => !route.meta.public && auth.isAuthenticated);

const now = ref(new Date());
let timer: ReturnType<typeof setInterval> | undefined;

const menuOpen = ref(false);

const initials = computed(() => {
  const source = auth.displayName.trim() || 'Usuario';
  return source
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0] ?? '')
    .join('')
    .toUpperCase();
});

function onDocumentClick(event: MouseEvent): void {
  if (!menuOpen.value) return;
  const target = event.target as HTMLElement | null;
  if (!target?.closest('.user')) menuOpen.value = false;
}

onMounted(() => {
  timer = setInterval(() => {
    now.value = new Date();
  }, 30000);
  document.addEventListener('click', onDocumentClick);
  void loadMyStation();
});

onBeforeUnmount(() => {
  if (timer) clearInterval(timer);
  document.removeEventListener('click', onDocumentClick);
});

const clock = computed(() => `${dateLong(now.value.toISOString())} · ${time(now.value.toISOString())}`);

const seed = ref(DEMO_SEEDS[0] as number);

function regenerate(): void {
  store.regenerate(seed.value);
}

async function logout(): Promise<void> {
  menuOpen.value = false;
  try {
    const token = await releasePushToken();
    if (token) await removePushToken(token);
  } catch {
    /* si falla, el cierre de sesion continua */
  }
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
        <div v-if="!store.live" class="seed">
          <label class="seed__label" for="seed">Semilla</label>
          <select id="seed" v-model.number="seed" class="seed__select">
            <option v-for="s in DEMO_SEEDS" :key="s" :value="s">{{ s }}</option>
          </select>
          <button type="button" class="seed__btn" @click="regenerate">Regenerar</button>
          <p class="seed__note">Modo demo · datos simulados</p>
        </div>

        <div v-if="auth.requiresAuth" class="user">
          <button
            type="button"
            class="user__button"
            :aria-expanded="menuOpen"
            @click="menuOpen = !menuOpen"
          >
            <span class="user__avatar">{{ initials }}</span>
            <span class="user__meta">
              <span class="user__name">{{ auth.displayName || 'Sesion' }}</span>
              <span class="user__role">{{ roleLabel }}</span>
            </span>
            <span class="user__caret" :class="{ 'user__caret--up': menuOpen }">▾</span>
          </button>
          <div v-if="menuOpen" class="user__menu">
            <button type="button" class="user__item" @click="logout">Cerrar sesion</button>
          </div>
        </div>

        <div v-else class="who">
          <p class="who__name">{{ auth.displayName || 'Sesion' }}</p>
          <p class="who__role">{{ roleLabel }}</p>
        </div>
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
  <NotificationPrompt />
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

.user {
  position: relative;
}

.user__button {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 0.55rem;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 0.45rem 0.55rem;
  color: var(--text);
  cursor: pointer;
  font-family: inherit;
  text-align: left;
}

.user__button:hover {
  background: var(--surface-3);
}

.user__avatar {
  width: 30px;
  height: 30px;
  flex: none;
  border-radius: 50%;
  background: var(--accent);
  color: #fff;
  display: grid;
  place-items: center;
  font-size: 0.72rem;
  font-weight: 700;
  letter-spacing: 0.02em;
}

.user__meta {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
}

.user__name {
  font-size: 0.78rem;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.user__role {
  font-size: 0.64rem;
  color: var(--muted);
}

.user__caret {
  font-size: 0.6rem;
  color: var(--muted);
  transition: transform 0.15s ease;
}

.user__caret--up {
  transform: rotate(180deg);
}

.user__menu {
  position: absolute;
  bottom: calc(100% + 0.3rem);
  left: 0;
  right: 0;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 0.25rem;
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.18);
  z-index: 20;
}

.user__item {
  width: 100%;
  background: transparent;
  border: 0;
  border-radius: 6px;
  color: var(--text);
  cursor: pointer;
  font-family: inherit;
  font-size: 0.78rem;
  padding: 0.45rem 0.5rem;
  text-align: left;
}

.user__item:hover {
  background: var(--surface-2);
  color: var(--accent);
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

.seed__note {
  font-size: 0.62rem;
  color: var(--muted);
  text-align: center;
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