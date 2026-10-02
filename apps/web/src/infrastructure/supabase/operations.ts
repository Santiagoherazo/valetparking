/**
 * Adaptador Supabase del puerto de operaciones.
 *
 * Envuelve las implementaciones de `@/data/operations` para que el resto de la
 * app dependa solo del contrato (puerto).
 */

import * as supabaseOperations from '@/data/operations';
import type { OperationsPort } from '@/core/ports/operations';

export const operationsAdapter: OperationsPort = supabaseOperations;
