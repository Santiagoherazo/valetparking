/**
 * Fachada de la capa offline para el resto de la app.
 *
 * `data/operations.ts` usa estos helpers para decidir si una escritura va
 * remota o a la cola; `stores/data.ts` los usa para el cache de lecturas y el
 * estado de conectividad; `main.ts` arranca el motor de sync.
 */

export { isOffline, pendingCount, blockedCount, isNetworkFailure, likelyOffline, markOffline, markOnline } from '@/lib/offline/connectivity';
export { enqueue, listPending, listBlocked, pendingMediaForOrder } from '@/lib/offline/queue';
export { flushQueue } from '@/lib/offline/sync';
export { ensureCork, orderNumberForNewOrder } from '@/lib/offline/cork';
export { kvGet, kvSet, kvDel, blobPut, blobGet } from '@/lib/offline/db';
export { persistSnapshot, hydrateSnapshot, cachedAt, clearUserData } from '@/lib/offline/cache';
export { addLocalCustomer, addLocalVehicle, listLocalCustomers, listLocalVehicles, removeLocalRow } from '@/lib/offline/local';
export type { PendingOp } from '@/lib/offline/queue';