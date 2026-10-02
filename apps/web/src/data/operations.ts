/**
 * Flujos operativos de escritura contra Supabase (modo live).
 *
 * La base hace mucho por trigger (totales, historial, timestamps de
 * cancelacion/completado, minutos facturados, sincronizacion de espacios,
 * transiciones de estado). Aqui solo se envian los datos y se respetan las
 * reglas que el cliente debe aportar (subtotal de items, cancel_reason, etc.).
 */

import type {
  AssignmentRole,
  AssignmentStatus,
  InspectionType,
  OrderSource,
  OrderStatus,
  ParkingOperationStatus,
  PaymentMethod,
  PhotoType,
  VehicleType,
} from '@valetparking/shared';
import { describeError, requireSupabase } from '@/lib/supabase';

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/** PostgREST puede devolver una relacion como objeto o como arreglo. */
function roleCode(value: unknown): string {
  if (Array.isArray(value)) return ((value[0] as { code?: string } | undefined)?.code) ?? 'CUSTOMER';
  return (value as { code?: string } | null)?.code ?? 'CUSTOMER';
}

async function rpc<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await requireSupabase().rpc(fn, args);
  if (error) throw new Error(describeError(error));
  return data as T;
}

interface DbResult<T> {
  data: T | null;
  error: unknown;
}

function unwrap<T>(result: DbResult<T>, context: string): T {
  if (result.error) throw new Error(`${context}: ${describeError(result.error)}`);
  if (result.data === null) throw new Error(`${context}: sin datos de respuesta`);
  return result.data;
}

/* --------------------------- Catalogos / listas ---------------------------- */

export interface ServiceOption {
  id: string;
  code: string;
  name: string;
  serviceType: string;
  billingUnit: string;
  price: number;
  taxRate: number;
}

export async function listServiceOptions(): Promise<ServiceOption[]> {
  const { data, error } = await requireSupabase()
    .from('services')
    .select('id, code, name, service_type, billing_unit, price, tax_rate')
    .eq('is_active', true)
    .order('service_type', { ascending: true });
  if (error) throw new Error(describeError(error));
  return (data ?? []).map((s) => ({
    id: s.id as string,
    code: s.code as string,
    name: s.name as string,
    serviceType: s.service_type as string,
    billingUnit: s.billing_unit as string,
    price: Number(s.price ?? 0),
    taxRate: Number(s.tax_rate ?? 0),
  }));
}

export interface StaffOption {
  id: string;
  name: string;
  lastName: string;
  role: string;
  branchId: string | null;
}

export async function listStaffOptions(branchId?: string | null): Promise<StaffOption[]> {
  let query = requireSupabase()
    .from('users')
    .select('id, name, last_name, branch_id, status, roles!users_role_id_fkey(code)')
    .order('name', { ascending: true });
  if (branchId) query = query.eq('branch_id', branchId);
  const { data, error } = await query;
  if (error) throw new Error(describeError(error));
  return (data ?? [])
    .map((u) => ({
      id: u.id as string,
      name: u.name as string,
      lastName: u.last_name as string,
      role: roleCode(u.roles),
      branchId: u.branch_id as string | null,
    }))
    .filter((u) => ['VALET', 'BANCO', 'KEY'].includes(u.role));
}

export interface VehicleOption {
  id: string;
  plate: string;
  label: string;
}

export async function listVehiclesForUser(userId: string): Promise<VehicleOption[]> {
  const { data, error } = await requireSupabase()
    .from('vehicles')
    .select('id, plate, brand, model')
    .eq('user_id', userId)
    .eq('status', 'ACTIVE');
  if (error) throw new Error(describeError(error));
  return (data ?? []).map((v) => ({
    id: v.id as string,
    plate: v.plate as string,
    label: `${v.plate}${v.brand ? ` · ${v.brand}` : ''}${v.model ? ` ${v.model}` : ''}`,
  }));
}

/* -------------------------------- Vehiculos -------------------------------- */

export interface CreateVehicleInput {
  userId: string;
  plate: string;
  brand?: string;
  model?: string;
  year?: number;
  color?: string;
  vehicleType?: VehicleType;
}

export async function createVehicle(input: CreateVehicleInput): Promise<string> {
  const result = await requireSupabase()
    .from('vehicles')
    .insert({
      user_id: input.userId,
      plate: input.plate.toUpperCase().trim(),
      brand: input.brand ?? null,
      model: input.model ?? null,
      year: input.year ?? null,
      color: input.color ?? null,
      vehicle_type: input.vehicleType ?? 'CAR',
    })
    .select('id')
    .single();
  return unwrap(result as DbResult<{ id: string }>, 'No se pudo crear el vehiculo').id;
}

