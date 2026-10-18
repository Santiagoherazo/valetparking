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
import { useTheme, type ThemePreference } from '@/lib/theme';
import { isDeveloper, isModuleVisible } from '@/lib/modules';
import { startStackTables } from '@/lib/stack-tables';
import { time, dateLong } from '@/lib/format';
import type { RoleCode } from '@valetparking/shared';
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
  /** Modulo que debe estar visible para mostrar el item. */
  module?: string;
}

interface NavGroup {
  section: string;
  items: NavItem[];
}

const ADMIN_NAV: NavGroup[] = [
  {
    section: 'Inicio',
    items: [
      { to: '/', label: 'Resumen', icon: 'dashboard', module: 'dashboard' },
      { to: '/operacion', label: 'En vivo', icon: 'activity', module: 'live' },
    ],
  },
  {
    section: 'Operación',
    items: [
      { to: '/operar/recepcion', label: 'Recepción', icon: 'landmark', primary: true, module: 'orders' },
      { to: '/operar/ordenes', label: 'Órdenes', icon: 'clipboard-check', primary: true, module: 'orders' },
      { to: '/operar/parqueo', label: 'Parqueo', icon: 'warehouse', primary: true, module: 'parking' },
      { to: '/operar/pagos', label: 'Pagos', icon: 'credit-card', primary: true, module: 'payments' },
      { to: '/operar/inspecciones', label: 'Inspecciones', icon: 'shield', primary: true, module: 'inspections' },
      { to: '/operar/asignaciones', label: 'Asignaciones', icon: 'user-cog', primary: true, module: 'assignments' },
    ],
  },
  {
    section: 'Configuración',
    items: [
      { to: '/admin?tab=sedes', label: 'Sedes', icon: 'building', module: 'admin.branches' },
      { to: '/admin?tab=stations', label: 'Estaciones', icon: 'warehouse', module: 'admin.stations' },
      { to: '/admin?tab=parking', label: 'Parqueaderos', icon: 'parking', module: 'admin.parking' },
      { to: '/admin?tab=services', label: 'Servicios', icon: 'boxes', module: 'admin.services' },
    ],
  },
  {
    section: 'Personal',
    items: [
      { to: '/admin?tab=users', label: 'Cuentas', icon: 'users', module: 'admin.users' },
      { to: '/admin?tab=shifts', label: 'Turnos', icon: 'clock', module: 'admin.shifts' },
      { to: '/admin?tab=cronograma', label: 'Cronograma', icon: 'calendar', module: 'admin.schedule' },
    ],
  },
  {
    section: 'Consultas',
    items: [
      { to: '/ordenes', label: 'Historial', icon: 'clipboard', module: 'history' },
      { to: '/espacios', label: 'Espacios', icon: 'parking', module: 'spaces' },
      { to: '/kpis', label: 'KPIs', icon: 'gauge', module: 'kpis' },
      { to: '/admin?tab=novedades', label: 'Novedades', icon: 'warning', module: 'admin.incidents' },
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
const THEME_OPTIONS: { id: ThemePreference; label: string; icon: IconName }[] = [
  { id: 'light', label: 'Claro', icon: 'sun' },
  { id: 'dark', label: 'Oscuro', icon: 'moon' },
  { id: 'system', label: 'Sistema', icon: 'monitor' },
];

/** Barra inferior flotante (solo ADMIN en movil): los 4 destinos de uso diario. */
const BOTTOM_NAV: NavItem[] = [
  { to: '/', label: 'Resumen', icon: 'dashboard' },
  { to: '/operacion', label: 'En vivo', icon: 'activity' },
  { to: '/operar/ordenes', label: 'Órdenes', icon: 'clipboard-check' },
  { to: '/admin?tab=users', label: 'Admin', icon: 'users' },
];

function isActive(to: string): boolean {
  const [path, query] = to.split('?');
  if (path === '/') {
    if (route.path !== '/') return false;
    // El BANCO enruta sus secciones por `?v=`: "Mi estación" cubre las 3
    // pestañas y "Historial" es un destino aparte.
    return query
      ? route.query.v === new URLSearchParams(query).get('v')
      : route.query.v !== 'historial';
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
  if (auth.role === 'BANCO') {
    return [
      {
        section: 'Banco',
        items: [
          { to: '/', label: myStation.value || 'Mi estación', icon: 'landmark', primary: true },
          { to: '/?v=historial', label: 'Historial', icon: 'clock' },
        ],
      },
    ];
  }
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
const firstName = computed(() => (auth.displayName.trim().split(/\s+/)[0] || 'equipo'));
const greeting = computed(() => {
  const h = now.value.getHours();
  return h < 12 ? 'Buenos días' : h < 19 ? 'Buenas tardes' : 'Buenas noches';
});
const pageTitle = computed(() => {
  if (route.path === '/') return 'Resumen del negocio';
  if (route.path === '/admin') {
    const tabs: Record<string, string> = {
      users: 'Cuentas',
      services: 'Servicios',
      stations: 'Estaciones',
      shifts: 'Turnos',
    };
    return tabs[String(route.query.tab ?? 'users')] ?? 'Administración';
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

const menuOpen = ref(false);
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
const collapsed = ref(false);
const mobileNavOpen = ref(false);
const roleMenuOpen = ref(false);

/**
 * Cambia el rol activo sin cerrar sesion: el usuario con varios roles elige el
 * espacio de trabajo y se vuelve al inicio de ese rol.
 */
function pickRole(code: RoleCode): void {
  auth.switchRole(code);
  roleMenuOpen.value = false;
  menuOpen.value = false;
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
  if (mobileNavOpen.value && !target?.closest('.shell') && !target?.closest('.nav-toggle') && !target?.closest('.user__button')) {
    mobileNavOpen.value = false;
  }
}

// En movil el menu lateral se cierra al navegar: si no, tapa la vista.
watch(() => route.fullPath, () => {
  mobileNavOpen.value = false;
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

  <div v-else class="shell" :class="{ 'shell--collapsed': collapsed, 'shell--bottomnav': isAdmin }">
    <div v-if="mobileNavOpen" class="scrim" aria-hidden="true" @click="mobileNavOpen = false" />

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

      <nav class="nav" aria-label="Navegacion principal" @click="mobileNavOpen = false">
        <template v-for="group in nav" :key="group.section">
          <p v-if="!collapsed" class="nav__section">{{ group.section }}</p>
          <hr v-else class="nav__rule" />
          <RouterLink
            v-for="item in group.items"
            :key="item.to"
            :to="item.to"
            class="nav__link"
            :class="{ 'nav__link--primary': item.primary && !isAdmin, 'nav__link--on': isActive(item.to) }"
            :title="collapsed ? item.label : undefined"
          >
            <Icon :name="item.icon" :size="18" />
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

        <div class="sidemenu__user" :class="{ 'sidemenu__user--collapsed': collapsed }">
          <div class="sidemenu__userhead">
            <span class="sidemenu__avatar">{{ initials }}</span>
            <div v-if="!collapsed" class="sidemenu__userblock">
              <div class="sidemenu__userdata">
                <p class="sidemenu__username">{{ auth.displayName || 'Sesión' }}</p>
                <p class="sidemenu__roleline">
                  <Icon :name="roleIcon" :size="12" />
                  <span>{{ roleLabel }}</span>
                </p>
              </div>
              <template v-if="auth.roles.length > 1">
                <div class="roleswitch sidemenu__roleswitch">
                  <button
                    type="button"
                    class="tool tool--role"
                    :aria-label="`Cambiar de rol (actual: ${roleLabel})`"
                    :aria-expanded="roleMenuOpen"
                    @click.stop="roleMenuOpen = !roleMenuOpen"
                  >
                    <Icon :name="roleIcon" :size="16" />
                    <Icon name="chevron-down" :size="11" />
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
              </template>
            </div>
            <template v-else-if="auth.roles.length > 1 && collapsed">
              <div class="roleswitch sidemenu__roleswitch">
                <button
                  type="button"
                  class="tool tool--role"
                  :aria-label="`Cambiar de rol (actual: ${roleLabel})`"
                  :aria-expanded="roleMenuOpen"
                  @click.stop="roleMenuOpen = !roleMenuOpen"
                >
                  <Icon :name="roleIcon" :size="16" />
                  <Icon name="chevron-down" :size="11" />
                </button>
                <div v-if="roleMenuOpen" class="roleswitch__menu roleswitch__menu--collapsed">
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
            </template>
          </div>

          <div v-if="!collapsed" class="sidemenu__prefs">
            <p class="sidemenu__label">Preferencias del usuario</p>
            <div class="themepick themepick--stack" role="radiogroup" aria-label="Tema">
              <button
                v-for="opt in THEME_OPTIONS"
                :key="opt.id"
                type="button"
                role="radio"
                class="themepick__opt"
                :class="{ 'themepick__opt--on': themePref === opt.id }"
                :aria-checked="themePref === opt.id"
                @click="setThemePreference(opt.id)"
              >
                <Icon :name="opt.icon" :size="16" />
                <span>{{ opt.label }}</span>
              </button>
            </div>
          </div>

          <div v-if="!collapsed && auth.requiresAuth" class="sidemenu__actions">
            <UiButton
              variant="ghost"
              size="sm"
              icon="bell"
              full-width
              @click="((diagOpen = true), (mobileNavOpen = false))"
            >
              Diagnóstico de notificaciones
            </UiButton>
            <UiButton
              variant="outline"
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

        <ToastHost />
      </div>
    </aside>

    <div class="main">
      <header class="topbar">
        <div class="topbar__lead">
          <!-- En movil los roles de campo no tienen barra inferior: este boton
               abre el menu lateral (la seccion activa y el historial). -->
          <button
            v-if="!isAdmin"
            type="button"
            class="nav-toggle"
            aria-label="Abrir menú"
            :aria-expanded="mobileNavOpen"
            @click="mobileNavOpen = !mobileNavOpen"
          >
            <Icon name="menu" :size="18" />
          </button>

          <div class="user">
            <span class="user__avatar">{{ initials }}</span>
          </div>
          <div class="topbar__hello">
            <p class="topbar__greet">{{ greeting }}, {{ firstName }}</p>
            <p class="topbar__sub">{{ roleLabel }} · {{ clockDate }}</p>
          </div>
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
        </p>

        <div class="topbar__tools">
          <div v-if="auth.roles.length > 1" class="roleswitch">
            <button
              type="button"
              class="tool tool--role"
              :aria-label="`Cambiar de rol (actual: ${roleLabel})`"
              :aria-expanded="roleMenuOpen"
              @click.stop="roleMenuOpen = !roleMenuOpen"
            >
              <Icon :name="roleIcon" :size="18" />
              <Icon name="chevron-down" :size="12" />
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

          <!-- Tema se gestiona desde el menú lateral unificado -->

        </div>
      </header>

      <h1 v-if="isAdmin" class="pagehead">{{ pageTitle }}</h1>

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

    <!-- Barra inferior flotante (movil, ADMIN): pildora oscura, el activo se expande. -->
    <nav v-if="isAdmin" class="dock" aria-label="Navegacion rapida">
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
      <button
        type="button"
        class="dock__item dock__item--more"
        aria-label="Menú"
        @click.stop="menuSheet = true"
      >
        <Icon name="menu" :size="20" />
      </button>
    </nav>
  </div>

  <BottomSheet v-if="isAdmin" v-model="menuSheet" title="Menú">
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
    <!-- Acciones de cuenta: en movil el admin no tiene barra lateral, asi que
         el cierre de sesion vive aqui, al final del menu. -->
    <section class="menugrp">
      <h3 class="menugrp__title">Cuenta</h3>
      <div class="menugrp__grid">
        <button
          type="button"
          class="menutile"
          @click="((diagOpen = true), (menuSheet = false))"
        >
          <span class="menutile__icon"><Icon name="bell" :size="20" /></span>
          <span class="menutile__label">Diagnóstico</span>
        </button>
        <button
          type="button"
          class="menutile"
          :disabled="loggingOut"
          @click="((menuSheet = false), logout())"
        >
          <span class="menutile__icon"><Icon name="logout" :size="20" /></span>
          <span class="menutile__label">{{ loggingOut ? 'Cerrando…' : 'Cerrar sesión' }}</span>
        </button>
      </div>
    </section>
  </BottomSheet>

  <AppUpdateGate />
  <NotificationPrompt />
  <WelcomeSlides v-if="showShell" />
  <PushDiagnostics v-if="auth.requiresAuth" v-model="diagOpen" />
</template>

<style scoped>
.shell {
  display: grid;
  grid-template-columns: 256px 1fr;
  min-height: 100vh;
  transition: grid-template-columns 0.18s ease;
}

.shell--collapsed {
  grid-template-columns: 72px 1fr;
}

.scrim {
  position: fixed;
  inset: 0;
  background: var(--overlay);
  z-index: 35;
}

/* ------------------------------ Sidebar ------------------------------ */

.side {
  background: var(--surface);
  border-right: 1px solid var(--border);
  padding: 1rem 0.8rem;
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
  gap: 0.6rem;
  padding: 0.15rem 0.2rem;
}

.side__mark {
  width: 36px;
  height: 36px;
  flex: none;
  border-radius: var(--radius-md);
  background: var(--surface-2);
  padding: 3px;
  object-fit: contain;
}

.side__brandtext {
  min-width: 0;
  flex: 1;
}

.side__name {
  font-weight: 800;
  font-size: 0.95rem;
  line-height: 1.2;
  letter-spacing: -0.02em;
}

.side__sub {
  font-size: 0.68rem;
  color: var(--muted);
}

.side__collapse {
  background: transparent;
  border: 0;
  border-radius: var(--radius-pill);
  color: var(--muted);
  cursor: pointer;
  width: 32px;
  height: 32px;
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
  gap: 0.15rem;
  flex: 1;
}

.nav__section {
  font-size: 0.64rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--muted);
  margin: 0.9rem 0 0.3rem;
  padding-left: 0.7rem;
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
  gap: 0.7rem;
  min-height: var(--tap);
  padding: 0.5rem 0.8rem;
  border-radius: var(--radius-pill);
  color: var(--text-2);
  font-size: 0.88rem;
  font-weight: 600;
  transition:
    background-color 0.15s ease,
    color 0.15s ease;
}

.nav__link:hover {
  background: var(--surface-2);
  color: var(--text);
  text-decoration: none;
}

.nav__link.nav__link--on {
  background: var(--ink);
  color: var(--on-ink);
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
  font-size: 0.8rem;
  font-weight: 700;
}

.who__role {
  font-size: 0.68rem;
  color: var(--muted);
}

.seed {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}

.seed__label {
  font-size: 0.64rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--muted);
}

.seed__note {
  font-size: 0.64rem;
  color: var(--muted);
  text-align: center;
}

.seed__select {
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--radius-pill);
  color: var(--text);
  font-size: 0.8rem;
  padding: 0.4rem 0.7rem;
  font-family: inherit;
}

/* ------------------------------- Usuario ------------------------------- */

.user {
  position: relative;
}

.user__button {
  display: grid;
  place-items: center;
  background: transparent;
  border: 0;
  padding: 0;
  cursor: pointer;
  border-radius: 50%;
  width: var(--tap);
  height: var(--tap);
}

.user__avatar {
  width: 44px;
  height: 44px;
  box-shadow: 0 0 0 3px var(--surface);
  flex: none;
  border-radius: 50%;
  background: var(--ink);
  color: var(--on-ink);
  display: grid;
  place-items: center;
  font-size: 0.82rem;
  font-weight: 800;
  letter-spacing: 0.02em;
}

.user__avatar--lg {
  width: 44px;
  height: 44px;
  font-size: 0.9rem;
}

.user__meta {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
}

.user__name {
  font-size: 0.9rem;
  font-weight: 700;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.user__role {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  font-size: 0.72rem;
  color: var(--muted);
}

.sidemenu__user {
  display: flex;
  flex-direction: column;
  gap: 0.8rem;
  padding: 0.7rem 0.7rem 0.65rem;
  border-radius: var(--radius-lg);
  background: var(--surface-2);
  border: 1px solid var(--border);
}

.sidemenu__user--collapsed {
  align-items: center;
  padding: 0.55rem 0.4rem;
  gap: 0.5rem;
}

.sidemenu__userhead {
  display: flex;
  align-items: center;
  gap: 0.65rem;
}

.sidemenu__avatar {
  width: 40px;
  height: 40px;
  border-radius: 50%;
  background: var(--ink);
  color: var(--on-ink);
  display: grid;
  place-items: center;
  font-size: 0.82rem;
  font-weight: 800;
  letter-spacing: 0.02em;
  flex: none;
  box-shadow: 0 0 0 2px var(--surface);
}

.sidemenu__userblock {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.55rem;
  flex: 1;
  min-width: 0;
}

.sidemenu__userdata {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  text-align: right;
  gap: 0.15rem;
  flex: 1;
  min-width: 0;
}

.sidemenu__username {
  font-size: 0.9rem;
  font-weight: 700;
  line-height: 1.15;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
}

.sidemenu__roleline {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 0.25rem;
  font-size: 0.72rem;
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
}

.sidemenu__roleswitch {
  flex: none;
}

.sidemenu__prefs {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
  padding-top: 0.65rem;
  border-top: 1px solid var(--border);
}

.sidemenu__label {
  font-size: 0.66rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.07em;
  color: var(--muted);
}

.sidemenu__actions {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}

.themepick {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 3px;
  padding: 3px;
  background: var(--surface-3);
  border-radius: var(--radius-pill);
}

.themepick--stack {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.themepick__opt {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.15rem;
  min-height: var(--tap);
  border: 0;
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text-2);
  font-family: inherit;
  font-size: 0.68rem;
  font-weight: 600;
  cursor: pointer;
}

.themepick__opt--on {
  background: var(--ink);
  color: var(--on-ink);
}

/* Selector de rol activo (modal de cuenta). */
.rolepick {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.rolepick__opt {
  display: flex;
  align-items: center;
  gap: 0.55rem;
  width: 100%;
  min-height: var(--tap);
  padding: 0 0.7rem;
  border: 0;
  border-radius: var(--radius);
  background: var(--surface-3);
  color: var(--text-2);
  font-family: inherit;
  font-size: 0.82rem;
  font-weight: 600;
  cursor: pointer;
  text-align: left;
}

.rolepick__opt--on {
  background: var(--ink);
  color: var(--on-ink);
}

.rolepick__opt span {
  flex: 1;
}

.rolepick__check {
  opacity: 0.9;
}

/* Selector de rol activo (barra superior). */
.roleswitch {
  position: relative;
}

.tool--role {
  width: auto;
  gap: 0.15rem;
  padding: 0 0.5rem;
}

.roleswitch__menu {
  position: absolute;
  top: calc(100% + 0.4rem);
  right: 0;
  min-width: 220px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  padding: 0.6rem;
  box-shadow: var(--shadow-pop);
  z-index: 50;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.roleswitch__menu--collapsed {
  right: auto;
  left: calc(100% + 0.4rem);
  top: 0;
}

.roleswitch__label {
  font-size: 0.66rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.07em;
  color: var(--muted);
  padding: 0 0.4rem 0.25rem;
}

.roleswitch__opt {
  display: flex;
  align-items: center;
  gap: 0.55rem;
  width: 100%;
  min-height: var(--tap);
  padding: 0 0.6rem;
  border: 0;
  border-radius: var(--radius);
  background: transparent;
  color: var(--text-2);
  font-family: inherit;
  font-size: 0.82rem;
  font-weight: 600;
  cursor: pointer;
  text-align: left;
}

.roleswitch__opt:hover {
  background: var(--surface-3);
}

.roleswitch__opt--on {
  color: var(--text);
}

.roleswitch__opt span {
  flex: 1;
}

.roleswitch__check {
  color: var(--ok, var(--text));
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
  padding: 0.7rem 1.25rem;
  padding-top: calc(0.7rem + var(--safe-top));
  background: color-mix(in srgb, var(--bg) 88%, transparent);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  position: sticky;
  top: 0;
  z-index: 20;
}

.topbar__lead {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  min-width: 0;
}

.topbar__mark,
.topbar__hello {
  display: none;
}

.topbar__greet {
  font-size: 1.05rem;
  font-weight: 800;
  letter-spacing: -0.02em;
  line-height: 1.2;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.topbar__sub {
  font-size: 0.74rem;
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.nav-toggle,
.tool {
  display: grid;
  place-items: center;
  width: var(--tap);
  height: var(--tap);
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 50%;
  color: var(--text);
  cursor: pointer;
  box-shadow: var(--shadow-soft);
}

.nav-toggle {
  display: none;
}

.pagehead {
  display: none;
}

.topbar__tools {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex: none;
}

.topbar__clock {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  font-size: 0.8rem;
  font-weight: 600;
  color: var(--text-2);
  font-variant-numeric: tabular-nums;
}

.topbar__date {
  color: var(--muted);
  font-weight: 500;
}

.topbar__scope {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-size: 0.76rem;
  color: var(--muted);
  flex-wrap: wrap;
  flex: 1;
  justify-content: flex-end;
}

.topbar__pill {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  background: var(--ink);
  border-radius: 999px;
  padding: 0.28rem 0.8rem;
  font-size: 0.74rem;
  font-weight: 700;
  color: var(--on-ink);
}

.topbar__pill--role {
  color: var(--accent-text);
  background: var(--accent-soft);
}

.topbar__meta {
  font-size: 0.74rem;
}

.topbar__dot {
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: var(--muted);
}

.main__filters {
  padding: 0.35rem 1.25rem 0;
}

.main__content {
  padding: 0.9rem 1.25rem 2rem;
  flex: 1;
}

.main__offline {
  margin-bottom: 0.75rem;
}

.main__refreshing {
  font-size: 0.72rem;
  color: var(--muted);
  text-align: right;
  margin-bottom: 0.35rem;
}

.main__error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
}

/* ------------------------ Barra inferior flotante ------------------------ */

.dock {
  display: none;
}

@media (max-width: 900px) {
  .shell,
  .shell--collapsed {
    grid-template-columns: 1fr;
  }

  .nav-toggle {
    display: grid;
  }

  .topbar {
    padding: 0.6rem 1rem;
    padding-top: calc(0.6rem + var(--safe-top));
    gap: 0.6rem;
  }

  .topbar__hello {
    display: block;
    min-width: 0;
  }

  .pagehead {
    display: block;
    padding: 0.4rem 1rem 0.2rem;
    font-size: 1.9rem;
    font-weight: 800;
    line-height: 1.12;
    letter-spacing: -0.03em;
    max-width: 14ch;
  }

  .topbar__clock,
  .topbar__scope {
    display: none;
  }

  .topbar__lead {
    flex: 1;
  }

  .main__filters {
    padding: 0.2rem 1rem 0;
  }

  .main__content {
    padding: 0.7rem 1rem calc(1.5rem + var(--safe-bottom));
  }

  .shell--bottomnav .main__content {
    padding-bottom: calc(
      var(--bottom-nav-h) + var(--bottom-nav-gap) * 2 + var(--safe-bottom) + 1rem
    );
  }

  .side {
    position: fixed;
    inset: 0 auto 0 0;
    width: min(300px, 86vw);
    z-index: 40;
    transform: translateX(-100%);
    transition: transform 0.22s ease;
    box-shadow: var(--shadow-pop);
    padding-top: calc(1rem + var(--safe-top));
    padding-bottom: calc(1rem + var(--safe-bottom));
  }

  .side--open {
    transform: translateX(0);
  }

  .side__collapse {
    display: none;
  }

  .dock {
    position: fixed;
    left: 50%;
    bottom: calc(var(--bottom-nav-gap) + var(--safe-bottom));
    transform: translateX(-50%);
    z-index: 30;
    display: flex;
    align-items: center;
    gap: 0.25rem;
    height: var(--bottom-nav-h);
    padding: 0 0.5rem;
    max-width: calc(100vw - 1.5rem);
    background: var(--ink);
    border-radius: var(--radius-pill);
    box-shadow: var(--shadow-nav);
  }

  .dock__item {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.5rem;
    height: 48px;
    min-width: 48px;
    padding: 0 0.8rem;
    border: 0;
    border-radius: var(--radius-pill);
    background: transparent;
    color: var(--on-ink-muted);
    font-family: inherit;
    font-size: 0.8rem;
    font-weight: 700;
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

  .dock__item--more {
    color: var(--on-ink);
  }
}

@media (min-width: 901px) {
  .topbar__tools {
    margin-left: 0.25rem;
  }
}

@media (prefers-reduced-motion: reduce) {
  .side,
  .dock__item {
    transition: none;
  }
}

.menusearch {
  width: 100%;
  margin-bottom: 1rem;
}

.menugrp__empty {
  color: var(--muted);
  text-align: center;
  padding: 1.5rem 0;
}

.menugrp {
  margin-bottom: 1.1rem;
}

.menugrp__title {
  margin: 0 0 0.5rem;
  font-size: 0.72rem;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--muted);
}

.menugrp__grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.5rem;
}

.menutile {
  display: grid;
  justify-items: center;
  gap: 0.4rem;
  padding: 0.8rem 0.3rem;
  border: 0;
  border-radius: var(--radius-md);
  background: var(--surface-2);
  color: var(--text);
  font-family: inherit;
  text-decoration: none;
  text-align: center;
  cursor: pointer;
}

.menutile:disabled {
  opacity: 0.6;
  cursor: default;
}

.menutile__icon {
  width: 2.6rem;
  height: 2.6rem;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background: var(--surface);
  color: var(--accent-text);
}

.menutile__label {
  font-size: 0.78rem;
  font-weight: 700;
  line-height: 1.15;
}

.menutile--on {
  background: var(--ink);
  color: var(--on-ink);
}

.menutile--on .menutile__icon {
  background: var(--accent);
  color: var(--on-accent);
}
</style>
