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
import WelcomeSlides from '@/components/WelcomeSlides.vue';
import BottomSheet from '@/components/ui/BottomSheet.vue';
import PushDiagnostics from '@/components/PushDiagnostics.vue';
import OfflineBanner from '@/components/OfflineBanner.vue';
import ToastHost from '@/components/ToastHost.vue';
import Icon from '@/components/Icon.vue';
import type { IconName } from '@/components/Icon.vue';
import LoadingSkeleton from '@/components/LoadingSkeleton.vue';
import UiButton from '@/components/ui/Button.vue';
import { useDataStore } from '@/stores/data';
import { useAuthStore } from '@/stores/auth';
import { isOffline } from '@/lib/offline/connectivity';
import { DEMO_SEEDS } from '@/data/dataset';
import { listUserStations, listStations, removePushToken } from '@/core/operations';
import { releasePushToken } from '@/lib/notifications';
import { currentTheme, useTheme, type ThemePreference } from '@/lib/theme';
import { isDeveloper, isModuleVisible } from '@/lib/modules';
import { startStackTables } from '@/lib/stack-tables';
import type { RoleCode } from '@valetparking/shared';
import logo from '@/assets/logo.png';
import { ROLE_SECTIONS, sectionCounts } from '@/lib/role-nav';
import { pendingCount } from '@/lib/offline/connectivity';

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
  /** Modulo que debe estar visible para mostrar el item. */
  module?: string;
}

interface NavGroup {
  section: string;
  items: NavItem[];
}

const ADMIN_NAV: NavGroup[] = [
  {
    section: 'Panorama',
    items: [
      { to: '/', label: 'Resumen', icon: 'dashboard', module: 'dashboard' },
      { to: '/operacion', label: 'En vivo', icon: 'activity', module: 'live' },
      { to: '/espacios', label: 'Espacios', icon: 'parking', module: 'spaces' },
      { to: '/kpis', label: 'KPIs', icon: 'gauge', module: 'kpis' },
      { to: '/ordenes', label: 'Historial', icon: 'clipboard', module: 'history' },
    ],
  },
  {
    section: 'Operación diaria',
    items: [
      { to: '/operar/recepcion', label: 'Recepción', icon: 'landmark', primary: true, module: 'orders' },
      { to: '/operar/ordenes', label: 'Órdenes', icon: 'clipboard-check', primary: true, module: 'orders' },
      { to: '/operar/parqueo', label: 'Parqueo', icon: 'car', primary: true, module: 'parking' },
      { to: '/operar/pagos', label: 'Pagos', icon: 'credit-card', primary: true, module: 'payments' },
      { to: '/operar/inspecciones', label: 'Inspecciones', icon: 'shield', primary: true, module: 'inspections' },
      { to: '/operar/asignaciones', label: 'Asignaciones', icon: 'user-cog', primary: true, module: 'assignments' },
      { to: '/admin?tab=novedades', label: 'Novedades', icon: 'warning', module: 'admin.incidents' },
    ],
  },
  {
    section: 'Equipo',
    items: [
      { to: '/admin?tab=users', label: 'Cuentas', icon: 'users', module: 'admin.users' },
      { to: '/admin?tab=shifts', label: 'Turnos', icon: 'clock', module: 'admin.shifts' },
      { to: '/admin?tab=cronograma', label: 'Cronograma', icon: 'calendar', module: 'admin.schedule' },
    ],
  },
  {
    section: 'Configuración',
    items: [
      { to: '/admin?tab=sedes', label: 'Sedes', icon: 'building', module: 'admin.branches' },
      { to: '/admin?tab=stations', label: 'Estaciones', icon: 'warehouse', module: 'admin.stations' },
      { to: '/admin?tab=parking', label: 'Parqueaderos', icon: 'circle-parking', module: 'admin.parking' },
      { to: '/admin?tab=services', label: 'Servicios', icon: 'boxes', module: 'admin.services' },
    ],
  },
];