/* --------------------------------- Ordenes --------------------------------- */

export interface CreateOrderItemInput {
  serviceId: string;
  quantity: number;
  unitPrice: number;
  discount?: number;
}

export interface CreateOrderInput {
  branchId: string;
  userId: string;
  vehicleId: string;
  couponId?: string | null;
  source?: OrderSource;
  items: CreateOrderItemInput[];
}

export interface CreatedOrder {
  id: string;
  orderNumber: string;
}

export async function createOrder(input: CreateOrderInput): Promise<CreatedOrder> {
  if (input.items.length === 0) throw new Error('La orden necesita al menos un servicio');
  const orderNumber = await rpc<string>('next_order_number');

  const orderResult = await requireSupabase()
    .from('orders')
    .insert({
      order_number: orderNumber,
      branch_id: input.branchId,
      user_id: input.userId,
      vehicle_id: input.vehicleId,
      coupon_id: input.couponId ?? null,
      status: 'PENDING',
      source: input.source ?? 'WALK_IN',
      requested_at: new Date().toISOString(),
    })
    .select('id, order_number')
    .single();

  const order = unwrap(
    orderResult as DbResult<{ id: string; order_number: string }>,
    'No se pudo crear la orden',
  );

  const items = input.items.map((item) => {
    const discount = item.discount ?? 0;
    return {
      order_id: order.id,
      service_id: item.serviceId,
      quantity: item.quantity,
      unit_price: item.unitPrice,
      discount,
      subtotal: round2(item.quantity * item.unitPrice - discount),
      status: 'ACTIVE',
    };
  });

  const itemsResult = await requireSupabase().from('order_items').insert(items);
  if (itemsResult.error) {
    // Sin items la orden queda inservible: se limpia para no dejar basura.
    await requireSupabase().from('orders').delete().eq('id', order.id);
    throw new Error(`No se pudieron crear los items: ${describeError(itemsResult.error)}`);
  }

  return { id: order.id, orderNumber: order.order_number };
}

export async function setOrderStatus(
  orderId: string,
  status: OrderStatus,
  reason?: string,
): Promise<void> {
  const patch: Record<string, unknown> = { status };
  if (status === 'CANCELLED') patch.cancel_reason = reason ?? 'Cancelada por el operador';
  const { error } = await requireSupabase().from('orders').update(patch).eq('id', orderId);
  if (error) throw new Error(describeError(error));
}

export async function setOrderItemStatus(itemId: string, status: string): Promise<void> {
  const { error } = await requireSupabase().from('order_items').update({ status }).eq('id', itemId);
  if (error) throw new Error(describeError(error));
}

/* ------------------------------ Inspecciones ------------------------------- */

export interface CreateInspectionInput {
  orderId: string;
  vehicleId: string;
  inspectionType: InspectionType;
  mileage?: number | null;
  fuelLevel?: number | null;
  hasDamage?: boolean;
  customerSigned?: boolean;
  observations?: string | null;
  inspectedBy?: string | null;
}

export async function createInspection(input: CreateInspectionInput): Promise<string> {
  const result = await requireSupabase()
    .from('vehicle_inspections')
    .insert({
      order_id: input.orderId,
      vehicle_id: input.vehicleId,
      inspected_by: input.inspectedBy ?? null,
      inspection_type: input.inspectionType,
      mileage: input.mileage ?? null,
      fuel_level: input.fuelLevel ?? null,
      has_damage: input.hasDamage ?? false,
      customer_signed: input.customerSigned ?? false,
      observations: input.observations ?? null,
    })
    .select('id')
    .single();
  return unwrap(result as DbResult<{ id: string }>, 'No se pudo crear la inspeccion').id;
}

export interface AddInspectionPhotoInput {
  inspectionId: string;
  photoType: PhotoType;
  file: File;
}

const INSPECTION_BUCKET = 'inspection-photos';

export async function addInspectionPhoto(input: AddInspectionPhotoInput): Promise<string> {
  const client = requireSupabase();
  const ext = input.file.name.split('.').pop() ?? 'jpg';
  const path = `${input.inspectionId}/${input.photoType}-${Date.now()}.${ext}`;
  const upload = await client.storage.from(INSPECTION_BUCKET).upload(path, input.file, {
    cacheControl: '3600',
    upsert: true,
  });
  if (upload.error) throw new Error(upload.error.message);
  const url = client.storage.from(INSPECTION_BUCKET).getPublicUrl(path).data.publicUrl;
  const { error } = await client
    .from('vehicle_inspection_photos')
    .insert({ inspection_id: input.inspectionId, photo_type: input.photoType, photo_url: url });
  if (error) throw new Error(describeError(error));
  return url;
}

