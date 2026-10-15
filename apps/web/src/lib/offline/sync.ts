/**
 * Sincronizacion del outbox contra Supabase.
 *
 * Aplica las operaciones en el orden en que se encolaron (los padres siempre
 * van antes que los hijos) y es idempotente: cada fila lleva su propio UUID de
 * cliente, asi que reinsertar la misma operacion tras un reinicio topa con el
 * unique de la PK y se da por sincronizada.
 *
 * Reconciliaciones (los constraints que antes solo veia el servidor):
 *  - placa de vehiculo ya existente: se busca la existente, se registra el
 *    idMap local->servidor y las ordenes/parqueos/inspecciones que la
 *    referenciaban se reescriben al id real.
 *  - "ya fue recibido" (unique de parking_operations.order_item_id), espacio
 *    ocupado, numero repetido: conflicto de negocio -> la operacion queda
 *    `blocked` con un mensaje claro y visible en la app.
 *
 * Las operaciones de media suben el blob primero y luego insertan su fila
 * (order_media / vehicle_inspection_photos) con la URL real.
 */

import { blobGet, blobDel, kvGet, kvSet, withKvLock } from '@/lib/offline/db';
import {
  likelyOffline,
  isNetworkFailure,
  markOffline,
  markOnline,
} from '@/lib/offline/connectivity';
import { ensureCork, orderNumberForNewOrder } from '@/lib/offline/cork';
import {
  listPending,
  removeOp,
  blockOp,
  deferOp,
  updateOpPayload,
  type PendingOp,
} from '@/lib/offline/queue';
import { removeLocalRow } from '@/lib/offline/local';
import { describeError, requireSupabase } from '@/lib/supabase';

const IDMAP_KEY = 'sync.idmap';

type IdMap = Record<string, string>;

async function loadIdMap(): Promise<IdMap> {
  return (await kvGet<IdMap>(IDMAP_KEY)) ?? {};
}

/** Reescribe las referencias que apuntan a un id local reencajado en uno real. */
function rewriteRefs(table: string, payload: Record<string, unknown>, idMap: IdMap): void {
  if (Object.keys(idMap).length === 0) return;
  const vehicleRef = table === 'orders' || table === 'vehicle_inspections' || table === 'parking_operations';
  const customerRef = table === 'orders' || table === 'vehicles';
  if (vehicleRef) {
    const vehicleId = payload.vehicle_id;
    if (typeof vehicleId === 'string' && idMap[vehicleId]) {
      payload.vehicle_id = idMap[vehicleId];
    }
  }
  if (customerRef) {
    const customerId = payload.customer_id;
    if (typeof customerId === 'string' && idMap[customerId]) {
      payload.customer_id = idMap[customerId];
    }
  }
}

/** El unique de la PK ya tenia la fila: la operacion ya se sincronizo antes. */
function isPrimaryKeyConflict(error: unknown): boolean {
  const details = String((error as { details?: string })?.details ?? '');
  const message = String((error as { message?: string })?.message ?? '');
  return /\(id\)=|\(id\).*already|Key \(id\)/i.test(details + message);
}

/** `true` si el fallo es el unique de una columna (no de la PK). */
function isUniqueConflict(error: unknown): boolean {
  return ((error as { code?: string })?.code ?? '') === '23505';
}

function conflictKey(error: unknown): string {
  return String((error as { details?: string })?.details ?? '');
}

/** Mensaje de negocio para los conflicts conocidos (igual que en el cliente). */
function conflictMessage(table: string, error: unknown): string {
  const key = conflictKey(error);
  if (table === 'parking_operations' && /order_item_id/.test(key)) {
    return 'Este vehículo ya fue recibido por otro usuario.';
  }
  if (table === 'parking_operations' && /parking_space_id/.test(key)) {
    return 'Ese espacio ya está ocupado por otro vehículo.';
  }
  if (table === 'orders' && /order_number/.test(key)) {
    return 'El número de orden ya se usó. Vuelve a reintentar la sincronización.';
  }
  if (table === 'order_items') return 'Ese servicio ya se registró en la orden.';
  return 'Conflicto al sincronizar: otra persona cambió estos datos en el mismo momento.';
}