/** Panel exclusivo del DEVELOPER. */
const DEV_NAV: NavGroup = {
  section: 'Desarrollo',
  items: [
    { to: '/desarrollo?tab=modules', label: 'Módulos', icon: 'settings', module: 'modules' },
    { to: '/desarrollo?tab=audit', label: 'Auditoría', icon: 'file', module: 'audit' },
  ],
};

/** Navegacion minima por rol: cada uno ve solo su estacion de trabajo. */
const ROLE_NAV: Record<string, NavGroup[]> = {
  ADMIN: ADMIN_NAV,
  DEVELOPER: ADMIN_NAV,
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
  DEVELOPER: 'Desarrollador',
  VALET: 'Valet',
  BANCO: 'Banco',
  KEY: 'Key',
};

const ROLE_ICON: Record<string, IconName> = {
  ADMIN: 'shield',
  DEVELOPER: 'wrench',
  VALET: 'car',
  BANCO: 'landmark',
  KEY: 'key',
};

const isAdmin = computed(() => auth.role === 'ADMIN' || auth.role === 'DEVELOPER');

const { preference: themePref, setThemePreference } = useTheme();
const currentThemeIsDark = computed(() => currentTheme() === 'dark');
const THEME_OPTIONS: { id: ThemePreference; label: string; icon: IconName }[] = [
  { id: 'light', label: 'Claro', icon: 'sun' },
  { id: 'dark', label: 'Oscuro', icon: 'moon' },
  { id: 'system', label: 'Sistema', icon: 'monitor' },
];

/** Barra inferior (ADMIN en movil): los destinos de uso diario + "Mas". */
const BOTTOM_NAV: NavItem[] = [
  { to: '/', label: 'Resumen', icon: 'dashboard' },
  { to: '/operacion', label: 'En vivo', icon: 'activity' },
  { to: '/operar/ordenes', label: 'Órdenes', icon: 'clipboard-check' },
  { to: '/operar/pagos', label: 'Pagos', icon: 'credit-card' },
];

function isActive(to: string): boolean {
  const [path, query] = to.split('?');
  if (path === '/') {
    if (route.path !== '/') return false;
    return query ? route.query.v === new URLSearchParams(query).get('v') : true;
  }
  if (!route.path.startsWith(path ?? '')) return false;
  if (query) {
    const wanted = new URLSearchParams(query).get('tab');
    return (route.query.tab ?? 'sedes') === wanted;
  }
  return true;
}
const myStation = ref('');
const nav = computed<NavGroup[]>(() => {
  // Un rol sin espacio de trabajo (o perfil todavia sin rol) no debe ver el
  // menu administrativo: antes caia aqui y el guard bloqueaba cada clic.
  const groups = (ROLE_NAV[auth.role ?? ''] ?? [])
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => !item.module || isModuleVisible(item.module)),
    }))
    .filter((group) => group.items.length > 0);

  // El DEVELOPER suma su panel; el resto de modulos ya los ve.
  return isDeveloper() ? [DEV_NAV, ...groups] : groups;
});

