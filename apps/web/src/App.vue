<script setup lang="ts">
/**
 * Shell de la aplicacion: navegacion, barra de filtros y reloj.
 *
 * El reloj no es decorativo: los datos estan anclados a "ahora" y varias vistas
 * comparan contra la hora actual, asi que refrescarlo cada 30s mantiene
 * coherentes los tiempos relativos.
 *
 * Las rutas `meta.public` (login/registro) se renderizan sin shell.
 */

import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { RouterLink, RouterView, useRoute, useRouter } from 'vue-router';
import FilterBar from '@/components/FilterBar.vue';
import AppUpdateGate from '@/components/AppUpdateGate.vue';
import NotificationPrompt from '@/components/NotificationPrompt.vue';
import OfflineBanner from '@/components/OfflineBanner.vue';
import Icon from '@/components/Icon.vue';
import type { IconName } from '@/components/Icon.vue';
import LoadingSkeleton from '@/components/LoadingSkeleton.vue';
import UiButton from '@/components/ui/Button.vue';
import { useDataStore } from '@/stores/data';
import { useAuthStore } from '@/stores/auth';
import { isOffline } from '@/lib/offline/connectivity';
import { DEMO_SEEDS } from '@/data/dataset';
import { listUserStations, listStations, removePushToken } from '@/core/operations';
import { releasePushToken, enablePushNotifications, isNative, storedPushToken } from '@/lib/notifications';
import { time, dateLong } from '@/lib/format';
import logo from '@/assets/logo.png';

const store = useDataStore();
const auth = useAuthStore();
const route = useRoute();
const router = useRouter();

interface NavItem {
  to: string;
  label: string;
  icon: IconName;
  /** Destacado en la barra: son las acciones que el rol ejecuta a diario. */
  primary?: boolean;
}

interface NavGroup {
  section: string;
  items: NavItem[];
}

const ADMIN_NAV: NavGroup[] = [
  {
    section: 'Tableros',
    items: [
      { to: '/', label: 'Resumen', icon: 'dashboard' },
      { to: '/operacion', label: 'Operación en vivo', icon: 'activity' },
      { to: '/ordenes', label: 'Ordenes', icon: 'clipboard' },
      { to: '/espacios', label: 'Espacios', icon: 'parking' },
      { to: '/kpis', label: 'KPIs', icon: 'gauge' },
    ],
  },
  {
    section: 'Operar',
    items: [
      { to: '/operar/ordenes', label: 'Ordenes', icon: 'clipboard-check', primary: true },
      { to: '/operar/parqueo', label: 'Parqueo', icon: 'warehouse', primary: true },
      { to: '/operar/pagos', label: 'Pagos', icon: 'credit-card', primary: true },
      { to: '/operar/inspecciones', label: 'Inspecciones', icon: 'shield', primary: true },
      { to: '/operar/asignaciones', label: 'Asignaciones', icon: 'user-cog', primary: true },
    ],
  },
  {
    section: 'Administracion',
    items: [{ to: '/admin', label: 'Cuentas y estaciones', icon: 'users' }],
  },
];

/** Navegacion minima por rol: cada uno ve solo su estacion de trabajo. */
const ROLE_NAV: Record<string, NavGroup[]> = {
  ADMIN: ADMIN_NAV,
  VALET: [{ section: 'Mi trabajo', items: [{ to: '/', label: 'Mis traslados', icon: 'car', primary: true }] }],
  KEY: [{ section: 'Parqueadero', items: [{ to: '/', label: 'Estacionar', icon: 'key', primary: true }] }],
  BANCO: [
    {
      section: 'Mi trabajo',
      items: [{ to: '/', label: 'Recepción de vehículo', icon: 'landmark', primary: true }],
    },
  ],
};

const ROLE_LABEL: Record<string, string> = {
  ADMIN: 'Administrador',
  VALET: 'Valet',
  BANCO: 'Banco',
  KEY: 'Key',
};

const ROLE_ICON: Record<string, IconName> = {
  ADMIN: 'shield',
  VALET: 'car',
  BANCO: 'landmark',
  KEY: 'key',
};

const isAdmin = computed(() => auth.role === 'ADMIN');
const myStation = ref('');
const nav = computed<NavGroup[]>(() => {
  if (auth.role === 'BANCO') {
    return [
      {
        section: 'Banco',
        items: [{ to: '/', label: myStation.value || 'Mi estación', icon: 'landmark', primary: true }],
      },
    ];
  }
  // Un rol sin espacio de trabajo (o perfil todavia sin rol) no debe ver el
  // menu administrativo: antes caia aqui y el guard bloqueaba cada clic.
  return ROLE_NAV[auth.role ?? ''] ?? [];
});
const roleLabel = computed(() => (auth.role ? ROLE_LABEL[auth.role] ?? auth.role : 'Sin rol'));
const roleIcon = computed<IconName>(() => (auth.role ? ROLE_ICON[auth.role] ?? 'user' : 'user'));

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
const collapsed = ref(false);
const mobileNavOpen = ref(false);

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
  const target = event.target as HTMLElement | null;
  if (menuOpen.value && !target?.closest('.user')) menuOpen.value = false;
  if (mobileNavOpen.value && !target?.closest('.shell') && !target?.closest('.nav-toggle')) {
    mobileNavOpen.value = false;
  }
}

