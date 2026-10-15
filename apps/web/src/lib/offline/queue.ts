/**
 * Outbox de operaciones pendientes de sincronizar.
 *
 * Cada operacion es una fila con la informacion necesaria para reejecutarla
 * contra Supabase y, en el caso de media, una referencia al blob guardado en el
 * almacen `blobs`. El sync las aplica en el orden en que se encolaron
 * (`seq`): dentro de un mismo flujo la vista siempre encola primero al padre
 * (vehiculo -> orden -> items -> inspeccion -> media), asi que el orden de
 * insercion ya respeta las dependencias de clave foranea.
 *
 * La cola vive en una sola clave de `kv` (lista completa): con cortes de
 * minutos son pocas operaciones y un put compacto es mas simple y transaccional
 * que un store con indices.
 */

import { kvGet, kvSet, withKvLock } from '@/lib/offline/db';
import { blockedCount, pendingCount } from '@/lib/offline/connectivity';

export type PendingOpKind = 'CREATE' | 'UPDATE' | 'MEDIA' | 'RPC';

export interface PendingOp {
  /** UUID de la operacion; para los INSERT es tambien el id de la fila. */
  id: string;
  kind: PendingOpKind;
  /** Tabla destino (CREATE/UPDATE/MEDIA). Los RPC no usan tabla. */
  table: string;
  /** Fila para INSERT o patch para UPDATE (siempre snake_case). */
  payload: Record<string, unknown>;
  /** id de la fila que actualiza (solo UPDATE). */
  rowId?: string;
  /** Clave del blob en `blobs` para las operaciones de media. */
  mediaId?: string;
  /** Nombre del RPC a invocar (solo kind='RPC'). */
  rpcName?: string;
  /** `true` si la orden entro con numero provisional y hay que renumerala al sincronizar. */
  needsRenumber?: boolean;
  createdAt: string;
  /** Orden global de encolado (monotono, persiste entre sesiones). */
  seq: number;
  /** Aplazamientos acumulados (sin red, numero por reservar, FK pendiente). */
  tries?: number;
  /** `BLOCKED` = conflicto de negocio; queda visible hasta resolver/manual. */
  blocked?: string;
}

/** Aplazamientos tolerados antes de bloquear una operacion (evita reintento infinito). */
export const MAX_DEFER_TRIES = 8;

const QUEUE_KEY = 'queue.meta';
const SEQ_KEY = 'op.seq';

/** Siguiente `seq` monotono (sobrevive a reinicios del dispositivo). */
async function nextSeq(): Promise<number> {
  const current = (await kvGet<number>(SEQ_KEY)) ?? 0;
  const next = current + 1;
  await kvSet(SEQ_KEY, next);
  return next;
}

async function readAll(): Promise<PendingOp[]> {
  const rows = await kvGet<PendingOp[]>(QUEUE_KEY);
  return rows ?? [];
}

async function syncRefs(): Promise<void> {
  const rows = await readAll();
  pendingCount.value = rows.length;
  blockedCount.value = rows.filter((r) => Boolean(r.blocked)).length;
}

export async function listPending(): Promise<PendingOp[]> {
  const rows = await readAll();
  pendingCount.value = rows.length;
  blockedCount.value = rows.filter((r) => Boolean(r.blocked)).length;
  return rows;
}

export async function enqueue(op: Omit<PendingOp, 'seq'>): Promise<void> {
  // La recepcion sube la evidencia con hasta 3 `enqueue` en paralelo: sin el
  // candado cada uno relee la lista y la ultima escritura borra las demas.
  await withKvLock(async () => {
    const rows = await readAll();
    const seq = await nextSeq();
    const row: PendingOp = { ...op, seq };
    const next = [...rows, row].sort((a, b) => a.seq - b.seq);
    await kvSet(QUEUE_KEY, next);
    pendingCount.value = next.length;
  });
}

export async function removeOp(id: string): Promise<void> {
  await withKvLock(async () => {
    const next = (await readAll()).filter((op) => op.id !== id);
    await kvSet(QUEUE_KEY, next);
    await syncRefs();
  });
}

export async function blockOp(id: string, reason: string): Promise<void> {
  await withKvLock(async () => {
    const next = (await readAll()).map((op) => (op.id === id ? { ...op, blocked: reason } : op));
    await kvSet(QUEUE_KEY, next);
    blockedCount.value = next.filter((r) => Boolean(r.blocked)).length;
  });
}

/**
 * Actualiza el payload persistido de una operacion (p. ej. el numero de orden
 * reasignado tras un conflicto o una reconciliacion). Sin esto los ajustes que
 * el sync hace sobre su copia en memoria se perderian al reintentar.
 */
export async function updateOpPayload(id: string, payload: Record<string, unknown>): Promise<void> {
  await withKvLock(async () => {
    const next = (await readAll()).map((op) => (op.id === id ? { ...op, payload } : op));
    await kvSet(QUEUE_KEY, next);
  });
}

/**
 * Registra un aplazamiento. Al superar `MAX_DEFER_TRIES` la operacion se
 * bloquea con `reason` para dejar de reintentar en silencio y hacerse visible.
 */
export async function deferOp(id: string, reason: string): Promise<void> {
  await withKvLock(async () => {
    const next = await readAll();
    const row = next.find((r) => r.id === id);
    if (!row) return;
    const tries = (row.tries ?? 0) + 1;
    row.tries = tries;
    if (tries >= MAX_DEFER_TRIES) row.blocked = reason;
    await kvSet(QUEUE_KEY, next);
    blockedCount.value = next.filter((r) => Boolean(r.blocked)).length;
  });
}

export async function listBlocked(): Promise<PendingOp[]> {
  return (await readAll()).filter((op) => Boolean(op.blocked));
}

export async function listActive(): Promise<PendingOp[]> {
  return (await readAll()).filter((op) => !op.blocked);
}

/** Media pendiente (no sincronizada) de una orden, para mostrar offline. */
export async function pendingMediaForOrder(orderId: string): Promise<PendingOp[]> {
  return (await readAll()).filter(
    (op) => op.kind === 'MEDIA' && (op.payload.order_id as string | undefined) === orderId,
  );
}