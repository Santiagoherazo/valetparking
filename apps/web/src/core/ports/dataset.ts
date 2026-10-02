/**
 * Puerto de lectura del dataset (ordenes, espacios, usuarios, ...).
 *
 * Describe de donde salen los datos sin acoplar la app a un backend concreto.
 */

import type { DemoDataset } from '@/data/types';

export interface DatasetPort {
  /** `true` cuando el origen es un backend real (Supabase). */
  readonly live: boolean;
  /** Carga el dataset completo visible para la sesion actual. */
  load(): Promise<DemoDataset>;
}