/** Error que conviene aplazar (p.ej. FK que aun no llego) en vez de bloquear. */
function isDeferrable(error: unknown): boolean {
  // 23503 = clave foranea no existe. En un flush secuenciado no deberia pasar,
  // pero una operacion vieja puede referenciar un catalogo que se elimino.
  return ((error as { code?: string })?.code ?? '') === '23503';
}

/**
 * Fija el numero real (reserva si hace falta) para una orden provisional.
 * Devuelve `false` si no se logro un numero real: en ese caso el llamador debe
 * aplazar la operacion, porque una orden ya insertada no se renumera despues.
 */
async function renumberOrderPayload(payload: Record<string, unknown>): Promise<boolean> {
  let fresh = orderNumberForNewOrder();
  if (fresh.provisional) {
    // Reservar ahora (estamos online, es el momento) y reintentar el numero.
    await ensureCork();
    fresh = orderNumberForNewOrder();
  }
  payload.order_number = fresh.number;
  if (fresh.provisional) {
    payload.needsRenumber = true;
    return false;
  }
  delete payload.needsRenumber;
  return true;
}

/** Las filas que referencian un id local reconciliado pasan a usar el real. */
async function rememberMapped(op: PendingOp, realId: string): Promise<void> {
  await withKvLock(async () => {
    const map = await loadIdMap();
    map[String((op.payload as { id?: unknown }).id ?? '')] = realId;
    await kvSet(IDMAP_KEY, map);
  });
}

async function applyCreate(op: PendingOp): Promise<void> {
  const client = requireSupabase();
  const payload = { ...op.payload };
  const idMap = await loadIdMap();

  if (op.table === 'orders' && (payload as { needsRenumber?: boolean }).needsRenumber === true) {
    const gotReal = await renumberOrderPayload(payload as Record<string, unknown>);
    if (!gotReal) {
      // Sin numero real no se inserta: reintentar en el proximo flush evita
      // dejar un numero provisional fijo en una orden ya sincronizada.
      throw Object.assign(new Error('Reservando número de orden; se aplaza.'), { defer: true });
    }
    // El numero real debe quedar en la cola: si no, el reintento volveria a
    // partir del numero (provisional) original.
    await updateOpPayload(op.id, payload as Record<string, unknown>);
  }
  rewriteRefs(op.table, payload, idMap);

  const { error } = await client.from(op.table).insert(payload);

  if (error) {
    if (isPrimaryKeyConflict(error)) return; // ya entro antes: sincronizada
    if (isUniqueConflict(error)) {
      if (op.table === 'vehicles') {
        // Placa en duplicado: reconciliar con la existente en vez de fallar.
        const plate = String((payload as { plate?: unknown }).plate ?? '').toUpperCase();
        const { data: existing, error: fetchError } = await client
          .from('vehicles')
          .select('id')
          .eq('plate', plate)
          .maybeSingle();
        if (fetchError) throw fetchError as unknown;
        if (existing) {
          return await rememberMapped(op, (existing as { id: string }).id);
        }
      }
      if (op.table === 'customers') {
        // El mismo cliente nuevo se creo desde otro dispositivo: usar el real.
        const phone = String((payload as { phone?: unknown }).phone ?? '');
        const { data: existing, error: fetchError } = await client
          .from('customers')
          .select('id')
          .eq('phone', phone)
          .maybeSingle();
        if (fetchError) throw fetchError as unknown;
        if (existing) {
          return await rememberMapped(op, (existing as { id: string }).id);
        }
      }
      if (op.table === 'order_items' && /order_id|service_id|unique_service/i.test(conflictKey(error))) {
        // Mismo (orden, servicio) ya insertado: la respuesta se perdio en un
        // intento previo. Es un reintento, no un duplicado real de negocio.
        return;
      }
      if (op.table === 'orders' && /order_number/.test(conflictKey(error))) {
        // Otro dispositivo consumio ese numero: tomar el siguiente del cork y
        // reintentar en el proximo flush (la fila aun no existe, no es duplicado).
        // El numero nuevo se persiste en la cola: sin eso el reintento partiria
        // del numero original en conflicto y quedaria en bucle.
        await renumberOrderPayload(payload as Record<string, unknown>);
        await updateOpPayload(op.id, payload as Record<string, unknown>);
        throw Object.assign(new Error('Numero de orden ocupado; se asignara otro.'), {
          defer: true,
        });
      }
      throw Object.assign(new Error(conflictMessage(op.table, error)), { blocked: true });
    }
    if (isDeferrable(error)) throw Object.assign(error as Error, { defer: true });
    throw error as unknown;
  }
  markOnline();
}

