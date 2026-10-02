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
  getRoleIdByCode,
  findCustomerByPhone,
  createCustomer,
  listWorkPoints,
  createWorkPoint,
  updateWorkPoint,
  adminUsers,
  createVehicle,
  findVehicleByPlate,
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
  uploadOrderMedia,
  saveSignature,
  listOrderMedia,
  listServices,
  createService,
  updateService,
  listUserWorkPoints,
  setUserWorkPoints,
} = container.operations;

export type {
  ServiceOption,
  StaffOption,
  VehicleOption,
  CustomerOption,
  CreateCustomerInput,
  WorkPointOption,
  WorkPointInput,
  WorkPointPatch,
  AdminUserAction,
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
  MediaKind,
  MediaType,
  OrderMediaItem,
  UploadOrderMediaInput,
  ServiceRecord,
  ServiceInput,
  ServicePatch,
  UserWorkPointLink,
} from '@/data/operations';
