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

  /** Ejecuta una escritura y recarga el dataset si sale bien. */
  async function run<T>(fn: () => Promise<T>, successMessage = 'Operacion realizada'): Promise<T | undefined> {
    busy.value = true;
    error.value = null;
    notice.value = null;
    try {
      const result = await fn();
      await store.reload();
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
