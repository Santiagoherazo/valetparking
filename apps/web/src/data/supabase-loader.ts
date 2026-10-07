/**
 * Carga el dataset real desde Supabase y lo mapea a `DemoDataset`.
 *
 * El motor de KPIs y todas las vistas consumen `DemoDataset`, asi que aqui se
 * traduce snake_case -> camelCase y se reagrupan las relaciones (items de
 * orden, fotos de inspeccion, etc.). PostgREST devuelve `numeric` como string:
 * hay que convertir a numero.
 */

import type {
  AssignmentRole,
  AssignmentStatus,
  BillingUnit,
  CouponType,
  DamageClaimStatus,
  DocumentType,
  InspectionType,
  OrderSource,
  OrderStatus,
  ParkingOperationStatus,
  PaymentMethod,
  PaymentStatus,
  PhotoType,
  RoleCode,
  ServiceType,
  SpaceStatus,
  SpaceType,
  UserStatus,
  VehicleType,
} from '@valetparking/shared';
import { requireSupabase } from '@/lib/supabase';
import type {
  DemoAssignment,
  DemoBranch,
  DemoCoupon,
  DemoDataset,
  DemoInspection,
  DemoInspectionPhoto,
  DemoOrder,
  DemoOrderItem,
  DemoOrderStatusEvent,
  DemoParkingOperation,
  DemoPayment,
  DemoRole,
  DemoService,
  DemoServiceRate,
  DemoShift,
  DemoSpace,
  DemoUser,
  DemoVehicle,
  DamageClaim,
  Rating,
} from '@/data/types';

const PAGE_SIZE = 1000;

