/**
 * Enums y tipos del dominio Parking & Valet.
 *
 * Fuente: "Parking_Modelo_Datos_y_KPIs" v1.0, secciones 3.1 (diccionario de datos)
 * y 3.4 (estados y transiciones).
 *
 * Los nombres de dominio van en ingles / snake_case segun el hallazgo #1 del
 * documento ("unificar todo en ingles, snake_case y plural").
 */

export const ROLE_CODES = [
  'CLIENT',
  'VALET',
  'DRIVER',
  'CASHIER',
  'SUPERVISOR',
  'SUPER_ADMIN',
] as const;
export type RoleCode = (typeof ROLE_CODES)[number];

/** Roles que representan personal operativo (no clientes ni administradores). */
export const STAFF_ROLE_CODES = ['VALET', 'DRIVER', 'CASHIER'] as const;
/** Roles con capacidad de ver indicadores financiero. */
export const FINANCE_ROLE_CODES = ['CASHIER', 'SUPERVISOR', 'SUPER_ADMIN'] as const;

export const ORDER_STATUSES = [
  'PENDING',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_SOURCES = ['APP', 'WEB', 'WALK_IN', 'PHONE'] as const;
export type OrderSource = (typeof ORDER_SOURCES)[number];

export const ORDER_ITEM_STATUSES = ['ACTIVE', 'CANCELLED', 'COMPLETED'] as const;
export type OrderItemStatus = (typeof ORDER_ITEM_STATUSES)[number];

export const SERVICE_TYPES = ['PARKING', 'VALET', 'DRIVER', 'OTHER'] as const;
export type ServiceType = (typeof SERVICE_TYPES)[number];

export const BILLING_UNITS = ['FIXED', 'HOUR', 'DAY'] as const;
export type BillingUnit = (typeof BILLING_UNITS)[number];

export const VEHICLE_TYPES = ['CAR', 'SUV', 'MOTORCYCLE', 'VAN', 'TRUCK'] as const;
export type VehicleType = (typeof VEHICLE_TYPES)[number];

export const VEHICLE_STATUSES = ['ACTIVE', 'INACTIVE'] as const;
export type VehicleStatus = (typeof VEHICLE_STATUSES)[number];

export const USER_STATUSES = ['ACTIVE', 'SUSPENDED', 'BLOCKED'] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

export const DOCUMENT_TYPES = ['CC', 'CE', 'NIT', 'PASSPORT', 'OTHER'] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

export const SPACE_TYPES = ['STANDARD', 'VIP', 'MOTORCYCLE', 'EV', 'ACCESSIBLE'] as const;
export type SpaceType = (typeof SPACE_TYPES)[number];

export const SPACE_STATUSES = ['AVAILABLE', 'OCCUPIED', 'RESERVED', 'MAINTENANCE'] as const;
export type SpaceStatus = (typeof SPACE_STATUSES)[number];

export const PARKING_OPERATION_STATUSES = [
  'RECEIVED',
  'PARKED',
  'EXIT_REQUESTED',
  'READY_FOR_DELIVERY',
  'DELIVERED',
  'COMPLETED',
  'CANCELLED',
] as const;
export type ParkingOperationStatus = (typeof PARKING_OPERATION_STATUSES)[number];

/** Estados considered "activos" para la regla de ocupacion de un espacio. */
export const ACTIVE_PARKING_OPERATION_STATUSES: readonly ParkingOperationStatus[] = [
  'RECEIVED',
  'PARKED',
  'EXIT_REQUESTED',
  'READY_FOR_DELIVERY',
  'DELIVERED',
];

export const ASSIGNMENT_ROLES = ['VALET', 'DRIVER'] as const;
export type AssignmentRole = (typeof ASSIGNMENT_ROLES)[number];

export const ASSIGNMENT_STATUSES = [
  'PENDING',
  'ASSIGNED',
  'ACCEPTED',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
] as const;
export type AssignmentStatus = (typeof ASSIGNMENT_STATUSES)[number];

export const INSPECTION_TYPES = ['ENTRY', 'EXIT'] as const;
export type InspectionType = (typeof INSPECTION_TYPES)[number];

export const PHOTO_TYPES = [
  'FRONT',
  'BACK',
  'LEFT',
  'RIGHT',
  'INTERIOR',
  'DASHBOARD',
  'OTHER',
] as const;
export type PhotoType = (typeof PHOTO_TYPES)[number];

/** Las 6 fotos requeridas para que una inspeccion se considere completa (KPI I02). */
export const REQUIRED_PHOTO_TYPES: readonly PhotoType[] = [
  'FRONT',
  'BACK',
  'LEFT',
  'RIGHT',
  'INTERIOR',
  'DASHBOARD',
];

export const PAYMENT_METHODS = ['CASH', 'CARD', 'PSE', 'TRANSFER', 'WALLET'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'REFUNDED'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const COUPON_TYPES = ['PERCENT', 'AMOUNT'] as const;
export type CouponType = (typeof COUPON_TYPES)[number];

export const DAMAGE_CLAIM_STATUSES = [
  'OPEN',
  'IN_REVIEW',
  'APPROVED',
  'REJECTED',
  'PAID',
] as const;
export type DamageClaimStatus = (typeof DAMAGE_CLAIM_STATUSES)[number];

/* -------------------------------------------------------------------------- */
/* Transiciones de estado (seccion 3.4)                                        */
/* -------------------------------------------------------------------------- */

export const ORDER_STATUS_TRANSITIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  PENDING: ['IN_PROGRESS', 'CANCELLED'],
  IN_PROGRESS: ['COMPLETED', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: [],
};

export const PARKING_OPERATION_STATUS_TRANSITIONS: Readonly<
  Record<ParkingOperationStatus, readonly ParkingOperationStatus[]>
> = {
  RECEIVED: ['PARKED', 'CANCELLED'],
  PARKED: ['EXIT_REQUESTED', 'CANCELLED'],
  EXIT_REQUESTED: ['READY_FOR_DELIVERY', 'CANCELLED'],
  READY_FOR_DELIVERY: ['DELIVERED', 'CANCELLED'],
  DELIVERED: ['COMPLETED', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: [],
};

export const ASSIGNMENT_STATUS_TRANSITIONS: Readonly<
  Record<AssignmentStatus, readonly AssignmentStatus[]>
> = {
  PENDING: ['ASSIGNED', 'CANCELLED'],
  ASSIGNED: ['ACCEPTED', 'CANCELLED'],
  ACCEPTED: ['IN_PROGRESS', 'CANCELLED'],
  IN_PROGRESS: ['COMPLETED', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: [],
};

export const PAYMENT_STATUS_TRANSITIONS: Readonly<
  Record<PaymentStatus, readonly PaymentStatus[]>
> = {
  PENDING: ['APPROVED', 'REJECTED'],
  APPROVED: ['REFUNDED'],
  REJECTED: [],
  REFUNDED: [],
};

export const SPACE_STATUS_TRANSITIONS: Readonly<Record<SpaceStatus, readonly SpaceStatus[]>> = {
  AVAILABLE: ['RESERVED', 'OCCUPIED', 'MAINTENANCE'],
  RESERVED: ['AVAILABLE', 'OCCUPIED', 'MAINTENANCE'],
  OCCUPIED: ['AVAILABLE', 'MAINTENANCE'],
  MAINTENANCE: ['AVAILABLE', 'RESERVED', 'OCCUPIED'],
};

export const DAMAGE_CLAIM_STATUS_TRANSITIONS: Readonly<
  Record<DamageClaimStatus, readonly DamageClaimStatus[]>
> = {
  OPEN: ['IN_REVIEW'],
  IN_REVIEW: ['APPROVED', 'REJECTED'],
  APPROVED: ['PAID'],
  REJECTED: [],
  PAID: [],
};

/** Indica si `to` es una transicion valida desde `from`. */
export function canTransition<S extends string>(
  transitions: Readonly<Record<S, readonly S[]>>,
  from: S,
  to: S,
): boolean {
  return transitions[from]?.includes(to) ?? false;
}
