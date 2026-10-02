/**
 * Fuente de datos de la demo.
 *
 * La SPA no habla con Supabase: todo se genera en memoria al arrancar. Este
 * modulo es el unico punto que conoce ese detalle, de modo que sustituirlo por
 * llamadas HTTP no obliga a tocar los componentes.
 */

import { generateDataset } from '@/data/generate';
import type { DemoDataset } from '@/data/types';

/** Semilla por defecto: la demo debe verse igual en cada recarga. */
export const DEMO_SEED = 20260901;

const cache = new Map<number, DemoDataset>();

/**
 * Genera el dataset la primera vez que se pide una semilla y lo reutiliza
 * despues.
 *
 * La generacion tarda ~2 s y la usan casi todas las vistas, asi que se calcula
 * una unica vez por sesen en lugar de por cada consumidor.
 */
export function loadDemoDataset(seed: number = DEMO_SEED): DemoDataset {
  const cached = cache.get(seed);
  if (cached) return cached;

  const generated = generateDataset(seed);
  cache.set(seed, generated);
  return generated;
}

/** Semillas sugeridas en la UI para regenerar la operacion. */
export const DEMO_SEEDS: readonly number[] = [20260901, 20250114, 19980723, 42424242];