/** Secciones del rol de campo: destinos de la barra inferior. */
const roleSections = computed(() => (isAdmin.value ? [] : ROLE_SECTIONS[auth.role ?? ''] ?? []));
const sectionFallback = computed(() => roleSections.value[0]?.id ?? '');
const activeSection = computed(() => {
  const v = route.query.v;
  const ids = roleSections.value.map((x) => x.id);
  return typeof v === 'string' && ids.includes(v) ? v : sectionFallback.value;
});
const hasDock = computed(() => isAdmin.value || roleSections.value.length > 1);
const firstName = computed(() => (auth.displayName.trim().split(/\s+/)[0] || 'equipo'));
const pageTitle = computed(() => {
  if (route.path === '/') return 'Resumen del negocio';
  if (route.path === '/admin') {
    const tabs: Record<string, string> = {
      sedes: 'Sedes',
      stations: 'Estaciones',
      parking: 'Parqueaderos',
      users: 'Cuentas',
      shifts: 'Turnos',
      cronograma: 'Cronograma',
      services: 'Servicios',
      novedades: 'Novedades',
    };
    return tabs[String(route.query.tab ?? 'sedes')] ?? 'Administración';
  }
  return (route.meta.title as string | undefined) ?? '';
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

const profileOpen = ref(false);
const diagOpen = ref(false);
const menuSheet = ref(false);
const menuQuery = ref('');
const menuGroups = computed(() => {
  const q = menuQuery.value.trim().toLowerCase();
  if (!q) return nav.value;
  return nav.value
    .map((g) => ({
      section: g.section,
      items: g.items.filter((i) => `${i.label} ${g.section}`.toLowerCase().includes(q)),
    }))
    .filter((g) => g.items.length > 0);
});
const roleMenuOpen = ref(false);

/**
 * Cambia el rol activo sin cerrar sesion: el usuario con varios roles elige el
 * espacio de trabajo y se vuelve al inicio de ese rol.
 */
function pickRole(code: RoleCode): void {
  auth.switchRole(code);
  roleMenuOpen.value = false;
  profileOpen.value = false;
  if (route.path !== '/') void router.push('/');
}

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
  if (roleMenuOpen.value && !target?.closest('.roleswitch')) roleMenuOpen.value = false;
}

// En movil el menu lateral se cierra al navegar: si no, tapa la vista.
watch(() => route.fullPath, () => {
  profileOpen.value = false;
  menuSheet.value = false;
});

let stopStackTables: (() => void) | undefined;

onMounted(() => {
  stopStackTables = startStackTables();
  timer = setInterval(() => {
    now.value = new Date();
  }, 30000);
  document.addEventListener('click', onDocumentClick);
  void loadMyStation();
});

onBeforeUnmount(() => {
  stopStackTables?.();
  if (timer) clearInterval(timer);
  document.removeEventListener('click', onDocumentClick);
});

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
  // Cambios hechos sin conexion que aun no subieron se perderian al cerrar sesion.
  if (pendingCount.value > 0) {
    const n = pendingCount.value;
    const ok = window.confirm(
      `Hay ${n} ${n === 1 ? 'cambio' : 'cambios'} sin subir (hechos sin conexión). ` +
        'Si cierras sesión ahora se perderán. ¿Cerrar sesión de todos modos?',
    );
    if (!ok) return Promise.resolve();
  }
  loggingOut.value = true;
  profileOpen.value = false;

  // El token se borra ANTES de cerrar la sesion (con RLS ya no habria permiso) y
  // sin esperar de mas si no hay red: tope de 2,5 s.
  const releasePush = releasePushToken()
    .then((token) => (token ? removePushToken(token) : undefined))
    .catch(() => undefined);
  const pushTimeout = new Promise<void>((resolve) => setTimeout(resolve, 2500));

  return Promise.race([releasePush, pushTimeout])
    .then(() => auth.signOut())
    .then(async () => {
      store.reset();
      await router.replace('/login');
    })
    .finally(() => {
      loggingOut.value = false;
    });
}

function toggleTheme(): void {
  setThemePreference(currentThemeIsDark.value ? 'light' : 'dark');
}
</script>

