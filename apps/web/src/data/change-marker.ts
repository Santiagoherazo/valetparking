/**
 * Huella barata del estado de la base para el refresco en vivo.
 *
 * Llama a la funcion `dataset_change_marker()` (una sola vuelta a la base) y
 * devuelve su JSON serializado. El polling compara la huella con la anterior y
 * solo recarga el dataset completo si algo cambio: un cambio remoto de otra
 * persona o de otra sede.
 */

import { requireSupabase } from '@/lib/supabase';

export async function fetchChangeMarker(): Promise<string> {
  const { data, error } = await requireSupabase().rpc('dataset_change_marker');
  if (error) throw new Error(error.message);
  return JSON.stringify(data ?? null);
}