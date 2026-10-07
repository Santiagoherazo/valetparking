/**
 * Entrega de un vehiculo (cobro + evidencia + novedad).
 *
 * Comparte la logica entre el BANCO (que cobra en su estacion) y el VALET
 * (cuando el BANCO le delega la entrega). La vista aporta su `run` para
 * reutilizar el mismo canal de mensajes y la recarga del dataset.
 */

import { computed, onMounted, ref } from 'vue';
import { storeToRefs } from 'pinia';
import type { DeliveryPayload } from '@/components/DeliveryModal.vue';
import { useAuthStore } from '@/stores/auth';
import { useDataStore } from '@/stores/data';
import type { useOpsAction } from '@/composables/useOpsAction';
import {
  createDamageClaim,
  createInspection,
  createPayment,
  listStaffOptions,
  setOrderDeliveredBy,
  setOrderItemStatus,
  setOrderStatus,
  setParkingOperationStatus,
  uploadOrderMedia,
  type StaffOption,
} from '@/core/operations';
import { uploadParallel } from '@/lib/media';

export interface DeliveryTarget {
  opId: string;
  orderId: string;
  itemId: string;
  vehicleId: string;
  orderNumber: string;
  plate: string;
  client: string;
  phone: string;
  total: number;
  paid: number;
  due: number;
}

type Run = ReturnType<typeof useOpsAction>['run'];

export function useDeliveryCheckout(run: Run) {
  const auth = useAuthStore();
  const store = useDataStore();
  const { dataset } = storeToRefs(store);

  const staff = ref<StaffOption[]>([]);
  const delivering = ref<DeliveryTarget | null>(null);

  onMounted(async () => {
    try {
      staff.value = await listStaffOptions(auth.profile?.branchId ?? null);
    } catch {
      staff.value = [];
    }
  });

  const collectorOptions = computed(() =>
    staff.value
      .filter((s) => s.id !== auth.profile?.id)
      .map((s) => ({ id: s.id, label: `${s.name} ${s.lastName} · ${s.role}` })),
  );

  function paidFor(orderId: string): number {
    return dataset.value.payments
      .filter((p) => p.orderId === orderId && p.status === 'APPROVED')
      .reduce((sum, p) => sum + p.amount - p.refundedAmount, 0);
  }

  function buildTarget(op: {
    id: string;
    orderId: string;
    orderItemId: string;
    vehicleId: string;
  }): DeliveryTarget {
    const order = dataset.value.orders.find((o) => o.id === op.orderId);
    const user = dataset.value.users.find((u) => u.id === order?.userId);
    const total = order?.total ?? 0;
    const paid = paidFor(op.orderId);
    return {
      opId: op.id,
      orderId: op.orderId,
      itemId: op.orderItemId,
      vehicleId: op.vehicleId,
      orderNumber: order?.orderNumber ?? '—',
      plate: dataset.value.vehicles.find((v) => v.id === op.vehicleId)?.plate ?? '—',
      client: user ? `${user.name} ${user.lastName}`.trim() : '—',
      phone: user?.phone ?? '—',
      total,
      paid,
      due: Math.max(0, total - paid),
    };
  }

  function openDelivery(target: DeliveryTarget): void {
    delivering.value = target;
  }

  async function maybeCompleteDelivery(orderId: string): Promise<void> {
    const order = dataset.value.orders.find((o) => o.id === orderId);
    if (!order || order.status !== 'IN_PROGRESS') return;
    if (order.items.some((i) => i.status !== 'COMPLETED')) return;
    if (paidFor(orderId) < order.total) return;
    await run(() => setOrderStatus(orderId, 'COMPLETED'), 'Orden completada');
  }

  async function confirmDelivery(payload: DeliveryPayload): Promise<void> {
    const target = delivering.value;
    if (!target) return;

    const ok = await run(async () => {
      if (payload.method === 'TRANSFER' && payload.transferMedia.length === 0) {
        throw new Error('La transferencia requiere comprobante.');
      }

      const hasExit = dataset.value.inspections.some(
        (i) => i.orderId === target.orderId && i.inspectionType === 'EXIT',
      );
      let inspectionId: string | null = null;
      if (!hasExit) {
        inspectionId = await createInspection({
          orderId: target.orderId,
          vehicleId: target.vehicleId,
          inspectionType: 'EXIT',
          hasDamage: payload.incidentHas,
          customerSigned: false,
          observations: payload.incidentNote || 'Entrega de vehiculo',
          inspectedBy: auth.profile?.id ?? null,
        });
      }

      // En paralelo (3 a la vez) en vez de una a una: son archivos distintos y
      // en datos moviles el serie es lo que hace que la entrega se sienta lenta.
      await uploadParallel(payload.vehicleMedia, 3, (media) =>
        uploadOrderMedia({
          orderId: target.orderId,
          inspectionId,
          kind: 'VEHICLE',
          file: media.file,
          mediaType: media.mediaType,
          description: media.description || 'Evidencia de entrega',
        }),
      );

      if (payload.method === 'TRANSFER') {
        await uploadParallel(payload.transferMedia, 3, (media) =>
          uploadOrderMedia({
            orderId: target.orderId,
            inspectionId,
            kind: 'RECEIPT',
            file: media.file,
            mediaType: media.mediaType,
            description: media.description || 'Comprobante de transferencia',
          }),
        );
      }

      if (payload.incidentHas) {
        await createDamageClaim({
          orderId: target.orderId,
          description: payload.incidentNote || 'Novedad reportada en la entrega',
        });
        await uploadParallel(payload.incidentMedia, 3, (media) =>
          uploadOrderMedia({
            orderId: target.orderId,
            inspectionId,
            kind: 'DAMAGE',
            file: media.file,
            mediaType: media.mediaType,
            description: media.description || payload.incidentNote || 'Novedad reportada',
          }),
        );
      }

      if (payload.amount > 0) {
        await createPayment({
          orderId: target.orderId,
          amount: payload.amount,
          method: payload.method,
          tip: payload.tip,
          collectedBy: payload.collectedBy ?? null,
        });
      }

      await setOrderDeliveredBy(target.orderId, payload.collectedBy ?? null);
      await setParkingOperationStatus(target.opId, 'DELIVERED');
      await setOrderItemStatus(target.itemId, 'COMPLETED');
      return true;
    }, `Vehiculo entregado · ${target.plate}`);

    if (ok) {
      delivering.value = null;
      await maybeCompleteDelivery(target.orderId);
    }
  }

  return {
    delivering,
    collectorOptions,
    openDelivery,
    confirmDelivery,
    maybeCompleteDelivery,
    buildTarget,
    paidFor,
  };
}