<template>
  <RouterView v-if="!showShell" />

  <div v-else class="shell" :class="{ 'shell--dock': hasDock }">
    <!-- Escritorio: barra lateral. En movil se oculta y manda la barra inferior. -->
    <aside class="side">
      <div class="side__brand">
        <img class="side__mark" :src="logo" alt="" />
        <div class="side__brandtext">
          <p class="side__name">ValetParking</p>
          <p class="side__sub">{{ roleLabel }}</p>
        </div>
      </div>

      <nav class="nav" aria-label="Navegación principal">
        <template v-if="roleSections.length > 1">
          <RouterLink
            v-for="sec in roleSections"
            :key="sec.id"
            :to="{ path: '/', query: { v: sec.id } }"
            class="nav__link"
            :class="{ 'nav__link--on': activeSection === sec.id }"
          >
            <Icon :name="sec.icon" :size="18" />
            <span class="nav__label">{{ sec.label }}</span>
            <span v-if="(sectionCounts[sec.id] ?? 0) > 0" class="nav__count">{{ sectionCounts[sec.id] }}</span>
          </RouterLink>
        </template>
        <template v-else>
          <template v-for="group in nav" :key="group.section">
            <p class="nav__section">{{ group.section }}</p>
            <RouterLink
              v-for="item in group.items"
              :key="item.to"
              :to="item.to"
              class="nav__link"
              :class="{ 'nav__link--on': isActive(item.to) }"
            >
              <Icon :name="item.icon" :size="18" />
              <span class="nav__label">{{ item.label }}</span>
            </RouterLink>
          </template>
        </template>
      </nav>

      <button type="button" class="side__me" @click="profileOpen = true">
        <span class="avatar">{{ initials }}</span>
        <span class="side__meText">
          <span class="side__meName">{{ auth.displayName || 'Sesión' }}</span>
          <span class="side__meRole">{{ roleLabel }}</span>
        </span>
        <Icon name="chevron-right" :size="16" />
      </button>
    </aside>

    <div class="main">
      <header class="top">
        <button type="button" class="top__me" aria-label="Cuenta y preferencias" @click="profileOpen = true">
          <span class="avatar">{{ initials }}</span>
        </button>
        <div class="top__hello">
          <p class="top__greet">Hola, {{ firstName }}</p>
          <p class="top__sub">
            <Icon :name="roleIcon" :size="12" />
            {{ roleLabel }}<template v-if="myStation"> · {{ myStation }}</template>
          </p>
        </div>
        <div class="top__tools">
          <p v-if="isAdmin" class="top__scope">
            <span class="chip">{{ store.activeBranch?.name ?? 'Todas las sedes' }}</span>
            <span class="top__meta">{{ store.totals.orders }} órdenes · {{ store.totals.occupied }}/{{ store.totals.spaces }} espacios</span>
          </p>
          <div v-if="auth.roles.length > 1" class="roleswitch">
            <button
              type="button"
              class="roundbtn"
              :aria-label="`Cambiar de rol (actual: ${roleLabel})`"
              :aria-expanded="roleMenuOpen"
              @click.stop="roleMenuOpen = !roleMenuOpen"
            >
              <Icon :name="roleIcon" :size="18" />
            </button>
            <div v-if="roleMenuOpen" class="roleswitch__menu">
              <p class="roleswitch__label">Cambiar de rol</p>
              <button
                v-for="r in auth.roles"
                :key="r"
                type="button"
                class="roleswitch__opt"
                :class="{ 'roleswitch__opt--on': r === auth.role }"
                @click="pickRole(r)"
              >
                <Icon :name="ROLE_ICON[r] ?? 'user'" :size="16" />
                <span>{{ ROLE_LABEL[r] ?? r }}</span>
                <Icon v-if="r === auth.role" name="check" :size="14" class="roleswitch__check" />
              </button>
            </div>
          </div>
          <button
            type="button"
            class="roundbtn"
            :aria-label="currentThemeIsDark ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro'"
            @click="toggleTheme"
          >
            <Icon :name="currentThemeIsDark ? 'sun' : 'moon'" :size="18" />
          </button>
        </div>
      </header>

      <h1 v-if="isAdmin" class="pagehead">{{ pageTitle }}</h1>
      <h1 v-else-if="activeSection !== sectionFallback" class="pagehead">
        {{ roleSections.find((x) => x.id === activeSection)?.label }}
      </h1>

      <div v-if="isAdmin" class="main__filters">
        <FilterBar />
      </div>

      <main class="main__content">
        <OfflineBanner v-if="store.live && isOffline" class="main__offline" />

        <LoadingSkeleton v-if="store.isLoading" />
        <template v-else>
          <p v-if="store.isRefreshing" class="main__refreshing" role="status">Actualizando datos…</p>
          <p v-if="store.loadError" class="banner banner--error main__error" role="alert">
            <span>No se pudieron actualizar los datos: {{ store.loadError }}</span>
            <UiButton size="xs" variant="outline" icon="refresh" @click="retryLoad">Reintentar</UiButton>
          </p>
          <RouterView v-slot="{ Component }">
            <component :is="Component" />
          </RouterView>
        </template>
      </main>
    </div>

    <!-- Barra inferior flotante (movil): blanca; el destino activo se rellena en lima. -->
    <nav v-if="hasDock" class="dock" aria-label="Navegación rápida">
      <template v-if="isAdmin">
        <RouterLink
          v-for="item in BOTTOM_NAV"
          :key="item.to"
          :to="item.to"
          class="dock__item"
          :class="{ 'dock__item--on': isActive(item.to) }"
          :aria-label="item.label"
        >
          <Icon :name="item.icon" :size="20" />
          <span class="dock__label">{{ item.label }}</span>
        </RouterLink>
        <button type="button" class="dock__item" aria-label="Más opciones" @click.stop="menuSheet = true">
          <Icon name="menu" :size="20" />
          <span class="dock__label">Más</span>
        </button>
      </template>
      <template v-else>
        <RouterLink
          v-for="sec in roleSections"
          :key="sec.id"
          :to="{ path: '/', query: { v: sec.id } }"
          replace
          class="dock__item"
          :class="{ 'dock__item--on': activeSection === sec.id }"
          :aria-label="sec.label"
        >
          <Icon :name="sec.icon" :size="20" />
          <span class="dock__label">{{ sec.label }}</span>
          <span v-if="(sectionCounts[sec.id] ?? 0) > 0" class="dock__badge">{{ sectionCounts[sec.id] }}</span>
        </RouterLink>
      </template>
    </nav>
  </div>

  <!-- Menu completo del administrador: lanzador con buscador. -->
  <BottomSheet v-if="isAdmin" v-model="menuSheet" title="Todas las secciones">
    <input
      v-model="menuQuery"
      class="input menusearch"
      type="search"
      placeholder="Buscar: cuentas, estaciones, pagos…"
      aria-label="Buscar en el menú"
    />
    <p v-if="menuGroups.length === 0" class="menugrp__empty">Nada coincide con la búsqueda.</p>
    <section v-for="group in menuGroups" :key="group.section" class="menugrp">
      <h3 class="menugrp__title">{{ group.section }}</h3>
      <div class="menugrp__grid">
        <RouterLink
          v-for="item in group.items"
          :key="item.to"
          :to="item.to"
          class="menutile"
          :class="{ 'menutile--on': isActive(item.to) }"
          @click="((menuSheet = false), (menuQuery = ''))"
        >
          <span class="menutile__icon"><Icon :name="item.icon" :size="20" /></span>
          <span class="menutile__label">{{ item.label }}</span>
        </RouterLink>
      </div>
    </section>
  </BottomSheet>

  <!-- Cuenta y preferencias -->
  <BottomSheet v-model="profileOpen" title="Mi cuenta">
    <div class="me">
      <span class="avatar avatar--lg">{{ initials }}</span>
      <div class="me__text">
        <p class="me__name">{{ auth.displayName || 'Sesión' }}</p>
        <p class="me__role"><Icon :name="roleIcon" :size="13" /> {{ roleLabel }}</p>
      </div>
    </div>

    <template v-if="auth.roles.length > 1">
      <p class="prefs__label">Trabajar como</p>
      <div class="roles">
        <button
          v-for="r in auth.roles"
          :key="r"
          type="button"
          class="roles__opt"
          :class="{ 'roles__opt--on': r === auth.role }"
          @click="pickRole(r)"
        >
          <Icon :name="ROLE_ICON[r] ?? 'user'" :size="16" />
          {{ ROLE_LABEL[r] ?? r }}
        </button>
      </div>
    </template>

    <p class="prefs__label">Apariencia</p>
    <div class="seg3" role="radiogroup" aria-label="Tema">
      <button
        v-for="opt in THEME_OPTIONS"
        :key="opt.id"
        type="button"
        role="radio"
        class="seg3__opt"
        :class="{ 'seg3__opt--on': themePref === opt.id }"
        :aria-checked="themePref === opt.id"
        @click="setThemePreference(opt.id)"
      >
        <Icon :name="opt.icon" :size="15" />
        {{ opt.label }}
      </button>
    </div>

    <div v-if="!store.live" class="seed">
      <label class="prefs__label" for="seed">Datos de demostración</label>
      <div class="seed__row">
        <select id="seed" v-model.number="seed" class="input">
          <option v-for="s in DEMO_SEEDS" :key="s" :value="s">Semilla {{ s }}</option>
        </select>
        <UiButton size="sm" variant="outline" icon="refresh" @click="regenerate">Regenerar</UiButton>
      </div>
    </div>

    <div class="me__actions">
      <UiButton v-if="auth.requiresAuth" variant="ghost" icon="bell" full-width @click="((diagOpen = true), (profileOpen = false))">
        Diagnóstico de notificaciones
      </UiButton>
      <UiButton v-if="auth.requiresAuth" variant="outline" icon="logout" full-width :loading="loggingOut" @click="logout">
        {{ loggingOut ? 'Cerrando…' : 'Cerrar sesión' }}
      </UiButton>
    </div>
  </BottomSheet>

  <ToastHost />
  <AppUpdateGate />
  <NotificationPrompt />
  <WelcomeSlides v-if="showShell" />
  <PushDiagnostics v-if="auth.requiresAuth" v-model="diagOpen" />
