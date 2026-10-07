/**
 * Envoltorio para acciones de escritura: estado de envio, feedback y recarga
 * del dataset tras cada operacion.
 */

import { ref } from 'vue';
import { useDataStore } from '@/stores/data';
import { describeError } from '@/lib/supabase';
import { validate as runChecks, type Check, type ValidationResult } from '@/lib/validation';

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
   * Ejecuta una escritura y recarga el dataset si sale bien.
   *
   * La recarga va agrupada (`reloadCoalesced`): al dar entrada a varios
   * vehiculos seguidos, cada escritura disparaba su propia recarga de las 17
   * tablas y el trabajo quedaba en serie. Agrupadas, las altas que caen en la
   * misma ventana comparten una sola recarga y ninguna espera de mas.
   */
  async function run<T>(fn: () => Promise<T>, successMessage = 'Operacion realizada'): Promise<T | undefined> {
    busy.value = true;
    error.value = null;
    notice.value = null;
    invalidKeys.value = [];
    try {
      const result = await fn();
      // Tras guardar hay que encadenar una carga que salga despues del cambio:
      // si el refresco automatico ya estaba en vuelo, engancharse a el
      // devolveria datos anteriores y el usuario no veria su propia operacion.
      await store.reloadCoalesced({ freshAfter: true });
      notice.value = successMessage;
      return result;
    } catch (cause) {
      error.value = describeError(cause);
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
      return true;
    }
    invalidKeys.value = result.keys;
    error.value = result.message;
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
    error.value = message;
    notice.value = null;
  }

  function clear(): void {
    error.value = null;
    notice.value = null;
    invalidKeys.value = [];
  }

  return { busy, error, notice, invalidKeys, validate, reject, run, clear };
}