// En movil el menu lateral se cierra al navegar: si no, tapa la vista.
watch(() => route.fullPath, () => {
  mobileNavOpen.value = false;
});

onMounted(() => {
  timer = setInterval(() => {
    now.value = new Date();
  }, 30000);
  document.addEventListener('click', onDocumentClick);
  void loadMyStation();
  if (isNative() && auth.profile?.id && !storedPushToken()) {
    void enablePushNotifications(auth.profile.id).catch((e) => console.warn('[App] push auto-register failed', e));
  }
});

onBeforeUnmount(() => {
  if (timer) clearInterval(timer);
  document.removeEventListener('click', onDocumentClick);
});

const clockTime = computed(() => time(now.value.toISOString()));
const clockDate = computed(() => dateLong(now.value.toISOString()));

const seed = ref(DEMO_SEEDS[0] as number);

function regenerate(): void {
  store.regenerate(seed.value);
}

/** Reintenta la carga de datos sin recargar la pagina entera. */
function retryLoad(): void {
  void store.reload();
}

const loggingOut = ref(false);

/**
 * Cierra la sesion y vuelve al login.
 *
 * La limpieza del token de push se dispara en segundo plano y NO se espera:
 * dentro del WebView de Android, sobre datos moviles, esas llamadas se quedan
 * colgadas y el usuario ve un boton que no responde. El cierre de sesion en si
 * es local (estado + almacenamiento), asi que no necesita esa red.
 *
 * Tampoco se recarga la pagina: `router.replace` basta y evita volver a
 * descargar el shell completo de la SPA desde el servidor.
 */
function logout(): Promise<unknown> {
  if (loggingOut.value) return Promise.resolve();
  loggingOut.value = true;
  menuOpen.value = false;
  mobileNavOpen.value = false;

  void releasePushToken()
    .then((token) => (token ? removePushToken(token) : undefined))
    .catch(() => undefined);

  return auth
    .signOut()
    .then(async () => {
      store.reset();
      await router.replace('/login');
    })
    .finally(() => {
      loggingOut.value = false;
    });
}
</script>

