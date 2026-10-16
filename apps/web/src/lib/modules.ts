/**
 * Registro de modulos y su visibilidad.
 *
 * El catalogo real (que modulos existen, si estan activos y que roles los ven)
 * vive en la base y llega por el dataset (`dataset.modules`). Aqui solo se mapea
 * "ruta -> modulo" para que el guard del router y el menu sepan que exigir.
 *
 * Reglas:
 *   * `DEVELOPER` siempre ve todo (sin restricciones).
 *   * Un modulo se ve si esta activo y el rol activo esta en su lista de roles.
 *   * Si el modulo no esta en el dataset (despliegue viejo o carga en curso) se
 *     asume visible (fail-open) para no dejar a nadie fuera.
 */

import type { DemoModule } from '@/data/types';
import { useAuthStore } from '@/stores/auth';
import { useDataStore } from '@/stores/data';

/** Modulo de cada pestana del panel de administracion. */
export const ADMIN_TAB_MODULES: Record<string, string> = {
  sedes: 'admin.branches',
  stations: 'admin.stations',
  parking: 'admin.parking',
  shifts: 'admin.shifts',
  cronograma: 'admin.schedule',
  novedades: 'admin.incidents',
  services: 'admin.services',
  users: 'admin.users',
};

/** Modulo de cada pestana del panel de desarrollo. */
export const DEV_TAB_MODULES: Record<string, string> = {
  modules: 'modules',
  audit: 'audit',
};

/** Ruta -> modulos que la habilitan (basta con que uno sea visible). */
const ROUTE_MODULES: Record<string, string[]> = {
  '/operacion': ['live'],
  '/ordenes': ['history'],
  '/kpis': ['kpis'],
  '/espacios': ['spaces'],
  '/operar/recepcion': ['orders'],
  '/operar/ordenes': ['orders'],
  '/operar/parqueo': ['parking'],
  '/operar/pagos': ['payments'],
  '/operar/inspecciones': ['inspections'],
  '/operar/asignaciones': ['assignments'],
  '/admin': Object.values(ADMIN_TAB_MODULES),
  '/desarrollo': Object.values(DEV_TAB_MODULES),
};

export function isDeveloper(): boolean {
  return useAuthStore().role === 'DEVELOPER';
}

/** Indice key -> modulo del dataset actual. */
export function modulesByKey(): Map<string, DemoModule> {
  const store = useDataStore();
  const mods = store.dataset.modules ?? [];
  const map = new Map<string, DemoModule>();
  for (const mod of mods) {
    map.set(mod.key, mod);
  }
  return map;
}

/** El rol activo ve el modulo indicado (DEVELOPER siempre). */
export function isModuleVisible(key: string): boolean {
  if (isDeveloper()) return true;
  const role = useAuthStore().role;
  const mod = modulesByKey().get(key);
  if (!mod) return true;
  if (!mod.isActive) return false;
  return role !== null && mod.roles.includes(role);
}

/** Modulos que habilitan una ruta; `null` si la ruta no esta condicionada. */
export function modulesForPath(path: string): string[] | null {
  return ROUTE_MODULES[path] ?? null;
}

/** El rol actual puede entrar a la ruta indicada. */
export function canAccessPath(path: string): boolean {
  const required = ROUTE_MODULES[path];
  if (!required) return true;
  return required.some(isModuleVisible);
}
