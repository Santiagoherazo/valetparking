/**
 * Adaptador demo del puerto de operaciones.
 *
 * No hay backend en modo demo: cualquier escritura falla con un mensaje claro.
 * La UI ya deshabilita estas acciones cuando `store.live` es false.
 */

import type { OperationsPort } from '@/core/ports/operations';

function unavailable(): never {
  throw new Error('Las operaciones no estan disponibles en modo demo.');
}

export const operationsAdapter = new Proxy({} as OperationsPort, {
  get: () => unavailable,
});
