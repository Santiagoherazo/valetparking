/**
 * Refresco en vivo del dataset en modo live.
 *
 * Sin esto los datos solo cambiaban al pulsar "Actualizar" o al completar una
 * operacion: dos personas trabajando sobre la misma sede no se enteraban de los
 * cambios de la otra hasta recargar a mano.
 *
 * Hay dos vias, y se complementan:
 *  - Realtime: una suscripcion a las tablas del dataset avisa en cuanto alguien
 *    escribe (otra cuenta, otra sede). El evento recarga en el momento, sin
 *    pasar por la huella: la huella es otra consulta contra una instancia que ya
 *    se queda corta, y el refresco no puede depender de que esa resuelva.
 *  - Sondeo de seguridad: cada 5 min se consulta la huella del dataset por si la
 *    suscripcion se cayo (red inestable, movil en segundo plano, etc.). Esa via
 *    solo recarga si la huella cambio, para no recargar por nada cada 5 min.
 *
 * El evento de una escritura propia no vuelve a recargar el dataset: esa
 * escritura ya lo recargo y `ownChangeCovered()` cubre la ventana en la que
 * llega su eco por Realtime.
 *
 * El ciclo se ata a la sesion: arrancar sin sesion haria consultas que fallan y
 * la suscripcion no tendria token; seguir despues de cerrar sesion dejaria datos
 * del usuario anterior en pantalla.
 */

import type { RealtimeChannel } from '@supabase/supabase-js';
import { supabase } from '@/lib/supabase';
import { useAuthStore } from '@/stores/auth';
import { useDataStore } from '@/stores/data';

/** Sondeo de seguridad: Realtime es la via principal. */
const POLL_INTERVAL_MS = 5 * 60_000;

/**
 * Dispersion del sondeo. Muchos dispositivos arrancan en la misma franja y, sin
 * jitter, sus intervalos quedan alineados y cada 5 min golpean la base a la vez.
 * Un margen aleatorio reparte esos picos.
 */
const POLL_JITTER_MS = 60_000;

/** Margen para no sondear justo al volver, si hace poco que se sondeo. */
const RESUME_THROTTLE_MS = 15_000;

/** Cuanto se espera tras recuperar la sesion antes de sondear. */
const SESSION_SETTLE_MS = 400;

/** Dispersion de ese primer sondeo, para no coincidir en un arranque masivo. */
const SESSION_SETTLE_JITTER_MS = 2_000;

/** Se agrupan rafagas de eventos de Realtime en una sola recarga. */
const REALTIME_DEBOUNCE_MS = 400;

/**
 * Tope para la consulta de huella del sondeo.
 *
 * Sin tope, una respuesta colgada deja `probing` activo y el refresco de fondo
 * se queda mudo hasta recargar la pagina.
 */
const PROBE_TIMEOUT_MS = 10_000;

/** Limita una promesa que pueda quedarse sin resolver. */
function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    work,
    new Promise<never>((_resolve, reject) => {
      setTimeout(() => reject(new Error('probe-timeout')), ms);
    }),
  ]);
}

/** Tablas a las que se suscribe Realtime (las que carga el dataset). */
const REALTIME_TABLES = [
  'roles',
  'branches',
  'users',
  'vehicles',
  'services',
  'service_rates',
  'coupons',
  'parking_spaces',
  'orders',
  'order_items',
  'order_status_history',
  'payments',
  'parking_operations',
  'service_assignments',
  'vehicle_inspections',
  'vehicle_inspection_photos',
  'damage_claims',
  'ratings',
  'shift_schedules',
  'tracking_events',
  'modules',
  'module_roles',
  'app_settings',
] as const;