</template>

<style scoped>
.shell {
  display: grid;
  grid-template-columns: 264px 1fr;
  min-height: 100vh;
}

/* ------------------------------ Avatar ------------------------------ */

.avatar {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  flex: none;
  border-radius: var(--radius-pill);
  background: var(--accent);
  color: var(--on-accent);
  font-weight: 800;
  font-size: 0.9rem;
  letter-spacing: 0.02em;
}

.avatar--lg {
  width: 64px;
  height: 64px;
  font-size: 1.25rem;
}

/* ------------------------------ Sidebar ------------------------------ */

.side {
  position: sticky;
  top: 0;
  height: 100vh;
  display: flex;
  flex-direction: column;
  gap: 1.1rem;
  padding: 1.1rem 0.9rem;
  background: var(--surface);
  border-right: 1px solid var(--border);
  overflow-y: auto;
}

.side__brand {
  display: flex;
  align-items: center;
  gap: 0.7rem;
  padding: 0.2rem 0.4rem;
}

.side__mark {
  width: 40px;
  height: 40px;
  flex: none;
  border-radius: var(--radius-md);
  background: #fff;
  border: 1px solid var(--border);
  padding: 4px;
  object-fit: contain;
}

.side__name {
  font-weight: 800;
  font-size: 1.05rem;
  line-height: 1.15;
}

