/**
 * Envoltorio para acciones de escritura: estado de envio, feedback y recarga
 * del dataset tras cada operacion.
 */

import { ref } from 'vue';
import { useDataStore } from '@/stores/data';
import { describeError } from '@/lib/supabase';

export function useOpsAction() {
  const store = useDataStore();
  const busy = ref(false);
  const error = ref<string | null>(null);
  const notice = ref<string | null>(null);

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

  function clear(): void {
    error.value = null;
    notice.value = null;
  }

  return { busy, error, notice, run, clear };
}