export function startAutoRefresh(
  probe: () => Promise<boolean>,
  onLive: () => void,
  onPoll: () => void,
): () => void {
  let lastRun = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let settle: ReturnType<typeof setTimeout> | undefined;
  let debounce: ReturnType<typeof setTimeout> | undefined;
  let channel: RealtimeChannel | null = null;
  /** Evita solapar dos sondeos (Realtime, intervalo y visibilidad). */
  let probing = false;

  /**
   * Sondeo de seguridad: recarga solo si la huella del dataset cambio.
   *
   * Si la huella no llega (tope agotado, red caida, rol sin permiso) no hay
   * forma de saber si cambio: se recarga igual. Dejar la pantalla quieta porque
   * la comprobacion fallo es lo que obliga a recargar a mano.
   */
  async function maybeRefresh(): Promise<void> {
    if (!useAuthStore().isAuthenticated) return;
    if (probing) return;
    probing = true;
    lastRun = Date.now();
    let changed: boolean;
    try {
      changed = await withTimeout(probe(), PROBE_TIMEOUT_MS);
    } catch {
      changed = true;
    } finally {
      probing = false;
    }
    // Un dataset que nunca llego bien tambien se repara aqui: sin esto, el
    // error inicial solo se resolvia recargando la pagina a mano.
    if (changed || useDataStore().loadError !== null) onPoll();
  }

  /**
   * Refresco por evento en vivo: recarga directa, sin consultar la huella.
   *
   * El unico caso que se salta es el eco de una escritura propia, que ya dejo
   * el dataset al dia al terminar la operacion.
   */
  function liveRefresh(): void {
    if (!useAuthStore().isAuthenticated) return;
    lastRun = Date.now();
    if (useDataStore().ownChangeCovered()) return;
    onLive();
  }

  /** Agrupa una rafaga de eventos de Realtime en una sola recarga. */
  function scheduleLive(): void {
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(() => {
      debounce = undefined;
      liveRefresh();
    }, REALTIME_DEBOUNCE_MS);
  }

  function onVisibility(): void {
    if (document.visibilityState !== 'visible') return;
    // Al volver, `lastRun` sigue marcado por el temporizador de fondo: sin el
    // margen, cada cambio de app dispararia un sondeo de mas.
    if (Date.now() - lastRun < RESUME_THROTTLE_MS) return;
    void maybeRefresh();
  }

  /** Encadena el siguiente sondeo con un margen aleatorio (no `setInterval`). */
  function scheduleNext(): void {
    const delay = POLL_INTERVAL_MS + Math.floor((Math.random() * 2 - 1) * POLL_JITTER_MS);
    timer = setTimeout(() => {
      if (document.visibilityState === 'visible') void maybeRefresh();
      scheduleNext();
    }, delay);
  }

  function start(): void {
    if (timer) return;
    scheduleNext();
  }

  function stop(): void {
    if (!timer) return;
    clearTimeout(timer);
    timer = undefined;
  }

  function subscribeChannel(): void {
    const client = supabase;
    if (!client || channel) return;
    const ch = client.channel('dataset-changes');
    for (const table of REALTIME_TABLES) {
      ch.on('postgres_changes', { event: '*', schema: 'public', table }, scheduleLive);
    }
    ch.subscribe();
    channel = ch;
  }

  function unsubscribeChannel(): void {
    if (channel && supabase) supabase.removeChannel(channel);
    channel = null;
  }

  /**
   * Activa o desactiva el refresco segun haya sesion.
   *
   * Tras recuperar sesion se espera un momento antes de sondear: `auth.init()`
   * acaba de resolverla y sondear en el mismo tick se solaparia con la carga
   * inicial. La suscripcion se abre ya; su primer sondeo solo fija la linea base
   * y no recarga.
   */
  function sync(): void {
    if (settle) {
      clearTimeout(settle);
      settle = undefined;
    }
    if (!useAuthStore().isAuthenticated) {
      stop();
      unsubscribeChannel();
      return;
    }
    start();
    subscribeChannel();
    // La carga inicial no arranco antes de la sesion: es el momento.
    if (!useDataStore().isReady) void useDataStore().init();
    settle = setTimeout(() => {
      settle = undefined;
      void maybeRefresh();
    }, SESSION_SETTLE_MS + Math.floor(Math.random() * SESSION_SETTLE_JITTER_MS));
  }

  // El login y el logout ocurren en cualquier momento (no solo al arrancar), asi
  // que el refresco sigue a la sesion en lugar de arrancar siempre.
  let wasAuthenticated = useAuthStore().isAuthenticated;
  if (wasAuthenticated) {
    start();
    subscribeChannel();
  }

  const unsubscribeAuth = useAuthStore().$subscribe(() => {
    const authenticated = useAuthStore().isAuthenticated;
    if (authenticated === wasAuthenticated) return;
    wasAuthenticated = authenticated;
    sync();
  });

  document.addEventListener('visibilitychange', onVisibility);

  return () => {
    if (settle) clearTimeout(settle);
    if (debounce) clearTimeout(debounce);
    stop();
    unsubscribeChannel();
    unsubscribeAuth();
    document.removeEventListener('visibilitychange', onVisibility);
  };
}