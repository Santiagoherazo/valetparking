import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router';
import { STAFF_ROLES, useAuthStore } from '@/stores/auth';
import { canAccessPath } from '@/lib/modules';

/**
 * Rutas de la app.
 *
 * `createWebHistory` exige que el servidor reescriba cualquier ruta desconocida
 * a `index.html`; en Docker lo hace la configuracion de nginx que acompaña al
 * build. Las rutas `meta.public` no exigen sesion (solo el login; las cuentas
 * las crea el administrador, no hay registro publico).
 */
const routes: RouteRecordRaw[] = [
  {
    path: '/login',
    name: 'login',
    component: () => import('@/views/LoginView.vue'),
    meta: { title: 'Iniciar sesión', public: true },
  },
  {
    path: '/',
    name: 'home',
    component: () => import('@/views/RoleHomeView.vue'),
    meta: { title: 'Inicio' },
  },
  {
    path: '/operacion',
    name: 'operations',
    component: () => import('@/views/OperationsView.vue'),
    meta: { title: 'Operación en vivo', adminOnly: true },
  },
  {
    path: '/ordenes',
    name: 'orders',
    component: () => import('@/views/OrdersView.vue'),
    meta: { title: 'Órdenes', adminOnly: true },
  },
  {
    path: '/kpis',
    name: 'kpis',
    component: () => import('@/views/KpiCatalogView.vue'),
    meta: { title: 'Catálogo de KPIs', adminOnly: true },
  },
  {
    path: '/espacios',
    name: 'spaces',
    component: () => import('@/views/SpacesView.vue'),
    meta: { title: 'Espacios', adminOnly: true },
  },
  {
    path: '/operar/recepcion',
    name: 'reception',
    component: () => import('@/views/roles/BancoWorkView.vue'),
    meta: { title: 'Recepción de vehículo', adminOnly: true },
  },
  {
    path: '/operar/ordenes',
    name: 'order-console',
    component: () => import('@/views/OrderConsoleView.vue'),
    meta: { title: 'Operar órdenes', adminOnly: true },
  },
  {
    path: '/operar/parqueo',
    name: 'parking-console',
    component: () => import('@/views/ParkingConsoleView.vue'),
    meta: { title: 'Operar parqueo', adminOnly: true },
  },
  {
    path: '/operar/pagos',
    name: 'payment-console',
    component: () => import('@/views/PaymentConsoleView.vue'),
    meta: { title: 'Operar pagos', adminOnly: true },
  },
  {
    path: '/operar/inspecciones',
    name: 'inspection-console',
    component: () => import('@/views/InspectionConsoleView.vue'),
    meta: { title: 'Operar inspecciones', adminOnly: true },
  },
  {
    path: '/operar/asignaciones',
    name: 'assignment-console',
    component: () => import('@/views/AssignmentConsoleView.vue'),
    meta: { title: 'Operar asignaciones', adminOnly: true },
  },
  {
    path: '/admin',
    name: 'admin',
    component: () => import('@/views/AdminView.vue'),
    meta: { title: 'Administración', adminOnly: true },
  },
  {
    path: '/desarrollo',
    name: 'developer',
    component: () => import('@/views/DeveloperView.vue'),
    meta: { title: 'Desarrollo', developerOnly: true },
  },
  {
    path: '/:pathMatch(.*)*',
    name: 'not-found',
    component: () => import('@/views/NotFoundView.vue'),
    meta: { title: 'Página no encontrada', public: true },
  },
];

export const router = createRouter({
  history: createWebHistory(),
  routes,
  scrollBehavior: () => ({ top: 0 }),
});

router.afterEach((to) => {
  const title = (to.meta.title as string | undefined) ?? '';
  document.title = title ? `${title} · ValetParking` : 'ValetParking';
});

router.beforeEach(async (to) => {
  const auth = useAuthStore();
  if (!auth.ready) await auth.init();

  // Modo demo: sin login; las rutas de auth redirigen al panel.
  if (!auth.requiresAuth) {
    return to.meta.public ? { path: '/' } : true;
  }

  if (to.meta.public) {
    return auth.isAuthenticated ? { path: '/' } : true;
  }

  if (!auth.isAuthenticated) {
    const redirect = to.fullPath || to.path;
    // Solo permitir rutas internas (no open redirect a dominios externos)
    const safeRedirect = (redirect.startsWith('/') && !redirect.startsWith('//')) ? redirect : '/';
    return { path: '/login', query: { redirect: safeRedirect } };
  }

  // Defensa en profundidad ademas del chequeo en `signIn`: una sesion ya
  // existente (restaurada de una version anterior, o perfil deshabilitado
  // despues del login) no accede al panel. `profile === null` durante un
  // fallo transitorio de red no cierra sesion para no perder el trabajo.
  //
  // Solo la fila de `users` puede condenar la cuenta: `status !== 'ACTIVE'` es
  // una afirmacion del servidor, igual que unos roles cargados y ninguno
  // operativo. Una lista de roles vacia, en cambio, es una carga parcial (fallo
  // de `my_roles` o del empotrado `roles`) y antes se traducia en
  // `signOut({ scope: 'global' })`: un fallo de lectura apagaba la sesion de
  // todos los equipos del usuario. Ahora se reintenta una vez y, si sigue sin
  // salir, se queda dentro con la pantalla de reintento.
  const profile = auth.profile;
  if (profile) {
    if (profile.roles.length === 0) {
      try {
        await auth.loadProfile();
      } catch {
        /* el reintento manual lo ofrece la pantalla de carga */
      }
    }
    const loaded = auth.profile;
    if (loaded && loaded.status !== 'ACTIVE') {
      await auth.signOut();
      auth.error = 'Tu cuenta está deshabilitada. Contacta al administrador.';
      return { path: '/login' };
    }
    const hasStaffRole = loaded?.roles.some((code) => STAFF_ROLES.includes(code)) ?? false;
    if (loaded && loaded.roles.length > 0 && !hasStaffRole) {
      await auth.signOut();
      auth.error = 'Tu cuenta no tiene funciones asignadas en la plataforma.';
      return { path: '/login' };
    }
  }

  // Las rutas del panel administrativo son solo para ADMIN (y el superusuario
  // de desarrollo, que ve lo mismo).
  if (to.meta.adminOnly && !['ADMIN', 'DEVELOPER'].includes(auth.role ?? '')) {
    return { path: '/' };
  }
  if (to.meta.developerOnly && auth.role !== 'DEVELOPER') {
    return { path: '/' };
  }

  if (!canAccessPath(to.path)) {
    return { path: '/' };
  }

  return true;
});