.side__sub {
  font-size: 0.74rem;
  color: var(--muted);
}

.nav {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  flex: 1;
}

.nav__section {
  margin: 1rem 0 0.3rem;
  padding-left: 0.8rem;
  font-size: 0.74rem;
  font-weight: 700;
  color: var(--muted);
}

.nav__section:first-child {
  margin-top: 0;
}

.nav__link {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  padding: 0.7rem 0.85rem;
  border-radius: var(--radius-pill);
  color: var(--text-2);
  font-weight: 600;
  font-size: 0.9rem;
}

.nav__link:hover {
  background: var(--surface-2);
  text-decoration: none;
}

.nav__link--on,
.nav__link--on:hover {
  background: var(--accent);
  color: var(--on-accent);
  font-weight: 800;
}

.nav__label {
  flex: 1;
}

.nav__count {
  min-width: 22px;
  padding: 0 0.4rem;
  border-radius: var(--radius-pill);
  background: var(--accent-text);
  color: #fff;
  font-size: 0.72rem;
  font-weight: 800;
  text-align: center;
  line-height: 22px;
}

.side__me {
  display: flex;
  align-items: center;
  gap: 0.7rem;
  width: 100%;
  padding: 0.6rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--surface-2);
  color: var(--text);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
}

.side__me:hover {
  border-color: var(--border-strong);
}

.side__meText {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
}

