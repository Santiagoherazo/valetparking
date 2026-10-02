/**
 * Composition root (arquitectura hexagonal).
 *
 * Selecciona los adaptadores concretos segun el modo de ejecucion y los expone
 * a la app a traves de los puertos. Ninguna capa de UI/dominio importa Supabase
 * directamente: dependen de `container`.
 */

import { isLiveMode } from '@/lib/supabase';
import { operationsAdapter as supabaseOperations } from '@/infrastructure/supabase/operations';
import { datasetAdapter as supabaseDataset } from '@/infrastructure/supabase/dataset';
import { operationsAdapter as demoOperations } from '@/infrastructure/demo/operations';
import { createDemoDatasetAdapter } from '@/infrastructure/demo/dataset';
import type { OperationsPort } from '@/core/ports/operations';
import type { DatasetPort } from '@/core/ports/dataset';

export interface AppContainer {
  /** `true` cuando corre contra un backend real (Supabase). */
  readonly live: boolean;
  readonly dataset: DatasetPort;
  readonly operations: OperationsPort;
}

const demoDataset = createDemoDatasetAdapter();

export const container: AppContainer = {
  live: isLiveMode,
  dataset: isLiveMode ? supabaseDataset : demoDataset,
  operations: isLiveMode ? supabaseOperations : demoOperations,
};