/* ------------------------------- Parqueo ----------------------------------- */

export interface CreateParkingOperationInput {
  orderItemId: string;
  vehicleId: string;
  parkingSpaceId?: string | null;
  ticketCode?: string | null;
}

export async function createParkingOperation(input: CreateParkingOperationInput): Promise<string> {
  const result = await requireSupabase()
    .from('parking_operations')
    .insert({
      order_item_id: input.orderItemId,
      vehicle_id: input.vehicleId,
      parking_space_id: input.parkingSpaceId ?? null,
      ticket_code: input.ticketCode ?? null,
      entry_at: new Date().toISOString(),
      status: 'RECEIVED',
    })
    .select('id')
    .single();
  return unwrap(result as DbResult<{ id: string }>, 'No se pudo registrar el parqueo').id;
}

export async function setParkingOperationStatus(
  operationId: string,
  status: ParkingOperationStatus,
): Promise<void> {
  const patch: Record<string, unknown> = { status };
  if (status === 'DELIVERED') patch.exit_at = new Date().toISOString();
  if (status === 'PARKED') patch.parked_at = new Date().toISOString();
  if (status === 'EXIT_REQUESTED') patch.exit_requested_at = new Date().toISOString();
  if (status === 'READY_FOR_DELIVERY') patch.ready_at = new Date().toISOString();
  const { error } = await requireSupabase()
    .from('parking_operations')
    .update(patch)
    .eq('id', operationId);
  if (error) throw new Error(describeError(error));
}

export async function setSpaceStatus(spaceId: string, status: string): Promise<void> {
  const { error } = await requireSupabase()
    .from('parking_spaces')
    .update({ status })
    .eq('id', spaceId);
  if (error) throw new Error(describeError(error));
}

/* ------------------------------ Asignaciones ------------------------------- */

export interface CreateAssignmentInput {
  orderItemId: string;
  staffId: string;
  assignmentRole: AssignmentRole;
}

export async function createAssignment(input: CreateAssignmentInput): Promise<string> {
  const result = await requireSupabase()
    .from('service_assignments')
    .insert({
      order_item_id: input.orderItemId,
      staff_id: input.staffId,
      assignment_role: input.assignmentRole,
      status: 'ASSIGNED',
      assigned_at: new Date().toISOString(),
    })
    .select('id')
    .single();
  return unwrap(result as DbResult<{ id: string }>, 'No se pudo crear la asignacion').id;
}

export async function setAssignmentStatus(
  assignmentId: string,
  status: AssignmentStatus,
): Promise<void> {
  const patch: Record<string, unknown> = { status };
  const now = new Date().toISOString();
  if (status === 'ACCEPTED') patch.accepted_at = now;
  if (status === 'IN_PROGRESS') patch.started_at = now;
  if (status === 'COMPLETED') patch.finished_at = now;
  const { error } = await requireSupabase()
    .from('service_assignments')
    .update(patch)
    .eq('id', assignmentId);
  if (error) throw new Error(describeError(error));
}

/* --------------------------------- Pagos ----------------------------------- */

export interface CreatePaymentInput {
  orderId: string;
  amount: number;
  method: PaymentMethod;
  reference?: string;
}

export async function createPayment(input: CreatePaymentInput): Promise<string> {
  const reference = input.reference ?? `PET-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const result = await requireSupabase()
    .from('payments')
    .insert({
      order_id: input.orderId,
      amount: input.amount,
      method: input.method,
      status: 'APPROVED',
      reference,
      paid_at: new Date().toISOString(),
    })
    .select('id')
    .single();
  return unwrap(result as DbResult<{ id: string }>, 'No se pudo registrar el pago').id;
}

export async function refundPayment(paymentId: string, amount: number): Promise<void> {
  const { error } = await requireSupabase()
    .from('payments')
    .update({
      status: 'REFUNDED',
      refunded_amount: amount,
      refunded_at: new Date().toISOString(),
    })
    .eq('id', paymentId);
  if (error) throw new Error(describeError(error));
}

/* -------------------------------- Reclamos --------------------------------- */

export interface CreateDamageClaimInput {
  orderId: string;
  description: string;
  estimatedCost?: number | null;
}

export async function createDamageClaim(input: CreateDamageClaimInput): Promise<string> {
  const result = await requireSupabase()
    .from('damage_claims')
    .insert({
      order_id: input.orderId,
      description: input.description,
      estimated_cost: input.estimatedCost ?? null,
      status: 'OPEN',
    })
    .select('id')
    .single();
  return unwrap(result as DbResult<{ id: string }>, 'No se pudo crear el reclamo').id;
}
