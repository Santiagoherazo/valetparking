/**
 * Envoltorio para acciones de escritura: estado de envio, feedback y recarga
 * del dataset tras cada operacion.
 */

import { onScopeDispose, ref, watch } from 'vue';
import { useDataStore } from '@/stores/data';
import { describeError } from '@/lib/supabase';
import { pushToast } from '@/lib/toast';
import { validate as runChecks, type Check, type ValidationResult } from '@/lib/validation';
import type { AuditEventInput } from '@/data/operations';
import { logAuditEvent } from '@/core/operations';

/** Cuanto dura en pantalla cada mensaje antes de borrarse solo. */
const DISMISS_ERROR_MS = 8000;
const DISMISS_NOTICE_MS = 6000;

export function useOpsAction() {
  const store = useDataStore();
  const busy = ref(false);
  const error = ref<string | null>(null);
  const notice = ref<string | null>(null);
  /**
   * Campos que fallaron la ultima validacion. La vista los pinta con
   * `.field--invalid` para que se vea cual es el que falta, ademas del texto
   * del banner.
   */
  const invalidKeys = ref<string[]>([]);
  /**
   * Texto de la ultima validacion que fallo, sin temporizador.
   *
   * El banner de arriba y el toast se borran solos a los pocos segundos, pero
   * el formulario es largo: cuando el operario pulsa "Recibir vehiculo" sin
   * haber bajado al principio de la pagina, el mensaje ya no esta en pantalla.
   * Este texto se pinta junto al boton y solo se limpia con la siguiente
   * validacion (o con `clear`), asi siempre se lee que falta.
   */
  const fieldError = ref<string | null>(null);

  /**
   * Ejecuta una escritura y recarga el dataset si sale bien.
   *
   * La recarga va agrupada (`reloadCoalesced`): al dar entrada a varios
   * vehiculos seguidos, cada escritura disparaba su propia recarga de las 17
   * tablas y el trabajo quedaba en serie. Agrupadas, las altas que caen en la
   * misma ventana comparten una sola recarga y ninguna espera de mas.
   */
  async function run<T>(fn: () => Promise<T>, successMessage = 'Operacion realizada', audit: AuditEventInput | null = null): Promise<T | undefined> {
    busy.value = true;
    error.value = null;
    notice.value = null;
    invalidKeys.value = [];
    fieldError.value = null;
    try {
      const result = await fn();
      // Tras guardar hay que encadenar una carga que salga despues del cambio:
      // si el refresco automatico ya estaba en vuelo, engancharse a el
      // devolveria datos anteriores y el usuario no veria su propia operacion.
      await store.reloadCoalesced({ freshAfter: true });
      notice.value = successMessage;
      pushToast('ok', successMessage);
      if (audit) {
        void logAuditEvent(audit).catch(() => undefined);
      }
      return result;
    } catch (cause) {
      error.value = describeError(cause);
      pushToast('error', error.value);
      if (audit) {
        void logAuditEvent({ ...audit, status: 'error', message: error.value }).catch(() => undefined);
      }
      return undefined;
    } finally {
      busy.value = false;
    }
  }

  /**
   * Valida antes de escribir y devuelve `true` si se puede continuar.
   *
   * Si algo falta, escribe el texto en el banner y guarda las claves de los
   * campos culpables en `invalidKeys` para que la vista los marque. El patron
   * en el formulario es:
   *
   *     if (!validate([required('plate', 'Placa', form.plate)])) return;
   */
  function validate(checks: Check[]): boolean {
    const result: ValidationResult = runChecks(checks);
    if (result.ok) {
      invalidKeys.value = [];
      fieldError.value = null;
      return true;
    }
    invalidKeys.value = result.keys;
    fieldError.value = result.message;
    error.value = result.message;
    pushToast('error', result.message ?? 'Revisa los datos del formulario.');
    notice.value = null;
    return false;
  }

  /**
   * Falla sin comprobaciones, con el mensaje y las claves a marcar.
   *
   * Para los casos en que el problema no es un campo vacio sino el estado de
   * los datos (p.ej. "esa orden ya no existe"), donde ademas hace falta que el
   * llamador se entere para no continuar.
   */
  function reject(message: string, ...keys: string[]): void {
    invalidKeys.value = keys;
    fieldError.value = message;
    error.value = message;
    pushToast('error', message);
    notice.value = null;
  }

  function clear(): void {
    error.value = null;
    notice.value = null;
    invalidKeys.value = [];
    fieldError.value = null;
  }

  /**
   * Los avisos se borran solos: el operador no deberia tener que pulsar nada
   * para limpiar el banner. Cada mensaje nuevo reinicia su propio temporizador.
   */
  let errorTimer: ReturnType<typeof setTimeout> | undefined;
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;

  // El banner superior se borra solo, pero las marcas de los campos y el texto
  // junto al boton se quedan: si desaparecen a los 8s el operario cree que el
  // formulario ya esta bien. Se limpian en la siguiente validacion o en `run`.
  watch(error, (value) => {
    if (errorTimer) clearTimeout(errorTimer);
    if (value) {
      errorTimer = setTimeout(() => {
        error.value = null;
      }, DISMISS_ERROR_MS);
    }
  });

  watch(notice, (value) => {
    if (noticeTimer) clearTimeout(noticeTimer);
    if (value) {
      noticeTimer = setTimeout(() => {
        notice.value = null;
      }, DISMISS_NOTICE_MS);
    }
  });

  onScopeDispose(() => {
    if (errorTimer) clearTimeout(errorTimer);
    if (noticeTimer) clearTimeout(noticeTimer);
  });

  return { busy, error, notice, invalidKeys, fieldError, validate, reject, run, clear };
}
