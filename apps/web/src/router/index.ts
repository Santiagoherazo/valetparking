import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router';
import { useAuthStore } from '@/stores/auth';

/**
 * Rutas de la app.
 *
 * `createWebHistory` exige que el servidor reescriba cualquier ruta desconocida
 * a `index.html`; en Docker lo hace la configuracion de nginx que acompaña al
 * build. Las rutas `meta.public` no exigen sesion (login/registro).
 */
const routes: RouteRecordRaw[] = [
  {
    path: '/login',
    name: 'login',
    component: () => import('@/views/LoginView.vue'),
    meta: { title: 'Iniciar sesion', public: true },
  },
  {
    path: '/register',
    name: 'register',
    component: () => import('@/views/RegisterView.vue'),
    meta: { title: 'Crear cuenta', public: true },
  },
  {
    path: '/',
    name: 'dashboard',
    component: () => import('@/views/DashboardView.vue'),
    meta: { title: 'Resumen' },
  },
  {
    path: '/operacion',
    name: 'operations',
    component: () => import('@/views/OperationsView.vue'),
    meta: { title: 'Operacion en vivo' },
  },
  {
    path: '/ordenes',
    name: 'orders',
    component: () => import('@/views/OrdersView.vue'),
    meta: { title: 'Ordenes' },
  },
  {
    path: '/kpis',
    name: 'kpis',
    component: () => import('@/views/KpiCatalogView.vue'),
    meta: { title: 'Catalogo de KPIs' },
  },
  {
    path: '/espacios',
    name: 'spaces',
    component: () => import('@/views/SpacesView.vue'),
    meta: { title: 'Espacios' },
  },
  {
    path: '/operar/ordenes',
    name: 'order-console',
    component: () => import('@/views/OrderConsoleView.vue'),
    meta: { title: 'Operar ordenes' },
  },
  {
    path: '/operar/parqueo',
    name: 'parking-console',
    component: () => import('@/views/ParkingConsoleView.vue'),
    meta: { title: 'Operar parqueo' },
  },
  {
    path: '/operar/pagos',
    name: 'payment-console',
    component: () => import('@/views/PaymentConsoleView.vue'),
    meta: { title: 'Operar pagos' },
  },
  {
    path: '/operar/inspecciones',
    name: 'inspection-console',
    component: () => import('@/views/InspectionConsoleView.vue'),
    meta: { title: 'Operar inspecciones' },
  },
  {
    path: '/operar/asignaciones',
    name: 'assignment-console',
    component: () => import('@/views/AssignmentConsoleView.vue'),
    meta: { title: 'Operar asignaciones' },
  },
  { path: '/:pathMatch(.*)*', redirect: '/' },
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
    return { path: '/login', query: { redirect: to.fullPath } };
  }
  return true;
});