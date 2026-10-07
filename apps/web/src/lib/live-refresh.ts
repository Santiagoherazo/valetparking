/**
 * Refresco en vivo del dataset en modo live.
 *
 * Sin esto los datos solo cambiaban al pulsar "Actualizar" o al completar una
 * operacion: dos personas trabajando sobre la misma sede no se enteraban de los
 * cambios de la otra hasta recargar a mano.
 *
 * Hay dos vias, y se complementan:
 *  - Realtime: una suscripcion a las tablas del dataset avisa en cuanto alguien
 *    escribe (otra cuenta, otra sede), asi que el refresco llega en ~1 s.
 *  - Sondeo de seguridad: cada 5 min se consulta la huella del dataset por si la
 *    suscripcion se cayo (red inestable, movil en segundo plano, etc.).
 *
 * En ambos casos se recarga de verdad solo si el dataset cambio: la suscripcion
 * y el sondeo disparan `probe`, una sola consulta barata que compara la huella.
 * Asi una escritura propia no provoca una segunda recarga de lo que ya esta en
 * pantalla.
 *
 * El ciclo se ata a la sesion: arrancar sin sesion haria consultas que fallan y
 * la suscripcion no tendria token; seguir despues de cerrar sesion dejaria datos
 * del usuario anterior en pantalla.
 */

import type { RealtimeChannel } from '@supabase/supabase-js';
import { supabase } from '@/lib/supabase';
import { useAuthStore } from '@/stores/auth';

/** Sondeo de seguridad: Realtime es la via principal. */
const POLL_INTERVAL_MS = 5 * 60_000;

/** Margen para no sondear justo al volver, si hace poco que se sondeo. */
const RESUME_THROTTLE_MS = 15_000;

/** Cuanto se espera tras recuperar la sesion antes de sondear. */
const SESSION_SETTLE_MS = 400;

/** Se agrupan rafagas de eventos de Realtime en un solo sondeo. */
const REALTIME_DEBOUNCE_MS = 400;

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
] as const;

export function startAutoRefresh(
  probe: () => Promise<boolean>,
  onRefresh: () => void,
): () => void {
  let lastRun = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  let settle: ReturnType<typeof setTimeout> | undefined;
  let debounce: ReturnType<typeof setTimeout> | undefined;
  let channel: RealtimeChannel | null = null;
  /** Evita solapar dos sondeos (Realtime, intervalo y visibilidad). */
  let probing = false;

  /**
   * Sondea la base y solo recarga si el dataset cambio.
   *
   * `probe` es una sola consulta barata que compara la huella del dataset; si
   * falla no se recarga, porque no hay indicio de que algo haya cambiado.
   */
  async function maybeRefresh(): Promise<void> {
    if (!useAuthStore().isAuthenticated) return;
    if (probing) return;
    probing = true;
    lastRun = Date.now();
    try {
      if (await probe()) onRefresh();
    } catch {
      // Sondeo fallido: mejor no recargar que hacer curro por nada.
    } finally {
      probing = false;
    }
  }

  /** Agrupa una rafaga de eventos de Realtime en un único sondeo. */
  function scheduleProbe(): void {
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(() => {
      debounce = undefined;
      void maybeRefresh();
    }, REALTIME_DEBOUNCE_MS);
  }

  function onVisibility(): void {
    if (document.visibilityState !== 'visible') return;
    // Al volver, `lastRun` sigue marcado por el temporizador de fondo: sin el
    // margen, cada cambio de app dispararia un sondeo de mas.
    if (Date.now() - lastRun < RESUME_THROTTLE_MS) return;
    void maybeRefresh();
  }

  function start(): void {
    if (timer) return;
    timer = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      void maybeRefresh();
    }, POLL_INTERVAL_MS);
  }

  function stop(): void {
    if (!timer) return;
    clearInterval(timer);
    timer = undefined;
  }

  function subscribeChannel(): void {
    const client = supabase;
    if (!client || channel) return;
    const ch = client.channel('dataset-changes');
    for (const table of REALTIME_TABLES) {
      ch.on('postgres_changes', { event: '*', schema: 'public', table }, scheduleProbe);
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
    settle = setTimeout(() => {
      settle = undefined;
      void maybeRefresh();
    }, SESSION_SETTLE_MS);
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