async function applyUpdate(op: PendingOp): Promise<void> {
  if (!op.rowId) return;
  const { error } = await requireSupabase().from(op.table).update(op.payload).eq('id', op.rowId);
  if (error) {
    if (isDeferrable(error)) throw Object.assign(error as Error, { defer: true });
    throw error as unknown;
  }
  markOnline();
}

/**
 * Invoca un RPC encolado (p.ej. `refund_payment` tras un refill offline).
 * Los errores de negocio del RPC bloqueban la operacion con su mensaje; si el
 * RPC ya se aplico (respuesta perdida) la reconexion lo detecta como repetido
 * y se da por sincronizado en vez de bloquear.
 */
async function applyRpc(op: PendingOp): Promise<void> {
  const fnName = op.rpcName;
  if (!fnName) return;
  const { error } = await requireSupabase().rpc(fnName, op.payload as Record<string, unknown>);
  if (error) {
    if (isNetworkFailure(error)) throw Object.assign(error as Error, { defer: true });
    if (fnName === 'refund_payment' && /saldo reembolsable/i.test(String(error.message ?? ''))) {
      // El reembolso ya se aplico en un intento anterior (respuesta perdida).
      return;
    }
    throw Object.assign(new Error(String(error.message ?? 'El RPC no pudo ejecutarse')), {
      blocked: true,
    });
  }
  markOnline();
}

/** La fila `order_media` o `vehicle_inspection_photos` de una orden offline. */
async function applyMedia(op: PendingOp): Promise<void> {
  const client = requireSupabase();
  const mediaId = op.mediaId;
  if (!mediaId) return;
  const blob = await blobGet(mediaId);
  if (!blob) throw new Error('Se perdió el archivo de evidencia local.');

  const payload = op.payload as {
    order_id: string;
    inspection_id: string | null;
    kind: string;
    media_type: 'PHOTO' | 'VIDEO';
    description: string | null;
    filename: string;
    photo_type?: string;
  };

  const ext = (payload.filename.split('.').pop()?.toLowerCase() ?? '') || 'jpg';
  // Ruta determinista por el id de la operacion: un reintento reescribe el mismo
  // objeto en vez de dejar copias huerfanas en Storage. `upsert: true` lo permite.
  const token = op.id;
  // Las fotos de inspeccion viven en su propio bucket; la media de la orden en `media`.
  const bucket = op.table === 'vehicle_inspection_photos' ? 'inspection-photos' : 'media';
  const path =
    op.table === 'vehicle_inspection_photos'
      ? `${payload.inspection_id}/${payload.photo_type}-${token}.${ext}`
      : `${payload.order_id}/${String(payload.kind).toLowerCase()}/${token}.${ext}`;
  const contentType =
    payload.media_type === 'VIDEO'
      ? blob.type || `video/${ext === 'mp4' ? 'mp4' : 'quicktime'}`
      : blob.type || 'image/jpeg';

  const upload = await client.storage
    .from(bucket)
    .upload(path, new File([blob], payload.filename, { type: contentType }), {
      cacheControl: '31536000, immutable',
      upsert: true,
      contentType,
    });
  if (upload.error) {
    if (isNetworkFailure(upload.error)) throw Object.assign(upload.error as Error, { defer: true });
    throw Object.assign(new Error(upload.error.message), { blocked: true });
  }

  const url = client.storage.from(bucket).getPublicUrl(path).data.publicUrl;

  // El INSERT de la fila es idempotente: si ya existe (PK = op.id, respuesta
  // perdida en un intento anterior) se da por sincronizada en vez de bloquear.
  const insertRow = async (row: Record<string, unknown>): Promise<void> => {
    const { error } = await client.from(op.table).insert(row);
    if (error && !isPrimaryKeyConflict(error)) throw error as unknown;
  };

  if (op.table === 'vehicle_inspection_photos') {
    await insertRow({
      id: op.id,
      inspection_id: payload.inspection_id,
      photo_type: payload.photo_type ?? 'STANDARD',
      photo_url: url,
    });
  } else if (op.table === 'order_media') {
    await insertRow({
      id: op.id,
      order_id: payload.order_id,
      inspection_id: payload.inspection_id ?? null,
      kind: payload.kind,
      media_type: payload.media_type,
      storage_path: path,
      description: payload.description ?? null,
    });
  } else {
    await insertRow({ ...payload, id: op.id });
  }

  await blobDel(mediaId);
  markOnline();
}