.side__meName {
  font-weight: 700;
  font-size: 0.88rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.side__meRole {
  font-size: 0.72rem;
  color: var(--muted);
}

/* ------------------------------ Contenido ------------------------------ */

.main {
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.top {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  padding: 0.9rem 1.5rem 0.4rem;
}

.top__me {
  display: none;
  padding: 0;
  border: 3px solid var(--surface);
  border-radius: var(--radius-pill);
  background: transparent;
  cursor: pointer;
  box-shadow: var(--shadow-soft);
}

.top__hello {
  min-width: 0;
  flex: 1;
}

.top__greet {
  font-size: 1.15rem;
  font-weight: 800;
  line-height: 1.2;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.top__sub {
  display: flex;
  align-items: center;
  gap: 0.3rem;
  font-size: 0.78rem;
  color: var(--muted);
}

.top__tools {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.top__scope {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  margin-right: 0.4rem;
}

.top__meta {
  font-size: 0.78rem;
  color: var(--muted);
}

.chip {
  padding: 0.3rem 0.8rem;
  border-radius: var(--radius-pill);
  background: var(--accent);
  color: var(--on-accent);
  font-size: 0.78rem;
  font-weight: 800;
}

.roundbtn {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  border: 0;
  border-radius: var(--radius-pill);
  background: var(--surface);
  color: var(--text);
  box-shadow: var(--shadow-soft);
  cursor: pointer;
}

.roundbtn:hover {
  background: var(--surface-2);
}

.roleswitch {
  position: relative;
}

.roleswitch__menu {
  position: absolute;
  right: 0;
  top: calc(100% + 0.5rem);
  z-index: 50;
  min-width: 210px;
  padding: 0.5rem;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-pop);
}

.roleswitch__label {
  padding: 0.3rem 0.6rem;
  font-size: 0.74rem;
  font-weight: 700;
  color: var(--muted);
}

.roleswitch__opt {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  width: 100%;
  padding: 0.6rem 0.7rem;
  border: 0;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--text);
  font-family: inherit;
  font-size: 0.88rem;
  font-weight: 600;
  cursor: pointer;
  text-align: left;
}

.roleswitch__opt:hover {
  background: var(--surface-2);
}

.roleswitch__opt--on {
  background: var(--accent-soft);
}

.roleswitch__check {
  margin-left: auto;
  color: var(--accent-text);
}

.pagehead {
  padding: 0.5rem 1.5rem 0;
  font-size: 2rem;
  font-weight: 800;
  line-height: 1.1;
  letter-spacing: -0.03em;
}

.main__filters {
  padding: 0.6rem 1.5rem 0;
}

.main__content {
  width: 100%;
  max-width: 1240px;
  padding: 0.9rem 1.5rem 2rem;
}

.main__offline,
.main__refreshing,
.main__error {
  margin-bottom: 0.7rem;
}

.main__refreshing {
  font-size: 0.78rem;
  color: var(--muted);
}

.main__error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.6rem;
}

/* ------------------------------ Barra inferior ------------------------------ */

.dock {
  display: none;
}

/* ------------------------------ Hojas ------------------------------ */

.menusearch {
  margin-bottom: 0.9rem;
}

.menugrp__empty {
  padding: 1rem 0;
  text-align: center;
  color: var(--muted);
}

.menugrp {
  margin-bottom: 1.1rem;
}

.menugrp__title {
  margin-bottom: 0.5rem;
  font-size: 0.8rem;
  font-weight: 700;
  color: var(--muted);
}

.menugrp__grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.55rem;
}

.menutile {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.45rem;
  padding: 0.85rem 0.4rem;
  border-radius: var(--radius-lg);
  background: var(--surface-2);
  color: var(--text);
  font-weight: 700;
  font-size: 0.78rem;
  text-align: center;
}

.menutile:hover {
  text-decoration: none;
  background: var(--surface-3);
}

.menutile__icon {
  display: grid;
  place-items: center;
  width: 42px;
  height: 42px;
  border-radius: var(--radius-pill);
  background: var(--surface);
  color: var(--accent-text);
}

.menutile--on {
  background: var(--accent);
  color: var(--on-accent);
}

.menutile--on .menutile__icon {
  background: var(--surface);
  color: var(--accent-text);
}

