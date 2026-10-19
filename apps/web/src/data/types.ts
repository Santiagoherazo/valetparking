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

export interface DemoRole {
  id: string;
  code: RoleCode;
  name: string;
}

export interface DemoBranch {
  id: string;
  code: string;
  name: string;
  city: string;
  address: string;
  totalCapacity: number;
  timezone: string;
  /** Zona horaria IANA, usada para alinear los picos por hora local. */
  utcOffsetHours: number;
}

export interface DemoUser {
  id: string;
  /** Rol primario (espacio de trabajo por defecto). */
  role: RoleCode;
  /** Todos los roles habilitados: primario + adicionales. */
  roles: RoleCode[];
  branchId: string | null;
  name: string;
  lastName: string;
  email: string;
  phone: string | null;
  documentType: DocumentType;
  documentNumber: string;
  status: UserStatus;
  createdAt: string;
  lastLoginAt: string | null;
}

/**
 * Cliente del negocio, separado de `users` (que ahora es solo personal con
 * acceso). Las ordenes, vehiculos y calificaciones siguen apuntando a su
 * `userId`, que en la base es el `customer_id`.
 */
export interface DemoCustomer {
  id: string;
  branchId: string | null;
  name: string;
  lastName: string;
  email: string | null;
  phone: string;
  documentType: DocumentType | null;
  documentNumber: string | null;
  status: UserStatus;
  createdAt: string;
}

export interface DemoVehicle {
  id: string;
  userId: string;
  plate: string;
  brand: string;
  model: string;
  year: number;
  color: string;
  vehicleType: VehicleType;
  status: 'ACTIVE' | 'INACTIVE';
}

export interface DemoService {
  id: string;
  code: string;
  name: string;
  description: string;
  serviceType: ServiceType;
  billingUnit: BillingUnit;
  price: number;
  taxRate: number;
  isActive: boolean;
}

export interface DemoServiceRate {
  id: string;
  serviceId: string;
  branchId: string | null;
  vehicleType: VehicleType | null;
  price: number;
  validFrom: string;
  validTo: string | null;
}

export interface DemoCoupon {
  id: string;
  code: string;
  type: CouponType;
  value: number;
  validFrom: string;
  validTo: string | null;
  maxUses: number | null;
  isActive: boolean;
}

export interface DemoSpace {
  id: string;
  branchId: string;
  code: string;
  zone: string;
  floor: number;
  spaceType: SpaceType;
  status: SpaceStatus;
}

export interface DemoOrderItem {
  id: string;
  orderId: string;
  serviceId: string;
  quantity: number;
  unitPrice: number;
  discount: number;
  subtotal: number;
  status: 'ACTIVE' | 'COMPLETED' | 'CANCELLED';
}

export interface DemoOrder {
  id: string;
  orderNumber: string;
  branchId: string;
  userId: string;
  vehicleId: string;
  stationId?: string | null;
  destinationStationId?: string | null;
  /** Parqueadero elegido en el ingreso del banco (el valet puede cambiarlo). */
  parkingLotId?: string | null;
  deliveryLocation?: string | null;
  paymentDelegatedTo?: string | null;
  /** Quien cobra al entregar: BANK (banco) o DELIVERER (valet que entregue). */
  paymentOwner?: 'BANK' | 'DELIVERER';
  sectorId?: string | null;
  receivedBy?: string | null;
  deliveredBy?: string | null;
  deliveryAssignedTo?: string | null;
  couponId: string | null;
  status: OrderStatus;
  source: OrderSource;
  subtotal: number;
  discount: number;
  tax: number;
  total: number;
  cancelReason: string | null;
  requestedAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  createdAt: string;
  items: DemoOrderItem[];
}

export interface DemoOrderStatusEvent {
  id: string;
  orderId: string;
  fromStatus: OrderStatus | null;
  toStatus: OrderStatus;
  changedAt: string;
  changedByName: string | null;
}

export interface DemoPayment {
  id: string;
  orderId: string;
  amount: number;
  tip: number;
  method: PaymentMethod;
  status: PaymentStatus;
  reference: string;
  refundedAmount: number;
  paidAt: string | null;
  refundedAt: string | null;
  createdAt: string;
}

