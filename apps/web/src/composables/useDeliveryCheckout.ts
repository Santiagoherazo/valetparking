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
  delegateDeliveryAndPayment,
  listAssignableValets,
  listStaffOptions,
  setOrderDeliveredBy,
  setOrderItemStatus,
  setOrderStatus,
  setParkingOperationStatus,
  uploadOrderMedia,
  type AssignableValet,
  type StaffOption,
} from '@/core/operations';
import { mediaProblem, uploadParallel } from '@/lib/media';
import { notifyPush } from '@/lib/notifications';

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
  /** Valet a quien el BANCO delego el cobro (null = lo cobra quien entrega). */
  paymentDelegatedTo: string | null;
  /** Estado de la operacion de parqueo (para el carrito). */
  status: string;
}

type Run = ReturnType<typeof useOpsAction>['run'];

export function useDeliveryCheckout(run: Run) {
  const auth = useAuthStore();
  const store = useDataStore();
  const { dataset } = storeToRefs(store);

  const staff = ref<StaffOption[]>([]);
  const valets = ref<AssignableValet[]>([]);
  const delivering = ref<DeliveryTarget | null>(null);
  /** Evita el doble clic en "Confirmar entrega" (que crearia dos pagos). */
  const submitting = ref(false);

  onMounted(async () => {
    // Las dos listas pueden fallar por permisos segun el rol: se resuelven por
    // separado y ninguna arrastra a la otra.
    const [staffResult, valetResult] = await Promise.allSettled([
      listStaffOptions(auth.profile?.branchId ?? null),
      listAssignableValets(),
    ]);
    staff.value = staffResult.status === 'fulfilled' ? staffResult.value : [];
    valets.value = valetResult.status === 'fulfilled' ? valetResult.value : [];
  });

  /**
   * Valets a quienes el BANCO puede delegar la entrega y el cobro: los de la
   * sede (RPC que no depende de `users.view`) mas los compañeros con rol VALET
   * que el rol actual si pueda listar. Se deduplica por id y se excluye al
   * usuario actual.
   */
  const valetOptions = computed(() => {
    const options = staff.value
      .filter((s) => s.id !== auth.profile?.id && s.roles.includes('VALET'))
      .map((s) => ({ id: s.id, label: `${s.name} ${s.lastName} · Valet` }));
    const seen = new Set(options.map((o) => o.id));
    for (const v of valets.value) {
      if (v.id === auth.profile?.id || seen.has(v.id)) continue;
      seen.add(v.id);
      options.push({ id: v.id, label: `${v.name} ${v.lastName} · Valet` });
    }
    return options;
  });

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
    status: string;
  }): DeliveryTarget {
    const order = dataset.value.orders.find((o) => o.id === op.orderId);
    const customer = dataset.value.customers.find((c) => c.id === order?.userId);
    const total = order?.total ?? 0;
    const paid = paidFor(op.orderId);
    return {
      opId: op.id,
      orderId: op.orderId,
      itemId: op.orderItemId,
      vehicleId: op.vehicleId,
      orderNumber: order?.orderNumber ?? '—',
      plate: dataset.value.vehicles.find((v) => v.id === op.vehicleId)?.plate ?? '—',
      client: customer ? `${customer.name} ${customer.lastName}`.trim() : '—',
      phone: customer?.phone ?? '—',
      total,
      paid,
      due: Math.max(0, total - paid),
      paymentDelegatedTo: order?.paymentDelegatedTo ?? null,
      status: op.status,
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
    if (submitting.value) return;
    const target = delivering.value;
    if (!target) return;

    // Delegar entrega + cobro: el BANCO no entrega; el valet lo hara despues y
    // el pago quedara registrado a nombre del banco que delego.
    const delegating = Boolean(payload.delegateTo);

    submitting.value = true;
    try {
      const ok = await run(
        async () => {
          if (payload.delegateTo) {
            await delegateDeliveryAndPayment(target.orderId, payload.delegateTo);
            return true;
          }

          if (payload.method === 'TRANSFER' && payload.transferMedia.length === 0) {
            throw new Error('La transferencia requiere comprobante.');
          }

        // Tamano/formato fuera de lo admitido se detecta antes de crear nada.
        const captured = [...payload.transferMedia, ...payload.incidentMedia]
          .map((media) => media.file)
          .filter(Boolean) as File[];
        const badFile = captured.map(mediaProblem).find(Boolean);
        if (badFile) throw new Error(badFile);

        // Un cobro pendiente (entrega parcial) abre el modal de nuevo: el
        // vehiculo ya salio, asi que no se re-crea la entrega, solo el pago.
        const op = dataset.value.parkingOperations.find((o) => o.id === target.opId);
        const alreadyDelivered = op?.status === 'DELIVERED' || op?.status === 'COMPLETED';

        const hasExit = dataset.value.inspections.some(
          (i) => i.orderId === target.orderId && i.inspectionType === 'EXIT',
        );
        let inspectionId: string | null = null;
        if (!alreadyDelivered && !hasExit) {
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

        // La entrega ya no captura evidencia propia: la valida es la del ingreso
        // (fotos/video del vehiculo, pertenencias y firma), que se revisa en el
        // modal. Solo se sube el comprobante de transferencia y la novedad.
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
          // La novedad ya no tiene pestaña en el BANCO: se avisa al administrador
          // (best-effort) y queda listada en su panel.
          const adminIds = dataset.value.users
            .filter((u) => u.roles.includes('ADMIN'))
            .map((u) => u.id);
          void notifyPush({
            userIds: adminIds,
            title: 'Novedad reportada en una entrega',
            body: `${target.plate} · ${target.client}`,
            url: '/admin?tab=novedades',
            data: { orderId: target.orderId },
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

        // El lugar de entrega se captura al solicitar el retiro (no aqui).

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
        // En un nuevo cobro de una entrega parcial el vehiculo ya salio: no
        // re-disparar transiciones que ya se hicieron (y marcarian la operacion
        // e item de nuevo con datos "nuevos").
        if (!alreadyDelivered) {
          await setParkingOperationStatus(target.opId, 'DELIVERED');
          await setOrderItemStatus(target.itemId, 'COMPLETED');
        }
        return true;
      },
      delegating ? `Delegado a un valet · ${target.plate}` : `Vehículo entregado · ${target.plate}`,
      {
        action: delegating ? 'order.delegate' : 'order.deliver',
        module: 'orders',
        entityType: 'order',
        entityId: target.orderId,
        detail: { plate: target.plate, delegateTo: payload.delegateTo ?? null },
        kind: 'user_action',
        status: 'success',
      });

      if (ok) {
        delivering.value = null;
        await maybeCompleteDelivery(target.orderId);
      }
    } finally {
      submitting.value = false;
    }
  }

  return {
    delivering,
    valetOptions,
    openDelivery,
    confirmDelivery,
    maybeCompleteDelivery,
    buildTarget,
    paidFor,
  };
}
