/**
 * Entrega de un vehiculo (cobro + evidencia + novedad).
 *
 * Se resuelve en dos pasos:
 *   1. El VALET confirma la entrega (`confirmHandover`): es el unico paso que
 *      pasa la operacion a DELIVERED y deja la inspeccion EXIT en la orden.
 *   2. Recien despues se abre el cobro (`confirmDelivery`) para quien tenga que
 *      cobrar: el BANCO en su estacion o el valet si le delegaron el pago.
 * El pago nunca se activa antes de que el valet diga que entrego el vehiculo.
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
  getOrderCompletionState,
  listAssignableValets,
  listStaffOptions,
  setOrderDeliveredBy,
  setOrderItemStatus,
  setOrderStatus,
  setParkingOperationStatus,
  uploadOrderMedia,
  type AssignableValet,
  type OrderCompletionState,
  type StaffOption,
} from '@/core/operations';
import { money } from '@/lib/format';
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
  /** Conductor asignado por el KEY para llevar el vehiculo al cliente. */
  deliveryAssignedTo: string | null;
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
      deliveryAssignedTo: order?.deliveryAssignedTo ?? null,
      status: op.status,
    };
  }

  function openDelivery(target: DeliveryTarget): void {
    delivering.value = target;
  }

  async function maybeCompleteDelivery(orderId: string): Promise<void> {
    // Estado leido en vivo (no del dataset): la recarga agrupada posterior al
    // cobro puede resolverse con una pisada atras y el pago recien insertado
    // no apareceria, dejando la orden IN_PROGRESS paga sin reintento posible.
    let state: OrderCompletionState | null = null;
    try {
      state = await getOrderCompletionState(orderId);
    } catch (error) {
      // El cobro ya quedo registrado: no frenar el flujo por el cierre, pero
      // dejar rastro para poder diagnosticar una orden que queda abierta.
      console.warn('[maybeCompleteDelivery] sin estado de cierre:', error);
      return;
    }
    if (!state || state.status !== 'IN_PROGRESS') return;
    if (!state.itemsComplete) return;
    if (state.paid < state.total) return;
    await run(() => setOrderStatus(orderId, 'COMPLETED'), 'Orden completada');
  }

  /**
   * El VALET confirma que dejo el vehiculo en el punto de entrega. Es el unico
   * paso que pasa la operacion a DELIVERED: hasta aqui no se cobra nada. La
   * novedad y el pago se resuelven despues, en `confirmDelivery`.
   *
   * Devuelve `true` si la operacion quedo registrada (para cerrar el modal).
   */
  async function confirmHandover(
    target: DeliveryTarget,
    evidence: { file: File | null; mediaType: 'PHOTO' | 'VIDEO'; note: string } | null = null,
  ): Promise<boolean> {
    if (submitting.value) return false;
    submitting.value = true;
    try {
      const ok = await run(
        async () => {
          // El archivo se valida antes de crear la inspeccion: no dejar filas
          // a medias si el formato no lo admite la app.
          if (evidence?.file) {
            const badFile = mediaProblem(evidence.file);
            if (badFile) throw new Error(badFile);
          }

          const op = dataset.value.parkingOperations.find((o) => o.id === target.opId);
          const alreadyDelivered = op?.status === 'DELIVERED' || op?.status === 'COMPLETED';
          const hasExit = dataset.value.inspections.some(
            (i) => i.orderId === target.orderId && i.inspectionType === 'EXIT',
          );

          // La inspeccion EXIT es obligatoria antes de completar la orden
          // (trigger `assert_inspections_before_transition`): se crea aqui, en
          // el paso de entrega, no al cobrar.
          let inspectionId: string | null = null;
          if (!alreadyDelivered && !hasExit) {
            inspectionId = await createInspection({
              orderId: target.orderId,
              vehicleId: target.vehicleId,
              inspectionType: 'EXIT',
              hasDamage: false,
              customerSigned: false,
              observations: 'Entrega de vehiculo al cliente',
              inspectedBy: auth.profile?.id ?? null,
            });
          }

          if (evidence?.file) {
            await uploadOrderMedia({
              orderId: target.orderId,
              inspectionId,
              kind: 'VEHICLE',
              file: evidence.file,
              mediaType: evidence.mediaType,
              description: evidence.note || 'Evidencia de entrega (valet)',
            });
          }

          // En una repetida no re-disparar transiciones que ya se hicieron.
          if (!alreadyDelivered) {
            await setParkingOperationStatus(target.opId, 'DELIVERED');
            await setOrderItemStatus(target.itemId, 'COMPLETED');
          }
          // Quien entrego queda registrado aunque otro cobre despues.
          await setOrderDeliveredBy(target.orderId, auth.profile?.id ?? null);
          return true as const;
        },
        `Vehículo entregado · ${target.plate}`,
        {
          action: 'order.handover',
          module: 'orders',
          entityType: 'parking_operation',
          entityId: target.opId,
          detail: { plate: target.plate, orderId: target.orderId },
          kind: 'user_action',
          status: 'success',
        },
      );
      if (ok) {
        // El BANCO recibe el aviso en el momento en que el valet confirma: su
        // tarjeta de cobro se activa justo a partir de ahi.
        const order = dataset.value.orders.find((o) => o.id === target.orderId);
        void notifyPush({
          toRoles: ['BANCO'],
          branchId: order?.branchId ?? null,
          title: `Entregado · ${target.plate}`,
          body: `El vehículo ${target.plate} (orden ${target.orderNumber}) ya quedó entregado. Ya puedes cobrar.`,
          url: '/?v=entregas',
        });
      }
      return ok === true;
    } finally {
      submitting.value = false;
    }
  }

  async function confirmDelivery(payload: DeliveryPayload): Promise<void> {
    if (submitting.value) return;
    const target = delivering.value;
    if (!target) return;

    // Delegar entrega + cobro: el BANCO no entrega; el valet lo hara despues y
    // el pago quedara registrado a nombre del banco que delego.
    const delegating = Boolean(payload.delegateTo);

    // Si el valet ya confirmo la entrega, este paso es solo cobro (el estado y
    // la inspeccion EXIT ya los dejo el paso anterior).
    const op = dataset.value.parkingOperations.find((o) => o.id === target.opId);
    const alreadyDelivered = op?.status === 'DELIVERED' || op?.status === 'COMPLETED';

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

        // Lo normal: el valet ya confirmo la entrega (DELIVERED) y aqui solo
        // se registra el pago. Si la operacion aun no esta entregada (sin
        // valet asignado, resuelta por el banco de una sola vez) se crea la
        // entrega junto con el cobro.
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

          // El BANCO delego el cobro en este valet: avisarle que la plata ya
          // esta en manos del valet (su caja queda cuadrada con este acuse).
          if (target.paymentDelegatedTo && auth.roles.includes('VALET')) {
            const paidOrder = dataset.value.orders.find((o) => o.id === target.orderId);
            void notifyPush({
              toRoles: ['BANCO'],
              branchId: paidOrder?.branchId ?? null,
              title: `Pago recibido · ${target.plate}`,
              body: `El valet cobró ${money(payload.amount)} ${
                payload.method === 'CASH' ? 'en efectivo' : 'por transferencia'
              } (orden ${target.orderNumber}).`,
              url: '/?v=entregas',
            });
          }
        }

        // En un nuevo cobro de una entrega parcial el vehiculo ya salio: no
        // re-disparar transiciones que ya se hicieron (y marcarian la operacion
        // e item de nuevo con datos "nuevos") ni pisar a quien entrego
        // (`delivered_by` lo fija el paso de entrega del valet).
        if (!alreadyDelivered) {
          await setOrderDeliveredBy(target.orderId, payload.collectedBy ?? null);
          await setParkingOperationStatus(target.opId, 'DELIVERED');
          await setOrderItemStatus(target.itemId, 'COMPLETED');
        }
        return true;
      },
      delegating
        ? `Delegado a un valet · ${target.plate}`
        : alreadyDelivered
          ? `Cobro registrado · ${target.plate}`
          : `Vehículo entregado · ${target.plate}`,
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
    confirmHandover,
    maybeCompleteDelivery,
    buildTarget,
    paidFor,
  };
}