<template>
  <RouterView v-if="!showShell" />

  <div v-else class="shell" :class="{ 'shell--collapsed': collapsed }">
    <aside class="side" :class="{ 'side--open': mobileNavOpen }">
      <div class="side__brand">
        <img class="side__mark" :src="logo" alt="ValetParking" />
        <div v-if="!collapsed" class="side__brandtext">
          <p class="side__name">ValetParking</p>
          <p class="side__sub">Panel de operación</p>
        </div>
        <button
          type="button"
          class="side__collapse"
          :aria-label="collapsed ? 'Expandir menu' : 'Colapsar menu'"
          @click="collapsed = !collapsed"
        >
          <Icon :name="collapsed ? 'panel-open' : 'panel-close'" :size="16" />
        </button>
      </div>

      <nav
        class="nav"
        aria-label="Navegacion principal"
        @click="mobileNavOpen = false"
      >
        <template v-for="group in nav" :key="group.section">
          <p v-if="!collapsed" class="nav__section">{{ group.section }}</p>
          <hr v-else class="nav__rule" />
          <RouterLink
            v-for="item in group.items"
            :key="item.to"
            :to="item.to"
            class="nav__link"
            :class="{ 'nav__link--primary': item.primary && !isAdmin }"
            :title="collapsed ? item.label : undefined"
          >
            <Icon :name="item.icon" :size="17" />
            <span v-if="!collapsed" class="nav__label">{{ item.label }}</span>
          </RouterLink>
        </template>
      </nav>

      <div class="side__foot">
        <div v-if="!store.live && !collapsed" class="seed">
          <label class="seed__label" for="seed">Semilla</label>
          <select id="seed" v-model.number="seed" class="seed__select">
            <option v-for="s in DEMO_SEEDS" :key="s" :value="s">{{ s }}</option>
          </select>
          <UiButton size="sm" variant="outline" icon="refresh" full-width @click="regenerate">
            Regenerar
          </UiButton>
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
            <span v-if="!collapsed" class="user__meta">
              <span class="user__name">{{ auth.displayName || 'Sesión' }}</span>
              <span class="user__role">{{ roleLabel }}</span>
            </span>
            <Icon v-if="!collapsed" name="chevron-down" :size="14" class="user__caret" />
          </button>
          <div v-if="menuOpen" class="user__menu">
            <div class="user__menuhead">
              <Icon :name="roleIcon" :size="16" />
              <span>{{ roleLabel }}</span>
            </div>
            <UiButton
              variant="ghost"
              size="sm"
              icon="logout"
              full-width
              :loading="loggingOut"
              @click="logout"
            >
              {{ loggingOut ? 'Cerrando...' : 'Cerrar sesión' }}
            </UiButton>
          </div>
        </div>

        <div v-else-if="!collapsed" class="who">
          <p class="who__name">{{ auth.displayName || 'Sesión' }}</p>
          <p class="who__role">{{ roleLabel }}</p>
        </div>
      </div>
    </aside>

    <div class="main">
      <header class="topbar">
        <div class="topbar__lead">
          <button
            type="button"
            class="nav-toggle"
            aria-label="Abrir menu"
            @click="mobileNavOpen = !mobileNavOpen"
          >
            <Icon name="menu" :size="18" />
          </button>
          <img class="topbar__mark" :src="logo" alt="ValetParking" />
        </div>

        <div class="topbar__clock">
          <Icon name="clock" :size="14" />
          <span class="topbar__time">{{ clockTime }}</span>
          <span class="topbar__date">{{ clockDate }}</span>
        </div>

        <p v-if="isAdmin" class="topbar__scope">
          <span class="topbar__pill">{{ store.activeBranch?.name ?? 'Todas las sedes' }}</span>
          <span class="topbar__meta">{{ store.rangeLabel }}</span>
          <span class="topbar__dot" />
          <span class="topbar__meta">{{ store.totals.orders }} órdenes</span>
          <span class="topbar__dot" />
          <span class="topbar__meta">
            {{ store.totals.occupied }}/{{ store.totals.spaces }} espacios
          </span>
        </p>
        <p v-else class="topbar__scope">
          <span class="topbar__pill topbar__pill--role">
            <Icon :name="roleIcon" :size="13" />
            {{ roleLabel }}
          </span>
          <span class="topbar__meta">estación de trabajo</span>
        </p>
      </header>

      <div v-if="isAdmin" class="main__filters">
        <FilterBar />
      </div>

      <main class="main__content">
        <!-- Sin red la app sigue operando con datos locales: aviso, no pantalla. -->
        <OfflineBanner v-if="store.live && isOffline" class="main__offline" />

        <!-- Esqueleto: solo mientras no hay nada que pintar. -->
        <LoadingSkeleton v-if="store.isLoading" />
        <template v-else>
          <!-- Un refresco en segundo plano no oculta la vista: se marca arriba. -->
          <p v-if="store.isRefreshing" class="main__refreshing" role="status">
            Actualizando datos...
          </p>
          <!--
            Si la carga fallo, la pantalla se queda sin datos: sin este boton el
            unico remedio era recargar la pagina a mano.
          -->
          <p v-if="store.loadError" class="banner banner--error main__error" role="alert">
            <span>No se pudieron actualizar los datos: {{ store.loadError }}</span>
            <UiButton size="xs" variant="outline" icon="refresh" @click="retryLoad">
              Reintentar
            </UiButton>
          </p>
          <!-- El estado vacio lo pone cada vista, no el shell. -->
          <RouterView v-slot="{ Component }">
            <component :is="Component" />
          </RouterView>
        </template>
      </main>
    </div>
  </div>

  <AppUpdateGate />
  <NotificationPrompt />
</template>

<style scoped>
.shell {
  display: grid;
  grid-template-columns: 244px 1fr;
  min-height: 100vh;
  transition: grid-template-columns 0.18s ease;
}

.shell--collapsed {
  grid-template-columns: 68px 1fr;
}

/* ------------------------------ Sidebar ------------------------------ */

.side {
  background: var(--surface);
  border-right: 1px solid var(--border);
  padding: 0.9rem 0.7rem;
  display: flex;
  flex-direction: column;
  gap: 1.1rem;
  position: sticky;
  top: 0;
  height: 100vh;
  overflow-y: auto;
}

.side__brand {
  display: flex;
  align-items: center;
  gap: 0.55rem;
  padding: 0.15rem 0.2rem;
}

.side__mark {
  width: 32px;
  height: 32px;
  flex: none;
  border-radius: var(--radius-md);
  background: var(--surface-3);
  border: 1px solid var(--border);
  padding: 3px;
  object-fit: contain;
}

.side__brandtext {
  min-width: 0;
  flex: 1;
}

.side__name {
  font-weight: 600;
  font-size: 0.9rem;
  line-height: 1.2;
}

.side__sub {
  font-size: 0.66rem;
  color: var(--muted);
}

.side__collapse {
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  color: var(--muted);
  cursor: pointer;
  padding: 0.25rem;
  display: grid;
  place-items: center;
}