export interface DemoParkingOperation {
  id: string;
  orderItemId: string;
  orderId: string;
  parkingSpaceId: string | null;
  parkingLotId?: string | null;
  vehicleId: string;
  ticketCode: string | null;
  entryAt: string | null;
  parkedAt: string | null;
  exitRequestedAt: string | null;
  readyAt: string | null;
  exitAt: string | null;
  billedMinutes: number | null;
  status: ParkingOperationStatus;
}

export interface DemoTrackingEvent {
  id: string;
  orderId: string | null;
  branchId: string | null;
  userId: string | null;
  parkingLotId: string | null;
  stationId: string | null;
  eventType: 'ENTER' | 'EXIT';
  latitude: number | null;
  longitude: number | null;
  accuracyM: number | null;
  distanceM: number | null;
  occurredAt: string;
}

export interface DemoAssignment {  id: string;
  orderItemId: string;
  orderId: string;
  staffId: string;
  assignmentRole: AssignmentRole;
  status: AssignmentStatus;
  assignedAt: string | null;
  acceptedAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  rejectReason: string | null;
}

export interface DemoInspectionPhoto {
  id: string;
  inspectionId: string;
  photoType: PhotoType;
  photoUrl: string;
}

export interface DemoInspection {
  id: string;
  orderId: string;
  vehicleId: string;
  inspectedBy: string | null;
  inspectionType: InspectionType;
  mileage: number | null;
  fuelLevel: number | null;
  hasDamage: boolean;
  customerSigned: boolean;
  observations: string | null;
  createdAt: string;
  photos: DemoInspectionPhoto[];
}

export interface DamageClaim {
  id: string;
  orderId: string;
  description: string;
  estimatedCost: number | null;
  paidCost: number | null;
  status: DamageClaimStatus;
  openedAt: string;
  resolvedAt: string | null;
}

export interface Rating {
  id: string;
  orderId: string;
  userId: string;
  staffId: string | null;
  score: number;
  nps: number | null;
  comment: string | null;
  createdAt: string;
}

export interface DemoShift {
  id: string;
  code: string;
  name: string;
  startTime: string;
  endTime: string;
  isActive: boolean;
}

export interface DemoModule {
  id: string;
  key: string;
  label: string;
  description: string | null;
  icon: string | null;
  sortOrder: number;
  isActive: boolean;
  isSystem: boolean;
  /** Codigos de rol que ven el modulo. */
  roles: string[];
}

export interface DemoDataset {
  roles: DemoRole[];
  branches: DemoBranch[];
  users: DemoUser[];
  customers: DemoCustomer[];
  vehicles: DemoVehicle[];
  services: DemoService[];
  serviceRates: DemoServiceRate[];
  coupons: DemoCoupon[];
  spaces: DemoSpace[];
  orders: DemoOrder[];
  orderStatusHistory: DemoOrderStatusEvent[];
  payments: DemoPayment[];
  parkingOperations: DemoParkingOperation[];
  assignments: DemoAssignment[];
  inspections: DemoInspection[];
  damageClaims: DamageClaim[];
  ratings: Rating[];
  shifts: DemoShift[];
  tracking: DemoTrackingEvent[];
  modules: DemoModule[];
  /** Configuracion global (clave → valor) editable por DEVELOPER. */
  settings?: Record<string, string>;
}

export const ACTIVE_OPERATION_STATUSES: readonly ParkingOperationStatus[] = [
  'RECEIVED',
  'PARKED',
  'EXIT_REQUESTED',
  'READY_FOR_DELIVERY',
  'DELIVERED',
];

export const ORDER_STATUS_FLOW: readonly OrderStatus[] = [
  'PENDING',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
];

export const OPERATION_STATUS_FLOW: readonly ParkingOperationStatus[] = [
  'RECEIVED',
  'PARKED',
  'EXIT_REQUESTED',
  'READY_FOR_DELIVERY',
  'DELIVERED',
  'COMPLETED',
  'CANCELLED',
];

export const ASSIGNMENT_STATUS_FLOW: readonly AssignmentStatus[] = [
  'PENDING',
  'ASSIGNED',
  'ACCEPTED',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
];
