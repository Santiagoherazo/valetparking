/**
 * Fachada del puerto de operaciones para la capa de UI.
 *
 * Las vistas importan de aqui (no de `data/operations` ni de Supabase): el
 * adaptador concreto lo decide el contenedor segun el modo.
 */

import { container } from '@/core/container';

export const {
  listServiceOptions,
  listStaffOptions,
  listVehiclesForUser,
  createVehicle,
  createOrder,
  setOrderStatus,
  setOrderItemStatus,
  createInspection,
  addInspectionPhoto,
  createParkingOperation,
  setParkingOperationStatus,
  setSpaceStatus,
  createAssignment,
  setAssignmentStatus,
  createPayment,
  refundPayment,
  createDamageClaim,
} = container.operations;

export type {
  ServiceOption,
  StaffOption,
  VehicleOption,
  CreateVehicleInput,
  CreateOrderItemInput,
  CreateOrderInput,
  CreatedOrder,
  CreateInspectionInput,
  AddInspectionPhotoInput,
  CreateParkingOperationInput,
  CreateAssignmentInput,
  CreatePaymentInput,
  CreateDamageClaimInput,
} from '@/data/operations';
