/**
 * Puerto de escrituras operativas (arquitectura hexagonal).
 *
 * La UI y los casos de uso dependen de este contrato, nunca de Supabase. La
 * implementacion concreta vive en `infrastructure/` y se inyecta desde el
 * contenedor (`core/container.ts`).
 */

export type OperationsPort = typeof import('@/data/operations');