function num(value: unknown): number {
  if (value === null || value === undefined) return 0;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function numOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function text(value: unknown, fallback = ''): string {
  return value === null || value === undefined ? fallback : String(value);
}

/** Offset en horas de una zona IANA respecto a UTC, aproximado por fecha actual. */
function utcOffsetHours(timezone: string): number {
  try {
    const now = new Date();
    const utc = new Date(now.toLocaleString('en-US', { timeZone: 'UTC' }));
    const local = new Date(now.toLocaleString('en-US', { timeZone: timezone }));
    return Math.round((local.getTime() - utc.getTime()) / 3_600_000);
  } catch {
    return -5;
  }
}

type QueryBuilder = {
  range: (from: number, to: number) => QueryBuilder;
  order: (column: string, opts?: { ascending?: boolean }) => QueryBuilder;
};

/** Trae todas las filas paginando (PostgREST limita a ~1000 por respuesta). */
async function selectAll<R>(
  table: string,
  select = '*',
  refine?: (query: QueryBuilder) => QueryBuilder,
): Promise<R[]> {
  const client = requireSupabase();
  const rows: R[] = [];
  let from = 0;
  for (;;) {
    let query = client.from(table).select(select) as unknown as QueryBuilder;
    // Orden estable obligatorio: sin `order`, PostgREST no garantiza el mismo
    // orden entre paginas y una tabla mayor a PAGE_SIZE (1000) puede duplicar
    // o perder filas entre rangos.
    query = query.order('id', { ascending: true });
    if (refine) query = refine(query);
    query = query.range(from, from + PAGE_SIZE - 1);
    const { data, error } = await (query as unknown as Promise<{
      data: unknown[] | null;
      error: unknown;
    }>);
    if (error) throw error;
    const page = (data ?? []) as R[];
    rows.push(...page);
    if (page.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }
  return rows;
}

/* ------------------------------- Filas crudas ------------------------------ */

interface RawRole {
  id: string;
  code: RoleCode;
  name: string;
}

interface RawBranch {
  id: string;
  code: string;
  name: string;
  city: string | null;
  address: string | null;
  total_capacity: number;
  timezone: string;
}

interface RawUser {
  id: string;
  role_id: string;
  branch_id: string | null;
  name: string;
  last_name: string;
  document_type: DocumentType | null;
  document_number: string | null;
  email: string;
  phone: string | null;
  status: UserStatus;
  created_at: string;
  last_login_at: string | null;
  roles: { code: RoleCode } | null;
}

interface RawVehicle {
  id: string;
  user_id: string;
  plate: string;
  brand: string | null;
  model: string | null;
  year: number | null;
  color: string | null;
  vehicle_type: VehicleType;
  status: 'ACTIVE' | 'INACTIVE';
}

interface RawService {
  id: string;
  code: string;
  name: string;
  description: string | null;
  service_type: ServiceType;
  billing_unit: BillingUnit;
  price: number | string;
  tax_rate: number | string;
  is_active: boolean;
}

interface RawServiceRate {
  id: string;
  service_id: string;
  branch_id: string | null;
  vehicle_type: VehicleType | null;
  price: number | string;
  valid_from: string;
  valid_to: string | null;
}

interface RawCoupon {
  id: string;
  code: string;
  type: CouponType;
  value: number | string;
  valid_from: string;
  valid_to: string | null;
  max_uses: number | null;
  is_active: boolean;
}

interface RawSpace {
  id: string;
  branch_id: string;
  code: string;
  zone: string | null;
  floor: number | null;
  space_type: SpaceType;
  status: SpaceStatus;
}

interface RawOrderItem {
  id: string;
  order_id: string;
  service_id: string;
  quantity: number;
  unit_price: number | string;
  discount: number | string;
  subtotal: number | string;
  status: 'ACTIVE' | 'COMPLETED' | 'CANCELLED';
}

interface RawOrder {
  id: string;
  order_number: string;
  branch_id: string;
  user_id: string;
  vehicle_id: string;
  station_id: string | null;
  received_by: string | null;
  delivered_by: string | null;
  delivery_assigned_to: string | null;
  coupon_id: string | null;
  status: OrderStatus;
  source: OrderSource;
  subtotal: number | string;
  discount: number | string;
  tax: number | string;
  total: number | string;
  cancel_reason: string | null;
  requested_at: string | null;
  completed_at: string | null;
  cancelled_at: string | null;
  created_at: string;
  order_items: RawOrderItem[] | null;
}

interface RawHistory {
  id: string;
  order_id: string;
  from_status: OrderStatus | null;
  to_status: OrderStatus;
  changed_at: string;
  users: { name: string; last_name: string } | null;
}

interface RawPayment {
  id: string;
  order_id: string;
  amount: number | string;
  tip: number | string | null;
  method: PaymentMethod;
  status: PaymentStatus;
  reference: string;
  refunded_amount: number | string;
  paid_at: string | null;
  refunded_at: string | null;
  created_at: string;
}

interface RawOperation {
  id: string;
  order_item_id: string;
  parking_space_id: string | null;
  vehicle_id: string;
  ticket_code: string | null;
  entry_at: string | null;
  parked_at: string | null;
  exit_requested_at: string | null;
  ready_at: string | null;
  exit_at: string | null;
  billed_minutes: number | null;
  status: ParkingOperationStatus;
  order_items: { order_id: string } | null;
}

interface RawAssignment {
  id: string;
  order_item_id: string;
  staff_id: string;
  assignment_role: AssignmentRole;
  status: AssignmentStatus;
  assigned_at: string | null;
  accepted_at: string | null;
  started_at: string | null;
  finished_at: string | null;
  reject_reason: string | null;
  order_items: { order_id: string } | null;
}

interface RawPhoto {
  id: string;
  inspection_id: string;
  photo_type: PhotoType;
  photo_url: string;
}

interface RawInspection {
  id: string;
  order_id: string;
  vehicle_id: string;
  inspected_by: string | null;
  inspection_type: InspectionType;
  mileage: number | null;
  fuel_level: number | string | null;
  has_damage: boolean;
  customer_signed: boolean;
  observations: string | null;
  created_at: string;
  vehicle_inspection_photos: RawPhoto[] | null;
}

interface RawDamageClaim {
  id: string;
  order_id: string;
  description: string;
  estimated_cost: number | string | null;
  paid_cost: number | string | null;
  status: DamageClaimStatus;
  opened_at: string;
  resolved_at: string | null;
}

interface RawRating {
  id: string;
  order_id: string;
  user_id: string;
  staff_id: string | null;
  score: number;
  nps: number | null;
  comment: string | null;
  created_at: string;
}

interface RawShift {
  id: string;
  code: string;
  name: string;
  start_time: string;
  end_time: string;
  is_active: boolean;
}

/* -------------------------------- Mapeadores ------------------------------ */

function mapOrderItem(row: RawOrderItem): DemoOrderItem {
  return {
    id: row.id,
    orderId: row.order_id,
    serviceId: row.service_id,
    quantity: row.quantity,
    unitPrice: num(row.unit_price),
    discount: num(row.discount),
    subtotal: num(row.subtotal),
    status: row.status,
  };
}

export async function loadSupabaseDataset(): Promise<DemoDataset> {
  const [
    roles,
    branches,
    users,
    vehicles,
    services,
    serviceRates,
    coupons,
    spaces,
    orders,
    history,
    payments,
    operations,
    assignments,
    inspections,
    damageClaims,
    ratings,
    shifts,
  ] = await Promise.all([
    selectAll<RawRole>('roles', 'id, code, name'),
    selectAll<RawBranch>('branches', 'id, code, name, city, address, total_capacity, timezone'),
    selectAll<RawUser>(
      'users',
      'id, role_id, branch_id, name, last_name, document_type, document_number, email, phone, status, created_at, last_login_at, roles!users_role_id_fkey(code)',
    ),
    selectAll<RawVehicle>(
      'vehicles',
      'id, user_id, plate, brand, model, year, color, vehicle_type, status',
    ),
    selectAll<RawService>(
      'services',
      'id, code, name, description, service_type, billing_unit, price, tax_rate, is_active',
    ),
    selectAll<RawServiceRate>(
      'service_rates',
      'id, service_id, branch_id, vehicle_type, price, valid_from, valid_to',
    ),
    selectAll<RawCoupon>(
      'coupons',
      'id, code, type, value, valid_from, valid_to, max_uses, is_active',
    ),
    selectAll<RawSpace>(
      'parking_spaces',
      'id, branch_id, code, zone, floor, space_type, status',
    ),
    selectAll<RawOrder>(
      'orders',
      'id, order_number, branch_id, user_id, vehicle_id, station_id, received_by, delivered_by, delivery_assigned_to, coupon_id, status, source, subtotal, discount, tax, total, cancel_reason, requested_at, completed_at, cancelled_at, created_at, order_items(id, order_id, service_id, quantity, unit_price, discount, subtotal, status)',
    ),
    selectAll<RawHistory>(
      'order_status_history',
      'id, order_id, from_status, to_status, changed_at, users(name, last_name)',
    ),
    selectAll<RawPayment>(
      'payments',
      'id, order_id, amount, tip, method, status, reference, refunded_amount, paid_at, refunded_at, created_at',
    ),
    selectAll<RawOperation>(
      'parking_operations',
      'id, order_item_id, parking_space_id, vehicle_id, ticket_code, entry_at, parked_at, exit_requested_at, ready_at, exit_at, billed_minutes, status, order_items(order_id)',
    ),
    selectAll<RawAssignment>(
      'service_assignments',
      'id, order_item_id, staff_id, assignment_role, status, assigned_at, accepted_at, started_at, finished_at, reject_reason, order_items(order_id)',
    ),
    selectAll<RawInspection>(
      'vehicle_inspections',
      'id, order_id, vehicle_id, inspected_by, inspection_type, mileage, fuel_level, has_damage, customer_signed, observations, created_at, vehicle_inspection_photos(id, inspection_id, photo_type, photo_url)',
    ),
    selectAll<RawDamageClaim>(
      'damage_claims',
      'id, order_id, description, estimated_cost, paid_cost, status, opened_at, resolved_at',
    ),
    selectAll<RawRating>('ratings', 'id, order_id, user_id, staff_id, score, nps, comment, created_at'),
    selectAll<RawShift>('shift_schedules', 'id, code, name, start_time, end_time, is_active'),
  ]);

  const mappedRoles: DemoRole[] = roles.map((r) => ({ id: r.id, code: r.code, name: r.name }));

  const mappedBranches: DemoBranch[] = branches.map((b) => ({
    id: b.id,
    code: b.code,
    name: b.name,
    city: text(b.city),
    address: text(b.address),
    totalCapacity: b.total_capacity,
    timezone: b.timezone,
    utcOffsetHours: utcOffsetHours(b.timezone),
  }));

  const mappedUsers: DemoUser[] = users.map((u) => ({
    id: u.id,
    role: u.roles?.code ?? 'CUSTOMER',
    branchId: u.branch_id,
    name: u.name,
    lastName: u.last_name,
    email: u.email,
    phone: u.phone,
    documentType: (u.document_type ?? 'CC') as DocumentType,
    documentNumber: text(u.document_number),
    status: u.status,
    createdAt: u.created_at,
    lastLoginAt: u.last_login_at,
  }));

  const mappedVehicles: DemoVehicle[] = vehicles.map((v) => ({
    id: v.id,
    userId: v.user_id,
    plate: v.plate,
    brand: text(v.brand),
    model: text(v.model),
    year: v.year ?? 0,
    color: text(v.color),
    vehicleType: v.vehicle_type,
    status: v.status,
  }));

  const mappedServices: DemoService[] = services.map((s) => ({
    id: s.id,
    code: s.code,
    name: s.name,
    description: text(s.description),
    serviceType: s.service_type,
    billingUnit: s.billing_unit,
    price: num(s.price),
    taxRate: num(s.tax_rate),
    isActive: s.is_active,
  }));

  const mappedServiceRates: DemoServiceRate[] = serviceRates.map((r) => ({
    id: r.id,
    serviceId: r.service_id,
    branchId: r.branch_id,
    vehicleType: r.vehicle_type,
    price: num(r.price),
    validFrom: r.valid_from,
    validTo: r.valid_to,
  }));

  const mappedCoupons: DemoCoupon[] = coupons.map((c) => ({
    id: c.id,
    code: c.code,
    type: c.type,
    value: num(c.value),
    validFrom: c.valid_from,
    validTo: c.valid_to,
    maxUses: c.max_uses,
    isActive: c.is_active,
  }));

  const mappedSpaces: DemoSpace[] = spaces.map((s) => ({
    id: s.id,
    branchId: s.branch_id,
    code: s.code,
    zone: text(s.zone, 'S/N'),
    floor: s.floor ?? 0,
    spaceType: s.space_type,
    status: s.status,
  }));

  const mappedOrders: DemoOrder[] = orders.map((o) => ({
    id: o.id,
    orderNumber: o.order_number,
    branchId: o.branch_id,
    userId: o.user_id,
    vehicleId: o.vehicle_id,
    stationId: o.station_id,
    receivedBy: o.received_by,
    deliveredBy: o.delivered_by,
    deliveryAssignedTo: o.delivery_assigned_to,
    couponId: o.coupon_id,
    status: o.status,
    source: o.source,
    subtotal: num(o.subtotal),
    discount: num(o.discount),
    tax: num(o.tax),
    total: num(o.total),
    cancelReason: o.cancel_reason,
    requestedAt: o.requested_at,
    completedAt: o.completed_at,
    cancelledAt: o.cancelled_at,
    createdAt: o.created_at,
    items: (o.order_items ?? []).map(mapOrderItem),
  }));

  const mappedHistory: DemoOrderStatusEvent[] = history.map((h) => ({
    id: h.id,
    orderId: h.order_id,
    fromStatus: h.from_status,
    toStatus: h.to_status,
    changedAt: h.changed_at,
    changedByName: h.users ? `${h.users.name} ${h.users.last_name}` : null,
  }));

  const mappedPayments: DemoPayment[] = payments.map((p) => ({
    id: p.id,
    orderId: p.order_id,
    amount: num(p.amount),
    tip: num(p.tip),
    method: p.method,
    status: p.status,
    reference: p.reference,
    refundedAmount: num(p.refunded_amount),
    paidAt: p.paid_at,
    refundedAt: p.refunded_at,
    createdAt: p.created_at,
  }));

  const mappedOperations: DemoParkingOperation[] = operations.map((o) => ({
    id: o.id,
    orderItemId: o.order_item_id,
    orderId: o.order_items?.order_id ?? '',
    parkingSpaceId: o.parking_space_id,
    vehicleId: o.vehicle_id,
    ticketCode: o.ticket_code,
    entryAt: o.entry_at,
    parkedAt: o.parked_at,
    exitRequestedAt: o.exit_requested_at,
    readyAt: o.ready_at,
    exitAt: o.exit_at,
    billedMinutes: o.billed_minutes,
    status: o.status,
  }));

  const mappedAssignments: DemoAssignment[] = assignments.map((a) => ({
    id: a.id,
    orderItemId: a.order_item_id,
    orderId: a.order_items?.order_id ?? '',
    staffId: a.staff_id,
    assignmentRole: a.assignment_role,
    status: a.status,
    assignedAt: a.assigned_at,
    acceptedAt: a.accepted_at,
    startedAt: a.started_at,
    finishedAt: a.finished_at,
    rejectReason: a.reject_reason,
  }));

  const mappedInspections: DemoInspection[] = inspections.map((i) => ({
    id: i.id,
    orderId: i.order_id,
    vehicleId: i.vehicle_id,
    inspectedBy: i.inspected_by,
    inspectionType: i.inspection_type,
    mileage: i.mileage,
    fuelLevel: numOrNull(i.fuel_level),
    hasDamage: i.has_damage,
    customerSigned: i.customer_signed,
    observations: i.observations,
    createdAt: i.created_at,
    photos: (i.vehicle_inspection_photos ?? []).map<DemoInspectionPhoto>((p) => ({
      id: p.id,
      inspectionId: p.inspection_id,
      photoType: p.photo_type,
      photoUrl: p.photo_url,
    })),
  }));

  const mappedDamageClaims: DamageClaim[] = damageClaims.map((d) => ({
    id: d.id,
    orderId: d.order_id,
    description: d.description,
    estimatedCost: numOrNull(d.estimated_cost),
    paidCost: numOrNull(d.paid_cost),
    status: d.status,
    openedAt: d.opened_at,
    resolvedAt: d.resolved_at,
  }));

  const mappedRatings: Rating[] = ratings.map((r) => ({
    id: r.id,
    orderId: r.order_id,
    userId: r.user_id,
    staffId: r.staff_id,
    score: r.score,
    nps: r.nps ?? r.score,
    comment: r.comment,
    createdAt: r.created_at,
  }));

  const mappedShifts: DemoShift[] = shifts.map((s) => ({
    id: s.id,
    code: s.code,
    name: s.name,
    startTime: s.start_time.slice(0, 5),
    endTime: s.end_time.slice(0, 5),
    isActive: s.is_active,
  }));

  return {
    roles: mappedRoles,
    branches: mappedBranches,
    users: mappedUsers,
    vehicles: mappedVehicles,
    services: mappedServices,
    serviceRates: mappedServiceRates,
    coupons: mappedCoupons,
    spaces: mappedSpaces,
    orders: mappedOrders,
    orderStatusHistory: mappedHistory,
    payments: mappedPayments,
    parkingOperations: mappedOperations,
    assignments: mappedAssignments,
    inspections: mappedInspections,
    damageClaims: mappedDamageClaims,
    ratings: mappedRatings,
    shifts: mappedShifts,
  };
}
