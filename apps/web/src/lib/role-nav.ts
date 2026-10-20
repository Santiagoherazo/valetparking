/**
 * Secciones de trabajo de cada rol de campo. Cada una es un destino de la barra
 * inferior (no una pestana dentro de la pagina): al tocarla la vista carga de
 * inmediato. La seccion activa viaja en `?v=` para poder compartirla y para que
 * "atras" funcione.
 */

import { computed, reactive } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { IconName } from '@/components/Icon.vue';

export interface RoleSection {
  id: string;
  label: string;
  icon: IconName;
}

export const ROLE_SECTIONS: Record<string, RoleSection[]> = {
  BANCO: [
    { id: 'ingresos', label: 'Ingresos', icon: 'inbox' },
    { id: 'operacion', label: 'Operación', icon: 'warehouse' },
    { id: 'entregas', label: 'Entregas', icon: 'circle-dollar' },
    { id: 'historial', label: 'Historial', icon: 'clock' },
  ],
  VALET: [
    { id: 'keys', label: 'Llaves', icon: 'key' },
    { id: 'moving', label: 'En camino', icon: 'car' },
    { id: 'deliveries', label: 'Entregas', icon: 'circle-dollar' },
    { id: 'pickups', label: 'Retiros', icon: 'send' },
    { id: 'history', label: 'Historial', icon: 'clock' },
  ],
  KEY: [
    { id: 'patio', label: 'Patio', icon: 'parking' },
    { id: 'history', label: 'Historial', icon: 'clock' },
  ],
};

/** Conteos por seccion que publica cada vista y pinta la barra inferior. */
export const sectionCounts = reactive<Record<string, number>>({});

/** Seccion activa enlazada a `?v=`; escribirla navega (replace) sin recargar. */
export function useSection<T extends string>(ids: readonly T[], fallback: T) {
  const route = useRoute();
  const router = useRouter();
  return computed<T>({
    get: () => {
      const v = route.query.v;
      return typeof v === 'string' && (ids as readonly string[]).includes(v) ? (v as T) : fallback;
    },
    set: (value) => {
      void router.replace({ path: route.path, query: { ...route.query, v: value } });
    },
  });
}
