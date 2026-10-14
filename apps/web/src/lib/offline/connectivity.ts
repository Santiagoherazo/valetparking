/**
 * Estado de conectividad reactivo y deteccion de fallos de red.
 *
 * `navigator.onLine` solo notifica cambios de interfaz; un fallo real de una
 * peticion (fetch que expira, socket suelto) no siempre lo refleja. Por eso la
 * senal suave (`navigator.onLine`) se complementa con los resultados reales:
 * el ultimo request salido bien o mal decide el estado, y el evento `online`
 * recupera el estado y dispara la sincronizacion de la cola.
 *
 * `isOffline` no distingue "sin red" de "servidor inalcanzable": al operador le
 * da igual cual de las dos sea, la app debe seguir trabajando igual.
 */

import { ref } from 'vue';

/** `true` cuando la app no puede llegar a Supabase. */
export const isOffline = ref(false);
/** Operaciones del outbox sin sincronizar todavia. */
export const pendingCount = ref(0);
/** Operaciones bloqueadas por conflicto de negocio (requieren atencion). */
export const blockedCount = ref(0);
/** Momento del ultimo cambio de estado. */
export const lastTransitionAt = ref(0);

export function markOnline(): void {
  if (isOffline.value) {
    isOffline.value = false;
    lastTransitionAt.value = Date.now();
  }
}

export function markOffline(): void {
  if (!isOffline.value) {
    isOffline.value = true;
    lastTransitionAt.value = Date.now();
  }
}

/** Decisión rapida sin esperar resultados de red (interfaz caida). */
export function likelyOffline(): boolean {
  return isOffline.value || navigator.onLine === false;
}

/**
 * Patrones de mensaje que delatan un fallo de transporte y no de negocio.
 *
 * A proposito NO incluye `TypeError`: `fetch` lanza `TypeError: Failed to fetch`
 * (cubierto por "Failed to fetch"), pero un `TypeError` de programacion
 * (`Cannot read properties of undefined`) tambien lo es. Clasificar todo
 * `TypeError` como fallo de red marcaria la app offline y encolaria la operacion,
 * ocultando el bug real bajo un reintento que nunca funcionara.
 */
const NETWORK_PATTERNS =
  /Failed to fetch|fetch failed|NetworkError|Load failed|Network request failed|network|socket|ECONN|ERR_|aborted|timed out|webSocket/i;

/**
 * Errores del SERVIDOR que se parecen a un fallo de red pero no lo son.
 *
 * El mas tramposo es `statement_timeout`: Postgres cancela la sentencia y el
 * mensaje dice "canceling statement due to statement timeout", con "timeout"
 * dentro. Tratarlo como fallo de red pondria la app en modo offline y saltaria
 * los reintentos de la carga inicial para un error que no tiene que ver con la
 * conexion.
 */
const SERVER_SENTINELS = /canceling statement|statement timeout|relation .* does not exist|could not/i;

/**
 * Clasifica un error de la capa de datos.
 *
 * Los errores de negocio/permisos de PostgREST traen `status`/`code` reales
 * (o al menos non-vacios); los de transporte pueden llegar con `code: ''` o
 * sin campos. Un fallo sin respuesta del servidor se reconoce por la ausencia
 * de esos campos mas el patrón del mensaje, o directamente porque el navegador
 * ya advierte que esta sin conexion.
 */
export function isNetworkFailure(error: unknown): boolean {
  if (typeof error === 'string') return NETWORK_PATTERNS.test(error);
  if (!error) return false;
  const candidate = error as {
    status?: number | string;
    code?: string | number;
    name?: string;
    message?: string;
  };
  // Un abort/timeout del propio `timedFetch` es transporte, aunque su mensaje
  // venga en castellano ("La petición tardó demasiado").
  if (candidate.name === 'TimeoutError' || candidate.name === 'AbortError') return true;
  const hasServerAnswer =
    (candidate.status !== undefined && candidate.status !== 0) ||
    (typeof candidate.code === 'string' && candidate.code.trim() !== '');
  if (hasServerAnswer) return false;
  const message = candidate.message ?? '';
  if (SERVER_SENTINELS.test(message)) return false;
  if (navigator.onLine === false) return true;
  return NETWORK_PATTERNS.test(message);
}