.side__collapse:hover {
  background: var(--surface-2);
  color: var(--text);
}

/* ---------------------------- Navegacion ---------------------------- */

.nav {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
  flex: 1;
}

.nav__section {
  font-size: 0.6rem;
  text-transform: uppercase;
  letter-spacing: 0.09em;
  color: var(--muted);
  margin: 0.7rem 0 0.25rem;
  padding-left: 0.55rem;
}

.nav__section:first-child {
  margin-top: 0;
}

.nav__rule {
  border: 0;
  border-top: 1px solid var(--border);
  margin: 0.5rem 0.4rem;
}

.nav__link {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  padding: 0.5rem 0.55rem;
  border-radius: var(--radius-md);
  color: var(--text-2);
  font-size: 0.84rem;
  border-left: 2px solid transparent;
  transition:
    background-color 0.15s ease,
    color 0.15s ease;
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

.nav__link--primary {
  color: var(--text);
  background: var(--surface-2);
}

.shell--collapsed .nav__link {
  justify-content: center;
  padding: 0.55rem 0;
}

.nav__label {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* ------------------------------- Pie ------------------------------- */

.side__foot {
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

.seed {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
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

.seed__select {
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  color: var(--text);
  font-size: 0.78rem;
  padding: 0.32rem 0.45rem;
  font-family: inherit;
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
  border-radius: var(--radius-md);
  padding: 0.45rem 0.55rem;
  color: var(--text);
  cursor: pointer;
  font-family: inherit;
  text-align: left;
}

.user__button:hover {
  background: var(--surface-3);
}

.shell--collapsed .user__button {
  justify-content: center;
  padding: 0.45rem 0;
}

.user__avatar {
  width: 30px;
  height: 30px;
  flex: none;
  border-radius: 50%;
  background: var(--accent);
  color: var(--on-accent);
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
  color: var(--muted);
  transition: transform 0.15s ease;
}

.user__menu {
  position: absolute;
  bottom: calc(100% + 0.35rem);
  left: 0;
  right: 0;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  padding: 0.3rem;
  box-shadow: var(--shadow-pop);
  z-index: 30;
}

.user__menuhead {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  font-size: 0.7rem;
  color: var(--muted);
  padding: 0.35rem 0.5rem 0.5rem;
  border-bottom: 1px solid var(--border);
  margin-bottom: 0.3rem;
}

/* ------------------------------- Main ------------------------------- */

.main {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  padding: 0.65rem 1.1rem;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
  flex-wrap: wrap;
  position: sticky;
  top: 0;
  z-index: 20;
}

.topbar__lead {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

/* En escritorio el logo ya vive en el sidebar: en el topbar solo en movil. */
.topbar__mark {
  display: none;
  width: 28px;
  height: 28px;
  flex: none;
  object-fit: contain;
}

.nav-toggle {
  display: none;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  color: var(--text);
  padding: 0.35rem;
  cursor: pointer;
}

.topbar__clock {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  font-family: var(--mono);
  font-size: 0.76rem;
  color: var(--text-2);
}

.topbar__date {
  color: var(--muted);
}

.topbar__scope {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-size: 0.74rem;
  color: var(--muted);
  flex-wrap: wrap;
}

.topbar__pill {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 0.16rem 0.55rem;
  font-size: 0.72rem;
  font-weight: 600;
  color: var(--text);
}

.topbar__pill--role {
  color: var(--accent);
  background: var(--accent-soft);
  border-color: var(--accent-line);
}

.topbar__meta {
  font-size: 0.72rem;
}

.topbar__dot {
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: var(--muted);
}

.main__filters {
  padding: 0.85rem 1.1rem 0;
}

.main__content {
  padding: 0.85rem 1.1rem 2rem;
  flex: 1;
}

.main__offline {
  margin-bottom: 0.75rem;
}

/* Aviso discreto de refresco en segundo plano: informa sin tapar la vista. */
.main__refreshing {
  font-size: 0.72rem;
  color: var(--muted);
  text-align: right;
  margin-bottom: 0.35rem;
}

/* Fallo de carga: el mensaje y la salida de emergencia van juntos. */
.main__error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
}

@media (max-width: 900px) {
  .shell,
  .shell--collapsed {
    grid-template-columns: 1fr;
  }

  .nav-toggle {
    display: grid;
    place-items: center;
  }

  .topbar__mark {
    display: block;
  }

  .side {
    position: fixed;
    inset: 0 auto 0 0;
    width: 244px;
    z-index: 40;
    transform: translateX(-100%);
    transition: transform 0.2s ease;
    box-shadow: var(--shadow-pop);
  }

  .side--open {
    transform: translateX(0);
  }

  .side__collapse {
    display: none;
  }

  .topbar {
    justify-content: flex-start;
  }

  .topbar__scope {
    width: 100%;
  }
}
</style>
