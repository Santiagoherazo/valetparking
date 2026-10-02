/**
 * Adaptador Supabase del puerto de dataset.
 */

import { loadSupabaseDataset } from '@/data/supabase-loader';
import type { DatasetPort } from '@/core/ports/dataset';

export const datasetAdapter: DatasetPort = {
  live: true,
  load: loadSupabaseDataset,
};
