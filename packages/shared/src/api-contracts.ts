/**
 * Contratos de API compartidos entre el backend NestJS y el frontend Vue.
 *
 * Las formas de request/response viven aquí para que ambos extremos compilen
 * contra la misma definición y no se desincronicen.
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
} from './enums';
import type { KpiFrequency } from './kpi-catalog';

/* ------------------------------- Respuestas ------------------------------ */

export interface ApiErrorBody {
  statusCode: number;
  error: string;
  message: string | string[];
  path: string;
  timestamp: string;
}

export interface Paginated<T> {
  data: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface PageQuery {
  page?: number;
  pageSize?: number;
  search?: string;
}

export interface DateRangeQuery extends PageQuery {
  from?: string;
  to?: string;
  branchId?: string;
}

export interface IdParam {
  id: string;
}

/* ---------------------------------- Auth --------------------------------- */

export interface AuthProfile {
  userId: string;
  email: string;
  /** Rol primario (espacio de trabajo por defecto). */
  role: RoleCode;
  /** Todos los roles habilitados: primario + adicionales. */
  roles: RoleCode[];
  branchId: string | null;
  fullName: string;
  status: UserStatus;
}

export interface AuthSessionResponse {
  accessToken: string;
  expiresAt: number;
  profile: AuthProfile;
}

export interface LoginBody {
  email: string;
  password: string;
}

export interface RegisterBody {
  email: string;
  password: string;
  name: string;
  lastName: string;
  documentType: DocumentType;
  documentNumber: string;
  phone?: string;
  branchId?: string;
}

/* -------------------------------- Catalogo -------------------------------- */

export interface RoleDto {
  id: string;
  code: RoleCode;
  name: string;
  isActive: boolean;
}

export interface BranchDto {
  id: string;
  code: string;
  name: string;
  city: string | null;
  address: string | null;
  totalCapacity: number;
  timezone: string;
  isActive: boolean;
}

export interface ServiceDto {
  id: string;
  code: string;
  name: string;
  description: string | null;
  serviceType: ServiceType;
  billingUnit: BillingUnit;
  price: number;
  taxRate: number;
  isActive: boolean;
}

export interface CouponDto {
  id: string;
  code: string;
  type: CouponType;
  value: number;
  validFrom: string;
  validTo: string | null;
  maxUses: number | null;
  isActive: boolean;
}

/* --------------------------------- Órdenes -------------------------------- */

export interface OrderSummaryDto {
  id: string;
  orderNumber: string;
  status: OrderStatus;
  source: OrderSource;
  total: number;
  customerName: string;
  vehiclePlate: string | null;
  branchName: string;
  createdAt: string;
  completedAt: string | null;
}

export interface OrderItemDto {
  id: string;
  serviceId: string;
  serviceCode: string;
  serviceName: string;
  serviceType: ServiceType;
  billingUnit: BillingUnit;
  quantity: number;
  unitPrice: number;
  discount: number;
  subtotal: number;
  status: string;
}

export interface OrderDetailDto extends OrderSummaryDto {
  subtotal: number;
  discount: number;
  tax: number;
  cancelReason: string | null;
  requestedAt: string | null;
  cancelledAt: string | null;
  vehicle: VehicleDto | null;
  coupon: CouponDto | null;
  items: OrderItemDto[];
  statusHistory: OrderStatusHistoryDto[];
  inspections: InspectionDto[];
  payments: PaymentDto[];
}

export interface OrderStatusHistoryDto {
  id: string;
  fromStatus: OrderStatus | null;
  toStatus: OrderStatus;
  changedAt: string;
  changedByName: string | null;
}

export interface CreateOrderBody {
  userId?: string;
  vehicleId: string;
  branchId: string;
  couponCode?: string;
  source: OrderSource;
  items: CreateOrderItemBody[];
  requestedAt?: string;
}

export interface CreateOrderItemBody {
  serviceId: string;
  quantity: number;
}

export interface ChangeOrderStatusBody {
  status: OrderStatus;
  reason?: string;
}

/* -------------------------------- Parqueo --------------------------------- */

export interface ParkingSpaceDto {
  id: string;
  branchId: string;
  code: string;
  zone: string | null;
  floor: number | null;
  spaceType: SpaceType;
  status: SpaceStatus;
}

export interface ParkingOperationDto {
  id: string;
  orderItemId: string;
  orderId: string;
  orderNumber: string;
  parkingSpaceId: string | null;
  spaceCode: string | null;
  plate: string | null;
  ticketCode: string | null;
  entryAt: string | null;
  parkedAt: string | null;
  exitRequestedAt: string | null;
  readyAt: string | null;
  exitAt: string | null;
  billedMinutes: number | null;
  status: ParkingOperationStatus;
}

export interface StartParkingBody {
  orderItemId: string;
  vehicleId: string;
  parkingSpaceId?: string;
  ticketCode?: string;
  entryAt?: string;
}

export interface ChangeParkingStatusBody {
  status: ParkingOperationStatus;
  parkingSpaceId?: string;
}

/* -------------------------------- Asignaciones ----------------------------- */

export interface ServiceAssignmentDto {
  id: string;
  orderItemId: string;
  orderId: string;
  orderNumber: string;
  staffId: string;
  staffName: string;
  assignmentRole: AssignmentRole;
  status: AssignmentStatus;
  assignedAt: string | null;
  acceptedAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  rejectReason: string | null;
}

export interface CreateAssignmentBody {
  orderItemId: string;
  staffId: string;
  assignmentRole: AssignmentRole;
}

export interface ChangeAssignmentStatusBody {
  status: AssignmentStatus;
  reason?: string;
}

/* --------------------------------- Pagos ---------------------------------- */

export interface PaymentDto {
  id: string;
  orderId: string;
  orderNumber: string;
  amount: number;
  method: PaymentMethod;
  status: PaymentStatus;
  reference: string;
  refundedAmount: number;
  paidAt: string | null;
  refundedAt: string | null;
  createdAt: string;
}

export interface CreatePaymentBody {
  orderId: string;
  amount: number;
  method: PaymentMethod;
  reference: string;
  paidAt?: string;
}

export interface RefundPaymentBody {
  amount: number;
  reason?: string;
}

/* ------------------------------ Inspecciones ------------------------------ */

export interface InspectionPhotoDto {
  id: string;
  photoType: PhotoType;
  photoUrl: string;
  createdAt: string;
}

export interface InspectionDto {
  id: string;
  orderId: string;
  vehicleId: string;
  inspectionType: InspectionType;
  mileage: number | null;
  fuelLevel: number | null;
  hasDamage: boolean;
  customerSigned: boolean;
  observations: string | null;
  inspectedByName: string | null;
  createdAt: string;
  photos: InspectionPhotoDto[];
}

export interface CreateInspectionBody {
  orderId: string;
  inspectionType: InspectionType;
  mileage?: number;
  fuelLevel?: number;
  hasDamage?: boolean;
  customerSigned?: boolean;
  observations?: string;
  photos?: CreateInspectionPhotoBody[];
}

export interface CreateInspectionPhotoBody {
  photoType: PhotoType;
  photoUrl: string;
}

/* -------------------------------- Vehículos -------------------------------- */

export interface VehicleDto {
  id: string;
  userId: string;
  plate: string;
  brand: string | null;
  model: string | null;
  year: number | null;
  color: string | null;
  vehicleType: VehicleType;
  status: string;
}

export interface CreateVehicleBody {
  userId?: string;
  plate: string;
  brand?: string;
  model?: string;
  year?: number;
  color?: string;
  vehicleType: VehicleType;
}

/* -------------------------------- Reclamos --------------------------------- */

export interface DamageClaimDto {
  id: string;
  orderId: string;
  orderNumber: string;
  description: string;
  estimatedCost: number | null;
  paidCost: number | null;
  status: DamageClaimStatus;
  openedAt: string;
  resolvedAt: string | null;
}

export interface CreateDamageClaimBody {
  orderId: string;
  entryInspectionId?: string;
  exitInspectionId?: string;
  description: string;
  estimatedCost?: number;
}

/* ---------------------------------- KPIs ----------------------------------- */

export interface KpiMetaDto {
  id: string;
  category: string;
  categoryLabel: string;
  name: string;
  formula: string;
  sources: string[];
  frequency: KpiFrequency;
  frequencyLabel: string;
  requiresNewFields: boolean;
  phase: number;
  view: string;
  implemented: boolean;
}

export interface KpiValueDto {
  kpiId: string;
  name: string;
  view: string;
  frequency: KpiFrequency;
  unit: 'CURRENCY' | 'PERCENT' | 'COUNT' | 'MINUTES' | 'HOURS' | 'RATIO' | 'SCORE';
  value: number | null;
  previousValue?: number | null;
  deltaPct?: number | null;
  label?: string | null;
}

export interface KpiSeriesPointDto {
  bucket: string;
  value: number | null;
  secondaryValue?: number | null;
  label?: string | null;
}

export interface KpiSeriesDto {
  kpiId: string;
  name: string;
  unit: KpiValueDto['unit'];
  points: KpiSeriesPointDto[];
}

export interface KpiResponse {
  kpi: KpiMetaDto;
  value: KpiValueDto | null;
  series: KpiSeriesDto | null;
}

export interface KpiCategorySummaryDto {
  category: string;
  label: string;
  total: number;
  implemented: number;
  pending: number;
}
