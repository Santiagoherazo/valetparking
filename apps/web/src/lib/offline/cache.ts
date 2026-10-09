/**
 * Snapshot persistido del dataset para el arranque y la operacion sin red.
 *
 * `stores/data.ts` guarda aqui una copia del dataset tras cada carga exitosa en
 * vivo. Si una carga falla por red, el store hidrata este snapshot y la app
 * sigue operando aunque el servidor no responda (Etapa 1). El snapshot es del
 * usuario que cerro la sesion: se borra junto con el resto de datos locales
 * cuando se cierra sesion.
 *
 * `cachedAt` acompania al snapshot para que la UI pueda decir "datos hasta
 * las 13:42" en lugar de un misterioso "hay datos".
 */

import { kvDel, kvGet, kvSet } from '@/lib/offline/db';
import { pendingCount } from '@/lib/offline/connectivity';
import type { DemoDataset } from '@/data/types';

const SNAPSHOT_KEY = 'dataset.cache';
const CACHED_AT_KEY = 'dataset.cachedAt';

export async function persistSnapshot(dataset: DemoDataset): Promise<void> {
  try {
    await kvSet(SNAPSHOT_KEY, dataset);
    await kvSet(CACHED_AT_KEY, Date.now());
  } catch {
    // Cachear es opcional: la app sigue en linea y una falla de IndexedDB
    // (cuota) no debe romper el ciclo de carga.
  }
}

/** Aplica el snapshot guardado al store y devuelve `true` si habia uno. */
export async function hydrateSnapshot(): Promise<boolean> {
  const snapshot = await kvGet<DemoDataset>(SNAPSHOT_KEY);
  if (!snapshot) return false;
  const [{ useDataStore }, { buildIndex }] = await Promise.all([
    import('@/stores/data'),
    import('@/lib/kpi-context'),
  ]);
  const store = useDataStore();
  store.dataset = snapshot;
  store.index = buildIndex(snapshot);
  store.cachedAt = (await kvGet<number>(CACHED_AT_KEY)) ?? Date.now();
  return true;
}

/** Cuanto hace que se guardo el snapshot; `0` si no existe. */
export async function cachedAt(): Promise<number> {
  return (await kvGet<number>(CACHED_AT_KEY)) ?? 0;
}

/**
 * Limpia todos los datos locales del usuario (snapshot, cola, cork, revisados).
 *
 * Al cerrar sesion: la cola, los numeros reservados y el idMap pertenecen a la
 * cuenta que se va, y el siguiente usuario no debe tropezarse con ellos ni
 * sincronizarlos.
 */
export async function clearUserData(): Promise<void> {
  await Promise.all([
    kvDel(SNAPSHOT_KEY),
    kvDel(CACHED_AT_KEY),
    kvDel('queue.meta'),
    kvDel('op.seq'),
    kvDel('cork.v2'),
    kvDel('sync.idmap'),
    kvDel('local.users'),
    kvDel('local.vehicles'),
    kvDel('roles.cache'),
  ]);
  pendingCount.value = 0;
}