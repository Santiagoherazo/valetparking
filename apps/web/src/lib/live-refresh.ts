/**
 * Refresco periodico del dataset en modo live.
 *
 * Sin esto los datos solo cambiaban al pulsar "Actualizar" o al completar una
 * operacion: dos personas trabajando sobre la misma sede no se enteraban de los
 * cambios de la otra hasta recargar a mano.
 *
 * Se refresca al volver a foreground (el caso habitual en movil: cambiar de app)
 * y de forma periodica mientras la pestana esta visible. Nunca con la app en
 * segundo plano, que es cuando mas bateria y datos moviles gasta y donde la
 * respuesta no le sirve de nada a nadie.
 *
 * Antes de recargar las 19 tablas se sondea la base (`probe`): una sola consulta
 * que devuelve una huella por tabla. Solo si esa huella cambio respecto a la
 * anterior se recarga el dataset completo. Sin cambios remotos, el polling no
 * gasta mas que esa consulta.
 *
 * El ciclo se ata a la sesion: arrancar sin sesion haria 17 consultas que
 * fallan, y seguir despues de cerrar sesion recargaria datos del usuario
 * anterior.
 */

import { useAuthStore } from '@/stores/auth';

/** Cada cuanto se recarga el dataset con la app visible. */
const POLL_INTERVAL_MS = 60_000;

/** Margen para no recargar justo al volver, si hace poco que se recargo. */
const RESUME_THROTTLE_MS = 15_000;

/** Cuanto se espera tras recuperar la sesion antes de traer los datos. */
const SESSION_SETTLE_MS = 400;

export function startAutoRefresh(
  probe: () => Promise<boolean>,
  onRefresh: () => void,
): () => void {
  let lastRun = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  let settle: ReturnType<typeof setTimeout> | undefined;
  /** Evita solapar dos sondeos (el intervalo y el cambio de visibilidad). */
  let probing = false;

  /**
   * Sondea la base y solo recarga si el dataset cambio.
   *
   * Antes se recargaban las 17 tablas cada minuto aunque nadie hubiera tocado
   * nada. `probe` es una sola consulta barata; si falla no se recarga, porque no
   * hay indicio de que algo haya cambiado.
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

  /**
   * Activa o desactiva el refresco segun haya sesion.
   *
   * Tras recuperar sesion se espera un momento antes de pedir datos: `auth.init()`
   * acaba de resolverla y pedir las 17 tablas en el mismo tick se solaparia con
   * la carga inicial y seria tirar esa peticion.
   */
  /**
   * Activa o desactiva el refresco segun haya sesion.
   *
   * Tras recuperar sesion se espera un momento antes de sondear: `auth.init()`
   * acaba de resolverla y sondear en el mismo tick se solaparia con la carga
   * inicial. El primer sondeo solo fija la linea base; no recarga.
   */
  function sync(): void {
    if (settle) {
      clearTimeout(settle);
      settle = undefined;
    }
    if (!useAuthStore().isAuthenticated) {
      stop();
      return;
    }
    start();
    settle = setTimeout(() => {
      settle = undefined;
      void maybeRefresh();
    }, SESSION_SETTLE_MS);
  }

  // El login y el logout ocurren en cualquier momento (no solo al arrancar), asi
  // que el polling sigue a la sesion en lugar de arrancar siempre.
  let wasAuthenticated = useAuthStore().isAuthenticated;
  if (wasAuthenticated) start();

  const unsubscribe = useAuthStore().$subscribe(() => {
    const authenticated = useAuthStore().isAuthenticated;
    if (authenticated === wasAuthenticated) return;
    wasAuthenticated = authenticated;
    sync();
  });

  document.addEventListener('visibilitychange', onVisibility);

  return () => {
    if (settle) clearTimeout(settle);
    stop();
    unsubscribe();
    document.removeEventListener('visibilitychange', onVisibility);
  };
}
