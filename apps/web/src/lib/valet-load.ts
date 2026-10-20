/**
 * Carga de trabajo del valet: que vehiculo tiene "en movimiento" ahora mismo.
 *
 * Se usa para que un valet no pueda coger un segundo carro mientras no cierre
 * el que ya tiene, y para que el KEY no le asigne otro retiro/entrega. "En
 * movimiento" es:
 *   - traslado: tomo las llaves y aun no confirma el parqueo (op RECEIVED con
 *     una asignacion VALET viva), o
 *   - retiro/entrega: el BANCO o el KEY se lo asignaron (op EXIT_REQUESTED o
 *     READY_FOR_DELIVERY).
 * Al confirmar el parqueo o la entrega la operacion sale de esos estados y el
 * valet queda libre.
 */

import type { DemoDataset } from '@/data/types';

export type ActivePhase = 'moving' | 'pickup' | 'delivery';

export interface ActiveVehicle {
  plate: string;
  orderNumber: string;
  phase: ActivePhase;
}

/** Estados de una asignacion que todavia cuenta como trabajo en curso. */
const LIVE_ASSIGNMENT = new Set(['ASSIGNED', 'ACCEPTED', 'IN_PROGRESS']);

export const ACTIVE_PHASE_LABEL: Record<ActivePhase, string> = {
  moving: 'en traslado al parqueadero',
  pickup: 'por retirar del parqueadero',
  delivery: 'por entregar al cliente',
};

/**
 * Vehiculo que el valet tiene en movimiento, o null si esta libre.
 *
 * `exceptOrderId` permite ignorar la orden que se esta asignando: cuando el KEY
 * le da salida a un carro que ya estaba asignado a ese valet, no es un segundo
 * trabajo.
 */
export function activeVehicleOf(
  dataset: DemoDataset,
  valetId: string | null | undefined,
  exceptOrderId?: string | null,
): ActiveVehicle | null {
  if (!valetId) return null;

  for (const op of dataset.parkingOperations) {
    if (exceptOrderId && op.orderId === exceptOrderId) continue;
    const order = dataset.orders.find((o) => o.id === op.orderId);
    if (!order) continue;

    const plate = dataset.vehicles.find((v) => v.id === op.vehicleId)?.plate ?? '—';

    if (op.status === 'RECEIVED') {
      const mine = dataset.assignments.some(
        (a) =>
          a.orderItemId === op.orderItemId &&
          a.staffId === valetId &&
          a.assignmentRole === 'VALET' &&
          LIVE_ASSIGNMENT.has(a.status),
      );
      if (mine) return { plate, orderNumber: order.orderNumber, phase: 'moving' };
    }

    if (op.status === 'EXIT_REQUESTED' && order.deliveryAssignedTo === valetId) {
      return { plate, orderNumber: order.orderNumber, phase: 'pickup' };
    }

    if (op.status === 'READY_FOR_DELIVERY' && order.deliveryAssignedTo === valetId) {
      return { plate, orderNumber: order.orderNumber, phase: 'delivery' };
    }
  }

  return null;
}
