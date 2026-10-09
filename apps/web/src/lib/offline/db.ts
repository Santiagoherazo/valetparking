/**
 * Almacenamiento local de la capa offline (IndexedDB).
 *
 * Tres almacenes:
 *  - `kv`: clave/valor general (copia del dataset, perfil, cork de numeracion,
 *    idMap de reconciliacion, contador de secuencia de la cola).
 *  - `queue`: outbox de operaciones pendientes de sincronizar.
 *  - `blobs`: evidencia guardada sin red (fotos ya comprimidas o videos crudos).
 *
 * Version 1. Si cambia el esquema, aumentar `DB_VERSION` y migrar en
 * `onupgradeneeded` (nunca borrar en produccion).
 */

const DB_NAME = 'valetparking-offline';
const DB_VERSION = 1;
const KV = 'kv';
const QUEUE = 'queue';
const BLOBS = 'blobs';

let dbPromise: Promise<IDBDatabase> | null = null;

/**
 * IndexedDB solo existe en navegadores (y en WKWebView de Capacitor). En otros
 * entornos (validaciones en Node, SSR) toda la capa offline es un no-op: ni
 * lanza ni intenta abrir la base, porque problemas de aqui no deben romper el
 * ciclo de carga que los validadores ejercitan.
 */
function idbUnavailable(): boolean {
  return typeof indexedDB === 'undefined';
}

function requestTo<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB error'));
  });
}

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(KV)) db.createObjectStore(KV);
        if (!db.objectStoreNames.contains(QUEUE)) {
          const q = db.createObjectStore(QUEUE, { keyPath: 'id' });
          q.createIndex('seq', 'seq', { unique: true });
        }
        if (!db.objectStoreNames.contains(BLOBS)) db.createObjectStore(BLOBS);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
    });
  }
  return dbPromise;
}

async function withStorePromise(): Promise<IDBDatabase> {
  if (idbUnavailable()) throw new Error('IndexedDB no esta disponible en este entorno');
  return openDb();
}

async function withStore<T>(
  name: string,
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await withStorePromise();
  return new Promise<T>((resolve, reject) => {
    const txn = db.transaction(name, mode);
    let done: T;
    const req = fn(txn.objectStore(name));
    requestTo(req).then(
      (result) => {
        done = result;
      },
      (error) => {
        txn.abort();
        reject(error);
      },
    );
    txn.oncomplete = () => resolve(done);
    txn.onerror = () => reject(txn.error ?? new Error('transaccion fallida'));
    txn.onabort = () => reject(txn.error ?? new Error('transaccion abortada'));
  });
}

/* ------------------------------- Clave/valor ------------------------------ */

export function kvGet<T>(key: string): Promise<T | undefined> {
  if (idbUnavailable()) return Promise.resolve(undefined);
  return withStore(KV, 'readonly', (s) => s.get(key));
}

export function kvSet(key: string, value: unknown): Promise<void> {
  if (idbUnavailable()) return Promise.resolve(undefined);
  return withStore(KV, 'readwrite', (s) => s.put(value, key)).then(() => undefined);
}

export function kvDel(key: string): Promise<void> {
  if (idbUnavailable()) return Promise.resolve(undefined);
  return withStore(KV, 'readwrite', (s) => s.delete(key)).then(() => undefined);
}

/* --------------------------------- Blobs ---------------------------------- */

export function blobPut(key: string, blob: Blob): Promise<void> {
  if (idbUnavailable()) return Promise.resolve(undefined);
  return withStore(BLOBS, 'readwrite', (s) => s.put(blob, key)).then(() => undefined);
}

export function blobGet(key: string): Promise<Blob | undefined> {
  if (idbUnavailable()) return Promise.resolve(undefined);
  return withStore(BLOBS, 'readonly', (s) => s.get(key));
}

export function blobDel(key: string): Promise<void> {
  if (idbUnavailable()) return Promise.resolve(undefined);
  return withStore(BLOBS, 'readwrite', (s) => s.delete(key)).then(() => undefined);
}