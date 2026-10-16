/**
 * Reglas de reversion de operaciones (espeja `public.order_revert_tier`).
 *
 * La fuente de verdad es el servidor; esto solo decide que mostrar en la UI.
 * El nivel es escalonado:
 *   - `operator`: la orden aun no avanzo (sin parqueo o solo RECEIVED/PARKED) y
 *     no tiene pago aprobado. Cualquier rol operativo puede anular/corregir.
 *   - `admin`: la operacion avanzo o hay dinero aprobado. Solo ADMIN/DEVELOPER.
 *   - `none`: ya esta anulada o no existe.
 */

import type { OrderStatus, RoleCode } from '@valetparking/shared';

export type RevertTier = 'operator' | 'admin' | 'none';

export interface RevertContext {
  orderStatus: OrderStatus;
  /** Estado de la operacion de parqueo asociada (si existe). */
  parkingStatus?: string | null;
  /** Suma de pagos aprobados de la orden. */
  approvedPaid?: number;
}

const EARLY_PARKING = new Set(['RECEIVED', 'PARKED']);

export function revertTier(ctx: RevertContext): RevertTier {
  if (ctx.orderStatus === 'CANCELLED') return 'none';
  if (ctx.orderStatus === 'COMPLETED' || (ctx.approvedPaid ?? 0) > 0) return 'admin';
  const parking = ctx.parkingStatus ?? null;
  if (parking === null || EARLY_PARKING.has(parking)) return 'operator';
  return 'admin';
}

/** ¿El rol activo puede ejecutar una reversion de este nivel? */
export function canRevert(role: RoleCode | null | undefined, tier: RevertTier): boolean {
  if (tier === 'none' || !role) return false;
  if (tier === 'admin') return role === 'ADMIN' || role === 'DEVELOPER';
  return true;
}

/** La placa solo se corrige mientras la operacion sigue en nivel temprano. */
export function canCorrectPlate(role: RoleCode | null | undefined, tier: RevertTier): boolean {
  return canRevert(role, tier) && tier === 'operator';
}
