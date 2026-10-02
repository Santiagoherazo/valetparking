/**
 * Adaptador demo (datos simulados en memoria) del puerto de dataset.
 */

import { loadDemoDataset, DEMO_SEED } from '@/data/dataset';
import type { DatasetPort } from '@/core/ports/dataset';

export function createDemoDatasetAdapter(seed: number = DEMO_SEED): DatasetPort {
  return {
    live: false,
    load: async () => loadDemoDataset(seed),
  };
}