async function applyOp(op: PendingOp): Promise<void> {
  switch (op.kind) {
    case 'CREATE':
      return applyCreate(op);
    case 'UPDATE':
      return applyUpdate(op);
    case 'MEDIA':
      return applyMedia(op);
    case 'RPC':
      return applyRpc(op);
  }
}

/** Refresca el dataset tras sincronizar (import dinamico: evita ciclos). */
async function refreshAfterSync(): Promise<void> {
  const { useDataStore } = await import('@/stores/data');
  try {
    await useDataStore().reload({ freshAfter: true });
  } catch {
    // El refresco no debe romper el sync; el siguiente ciclo lo alcanza.
  }
}

let flushing = false;

/**
 * Vacia la cola de operaciones pendientes.
 *
 * Guardea contra ejecuciones solapadas, corta si la red cae en medio (deja el
 * resto para el proximo `online` / reintento) y bloquea (no reintenta solos) los
 * conflictos de negocio con mensaje claro.
 */
export async function flushQueue(): Promise<void> {
  if (flushing) return;
  if (likelyOffline()) return;
  flushing = true;
  let moved = false;
  try {
    const ops = await listPending();
    if (ops.length === 0) return;
    for (const op of ops) {
      if (likelyOffline()) break;
      if (op.blocked) continue;
      try {
        await applyOp(op);
        await removeOp(op.id);
        // La fila del espejo local dejo de ser necesaria: ya existe remota.
        if (op.kind === 'CREATE' && (op.table === 'customers' || op.table === 'vehicles')) {
          await removeLocalRow(op.table, op.id);
        }
        moved = true;
      } catch (error) {
        if ((error as { defer?: boolean }).defer) {
          // Aplazar es transitorio (sin red, numero por reservar, FK que aun no
          // existe). Tras varios intentos se bloquea para que el aviso sea
          // visible en vez de reintentar en silencio para siempre.
          await deferOp(op.id, (error as Error).message || 'La operacion no pudo completarse.');
          continue;
        }
        if (isNetworkFailure(error)) {
          markOffline();
          break;
        }
        if ((error as { blocked?: boolean }).blocked) {
          await blockOp(op.id, (error as Error).message);
          moved = true; // avanzo el cuadro de conflicto
          continue;
        }
        await blockOp(op.id, describeError(error));
        moved = true;
      }
    }
  } finally {
    flushing = false;
  }
  if (moved) await refreshAfterSync();
}

export { markOnline };