.me {
  display: flex;
  align-items: center;
  gap: 0.9rem;
  padding: 0.2rem 0 0.4rem;
}

.me__name {
  font-size: 1.15rem;
  font-weight: 800;
}

.me__role {
  display: flex;
  align-items: center;
  gap: 0.3rem;
  color: var(--muted);
  font-size: 0.84rem;
}

.prefs__label {
  display: block;
  margin: 1rem 0 0.45rem;
  font-size: 0.8rem;
  font-weight: 700;
  color: var(--muted);
}

.roles {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem;
}

.roles__opt {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  padding: 0.55rem 0.95rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-pill);
  background: var(--surface);
  color: var(--text);
  font-family: inherit;
  font-weight: 700;
  font-size: 0.86rem;
  cursor: pointer;
}

.roles__opt--on {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--on-accent);
}

.seg3 {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 0.3rem;
  padding: 0.3rem;
  border-radius: var(--radius-pill);
  background: var(--surface-2);
}

.seg3__opt {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.4rem;
  padding: 0.6rem 0.4rem;
  border: 0;
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text-2);
  font-family: inherit;
  font-weight: 700;
  font-size: 0.84rem;
  cursor: pointer;
}

.seg3__opt--on {
  background: var(--surface);
  color: var(--text);
  box-shadow: var(--shadow-soft);
}

.seed__row {
  display: flex;
  gap: 0.5rem;
}

.me__actions {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  margin-top: 1.4rem;
}

/* ------------------------------ Movil ------------------------------ */

@media (max-width: 900px) {
  .shell {
    grid-template-columns: 1fr;
  }

  .side {
    display: none;
  }

  .top {
    padding: calc(0.7rem + var(--safe-top)) 1rem 0.3rem;
  }

  .top__me {
    display: block;
  }

  .top__scope {
    display: none;
  }

  .pagehead {
    padding: 0.35rem 1rem 0;
    font-size: 1.85rem;
  }

  .main__filters {
    padding: 0.55rem 1rem 0;
  }

  .main__content {
    padding: 0.8rem 1rem calc(1.5rem + var(--safe-bottom));
  }

  .shell--dock .main__content {
    padding-bottom: calc(
      var(--bottom-nav-h) + var(--bottom-nav-gap) * 2 + var(--safe-bottom) + 1.2rem
    );
  }

  .dock {
    position: fixed;
    left: 50%;
    bottom: calc(var(--bottom-nav-gap) + var(--safe-bottom));
    transform: translateX(-50%);
    z-index: 30;
    display: flex;
    align-items: center;
    gap: 0.15rem;
    height: var(--bottom-nav-h);
    padding: 0 0.45rem;
    max-width: calc(100vw - 1.25rem);
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius-pill);
    box-shadow: var(--shadow-nav);
  }

  .dock__item {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.45rem;
    height: 50px;
    min-width: 48px;
    padding: 0 0.75rem;
    border: 0;
    border-radius: var(--radius-pill);
    background: transparent;
    color: var(--muted);
    font-family: inherit;
    font-size: 0.82rem;
    font-weight: 800;
    cursor: pointer;
    transition:
      background-color 0.2s ease,
      color 0.2s ease;
  }

  .dock__item:hover {
    text-decoration: none;
  }

  .dock__label {
    display: none;
  }

  .dock__item--on {
    background: var(--accent);
    color: var(--on-accent);
    padding: 0 1rem;
  }

  .dock__item--on .dock__label {
    display: inline;
  }

  .dock__badge {
    position: absolute;
    top: 3px;
    right: 1px;
    min-width: 18px;
    padding: 0 0.3rem;
    border-radius: var(--radius-pill);
    background: var(--accent-text);
    color: #fff;
    font-size: 0.66rem;
    font-weight: 800;
    line-height: 18px;
    text-align: center;
    box-shadow: 0 0 0 2px var(--surface);
  }

  .dock__item--on .dock__badge {
    position: static;
    box-shadow: none;
    background: var(--on-accent);
    color: var(--accent);
  }
}

@media (prefers-reduced-motion: reduce) {
  .dock__item {
    transition: none;
  }
}
</style>
