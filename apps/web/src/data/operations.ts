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
  DocumentType,
  InspectionType,
  OrderSource,
  OrderStatus,
  ParkingOperationStatus,
  PaymentMethod,
  PhotoType,
  VehicleType,
} from '@valetparking/shared';
import { describeError, requireSupabase } from '@/lib/supabase';
import { compressImage, mediaProblem } from '@/lib/media';
import {
  addLocalCustomer,
  addLocalVehicle,
  blobPut,
  enqueue,
  isNetworkFailure,
  listLocalCustomers,
  listLocalVehicles,
  markOffline,
  markOnline,
  orderNumberForNewOrder,
  pendingMediaForOrder,
} from '@/lib/offline';
import { listRoleIdCache, rememberRoleIds } from '@/lib/offline/local';
import type { DemoDataset } from '@/data/types';

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/** Dataset en memoria (ya hidratado de la cache si la red fallo). */
async function liveDataset(): Promise<DemoDataset> {
  const { useDataStore } = await import('@/stores/data');
  return useDataStore().dataset;
}

function clientId(): string {
  return crypto.randomUUID();
}

/** Encola un INSERT del outbox (los padres siempre van antes que los hijos). */
async function queueCreate(
  table: string,
  payload: Record<string, unknown>,
  extra?: { needsRenumber?: boolean },
): Promise<string> {
  const id = (payload.id as string) ?? clientId();
  await enqueue({
    id,
    kind: 'CREATE',
    table,
    payload: { ...payload, id },
    createdAt: new Date().toISOString(),
    needsRenumber: extra?.needsRenumber,
  });
  return id;
}

/** Encola un UPDATE del outbox (idempotente: se reaplica sobre la misma fila). */
async function queueUpdate(
  table: string,
  rowId: string,
  payload: Record<string, unknown>,
): Promise<void> {
  await enqueue({
    id: rowId,
    kind: 'UPDATE',
    table,
    payload,
    rowId,
    createdAt: new Date().toISOString(),
  });
}

/**
 * Encola una subida de media: primero se guarda el blob en IndexedDB y despues
 * se registra la operacion, para que el sync suba el archivo con su fila.
 */
async function queueMedia(
  table: 'order_media' | 'vehicle_inspection_photos',
  payload: Record<string, unknown>,
  file: File,
): Promise<string> {
  const id = clientId();
  const mediaId = clientId();
  await blobPut(mediaId, file);
  await enqueue({
    id,
    kind: 'MEDIA',
    table,
    payload,
    mediaId,
    createdAt: new Date().toISOString(),
  });
  // La URL local le permite a la vista mostrar la evidencia apenas se captura.
  return URL.createObjectURL(file);
}

/** PostgREST puede devolver una relacion como objeto o como arreglo. */
function roleCode(value: unknown): string {
  if (Array.isArray(value)) return ((value[0] as { code?: string } | undefined)?.code) ?? '';
  return (value as { code?: string } | null)?.code ?? '';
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

/**
 * Un update no falla cuando RLS no deja ver la fila: devuelve 0 filas y la app
 * creeria que guardo. AQUI eso se vuelve error visible, para que una entrega a
 * medias (item sin completar, orden sin `delivered_by`, cobro sin completar la
 * orden) nunca se cuente como exito.
 */
function unwrapUpdated(result: DbResult<{ id: string }[]>, context: string): void {
  const rows = unwrap(result, context);
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error(`${context}: sin permiso sobre esa sede`);
  }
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
  /** Rol primario (para mostrar). */
  role: string;
  /** Todos los roles habilitados (primario + adicionales). */
  roles: string[];
  branchId: string | null;
}

export async function listStaffOptions(branchId?: string | null): Promise<StaffOption[]> {
  let query = requireSupabase()
    .from('users')
    .select('id, name, last_name, branch_id, status, roles!users_role_id_fkey(code)')
    .order('name', { ascending: true });
  if (branchId) query = query.eq('branch_id', branchId);
  const [{ data, error }, { data: extraRows }] = await Promise.all([
    query,
    requireSupabase().from('user_roles').select('user_id, roles!user_roles_role_id_fkey(code)'),
  ]);
  if (error) throw new Error(describeError(error));

  const extras = new Map<string, string[]>();
  for (const r of ((extraRows ?? []) as unknown[])) {
    const row = r as { user_id: string; roles: { code?: string }[] | { code?: string } | null };
    const rel = Array.isArray(row.roles) ? row.roles[0] : row.roles;
    const code = rel?.code;
    if (!code) continue;
    const list = extras.get(row.user_id) ?? [];
    if (!list.includes(code)) list.push(code);
    extras.set(row.user_id, list);
  }

  return (data ?? [])
    .map((u) => {
      const primary = roleCode(u.roles);
      const roles = [primary, ...(extras.get(u.id as string) ?? [])].filter(
        (code, index, all) => code !== '' && all.indexOf(code) === index,
      );
      return {
        id: u.id as string,
        name: u.name as string,
        lastName: u.last_name as string,
        role: primary,
        roles,
        branchId: u.branch_id as string | null,
      };
    })
    .filter((u) => u.roles.some((code) => ['VALET', 'BANCO', 'KEY'].includes(code)));
}

export interface AssignableValet {
  id: string;
  name: string;
  lastName: string;
}

/**
 * Valets a los que el usuario actual puede asignar un vehiculo.
 *
 * Va por RPC y no por la tabla `users` a proposito: el KEY no tiene
 * `users.view` (abrirlo le expondría documento, telefono y email de los
 * clientes de la sede) y `listStaffOptions` le devolveria la lista vacia.
 */
export async function listAssignableValets(): Promise<AssignableValet[]> {
  const rows = await rpc<{ id: string; name: string; last_name: string }[]>(
    'list_assignable_valets',
  );
  return (rows ?? []).map((r) => ({ id: r.id, name: r.name, lastName: r.last_name }));
}

export interface VehicleOption {
  id: string;
  plate: string;
  label: string;
  /** Dueno del vehiculo (para impedir registrar la placa a otro cliente). */
  customerId?: string | null;
}

export async function listVehiclesForUser(userId: string): Promise<VehicleOption[]> {
  try {
    const { data, error } = await requireSupabase()
      .from('vehicles')
      .select('id, plate, brand, model')
      .eq('customer_id', userId)
      .eq('status', 'ACTIVE')
      .order('created_at', { ascending: false });
    if (error) throw new Error(describeError(error));
    markOnline();
    return (data ?? []).map((v) => ({
      id: v.id as string,
      plate: v.plate as string,
      label: `${v.plate}${v.brand ? ` · ${v.brand}` : ''}${v.model ? ` ${v.model}` : ''}`,
    }));
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    markOffline();
    const ds = await liveDataset();
    const fromDataset = (ds.vehicles ?? [])
      .filter((v) => v.userId === userId && v.status === 'ACTIVE')
      .map((v) => ({
        id: v.id,
        plate: v.plate,
        label: `${v.plate}${v.brand ? ` · ${v.brand}` : ''}${v.model ? ` ${v.model}` : ''}`,
      }));
    const locals = (await listLocalVehicles())
      .filter((v) => v.customer_id === userId && v.status === 'ACTIVE')
      .map((v) => ({
        id: v.id,
        plate: v.plate,
        label: `${v.plate}${v.brand ? ` · ${v.brand}` : ''}${v.model ? ` ${v.model}` : ''}`,
      }));
    return [...fromDataset, ...locals];
  }
}

/* ---------------------------- Clientes / estaciones ------------------------ */

export async function getRoleIdByCode(code: string): Promise<string | null> {
  try {
    const { data, error } = await requireSupabase()
      .from('roles')
      .select('id')
      .eq('code', code)
      .maybeSingle();
    if (error) throw new Error(describeError(error));
    if (data?.id) await rememberRoleIds({ [code]: data.id as string });
    return (data?.id as string | undefined) ?? null;
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    markOffline();
    // Sin red: el rol ya vino en el dataset persistido (o se cacheo antes).
    const ds = await liveDataset();
    const fromDataset = ds.roles.find((r) => r.code === code)?.id;
    if (fromDataset) return fromDataset;
    return (await listRoleIdCache())[code] ?? null;
  }
}

export interface CustomerOption {
  id: string;
  name: string;
  lastName: string;
  phone: string | null;
  documentNumber: string | null;
  email: string | null;
}

export async function findCustomerByPhone(phone: string): Promise<CustomerOption | null> {
  const trimmed = phone.trim();
  try {
    const { data, error } = await requireSupabase()
      .from('customers')
      .select('id, name, last_name, phone, document_number, email')
      .eq('phone', trimmed)
      .maybeSingle();
    if (error) throw new Error(describeError(error));
    markOnline();
    if (!data) return null;
    return {
      id: data.id as string,
      name: data.name as string,
      lastName: data.last_name as string,
      phone: data.phone as string | null,
      documentNumber: data.document_number as string | null,
      email: data.email as string | null,
    };
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    markOffline();
    const ds = await liveDataset();
    const known = (ds.customers ?? [])
      .filter((c) => c.phone === trimmed)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    if (known) {
      return {
        id: known.id,
        name: known.name,
        lastName: known.lastName,
        phone: known.phone,
        documentNumber: known.documentNumber || null,
        email: known.email,
      };
    }
    // Un cliente creado en este mismo corte de red aparece en el espejo local.
    const local = (await listLocalCustomers()).find((u) => u.phone === trimmed);
    if (local) {
      return {
        id: local.id,
        name: local.name,
        lastName: local.last_name,
        phone: local.phone,
        documentNumber: local.document_number,
        email: local.email,
      };
    }
    return null;
  }
}

export interface CreateCustomerInput {
  name: string;
  lastName?: string;
  phone: string;
  documentType?: DocumentType;
  documentNumber?: string;
  branchId?: string | null;
}

export async function createCustomer(input: CreateCustomerInput): Promise<CustomerOption> {
  const phone = input.phone.trim();

  try {
    const result = await requireSupabase()
      .from('customers')
      .insert({
        branch_id: input.branchId ?? null,
        name: input.name.trim(),
        last_name: (input.lastName ?? '').trim(),
        document_type: input.documentNumber ? input.documentType ?? 'CC' : null,
        document_number: input.documentNumber?.trim() || null,
        email: null,
        phone,
        status: 'ACTIVE',
      })
      .select('id, name, last_name, phone, document_number, email')
      .single();
    const row = unwrap(
      result as DbResult<{
        id: string;
        name: string;
        last_name: string;
        phone: string | null;
        document_number: string | null;
        email: string | null;
      }>,
      'No se pudo crear el cliente',
    );
    markOnline();
    return {
      id: row.id,
      name: row.name,
      lastName: row.last_name,
      phone: row.phone,
      documentNumber: row.document_number,
      email: row.email,
    };
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    markOffline();
    // El cliente nuevo se crea localmente (id de cliente) y se sincroniza.
    const id = clientId();
    const row: Record<string, unknown> = {
      id,
      branch_id: input.branchId ?? null,
      name: input.name.trim(),
      last_name: (input.lastName ?? '').trim(),
      document_type: input.documentNumber ? input.documentType ?? 'CC' : null,
      document_number: input.documentNumber?.trim() || null,
      email: null,
      phone,
      status: 'ACTIVE',
    };
    await addLocalCustomer({
      id,
      branch_id: input.branchId ?? null,
      name: input.name.trim(),
      last_name: (input.lastName ?? '').trim(),
      email: null,
      phone,
      document_type: row.document_type as DocumentType | null,
      document_number: row.document_number as string | null,
      status: 'ACTIVE',
    });
    await queueCreate('customers', row);
    return {
      id,
      name: input.name.trim(),
      lastName: (input.lastName ?? '').trim(),
      phone,
      documentNumber: input.documentNumber?.trim() || null,
      email: null,
    };
  }
}

export interface StationOption {
  id: string;
  code: string;
  name: string;
  type: string | null;
  branchId: string | null;
  defaultSectorId: string | null;
  latitude: number | null;
  longitude: number | null;
  radiusM: number;
  isActive: boolean;
  receiveStart: string;
  receiveEnd: string;
  acceptsIntake: boolean;
}

export interface SectorOption {
  id: string;
  code: string;
  name: string;
  branchId: string | null;
  parkingLotId: string | null;
  isActive: boolean;
}

/** Sectores de una sede (o de todas si no se pasa sede). */
export async function listSectors(branchId?: string | null): Promise<SectorOption[]> {
  let query = requireSupabase()
    .from('sectors')
    .select('id, code, name, branch_id, parking_lot_id, is_active')
    .order('name', { ascending: true });
  if (branchId) query = query.eq('branch_id', branchId);
  const { data, error } = await query;
  if (error) throw new Error(describeError(error));
  return (data ?? []).map((row) => ({
    id: row.id as string,
    code: row.code as string,
    name: row.name as string,
    branchId: (row.branch_id as string | null) ?? null,
    parkingLotId: (row.parking_lot_id as string | null) ?? null,
    isActive: Boolean(row.is_active),
  }));
}

/** `HH:MM` de `now` en la zona de operacion (America/Bogota). */
function bogotaClock(date = new Date()): { hhmm: string } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Bogota',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
  return { hhmm: parts };
}

function withinWindow(hhmm: string, start: string, end: string): boolean {
  const a = hhmm.slice(0, 5);
  const s = start.slice(0, 5);
  const e = end.slice(0, 5);
  return s <= e ? a >= s && a <= e : a >= s || a <= e;
}

/**
 * La ventana de recepcion por estacion queda desactivada por ahora (el horario lo
 * fija el administrador pero no bloquea la operacion). Poner en `true` para
 * volver a exigir el horario.
 */
const ENFORCE_INTAKE_WINDOW = false;

export async function listStations(branchId?: string | null): Promise<StationOption[]> {
  let query = requireSupabase()
    .from('stations')
    .select(
      'id, code, name, type, branch_id, default_sector_id, latitude, longitude, radius_m, is_active, receive_start, receive_end',
    )
    .order('name', { ascending: true });
  if (branchId) query = query.eq('branch_id', branchId);
  const { data, error } = await query;
  if (error) throw new Error(describeError(error));
  const clock = bogotaClock().hhmm;
  return (data ?? []).map((w) => {
    const receiveStart = String(w.receive_start ?? '06:00');
    const receiveEnd = String(w.receive_end ?? '22:00');
    return {
      id: w.id as string,
      code: w.code as string,
      name: w.name as string,
      type: (w.type as string | null) ?? null,
      branchId: (w.branch_id as string | null) ?? null,
      defaultSectorId: (w.default_sector_id as string | null) ?? null,
      latitude: w.latitude == null ? null : Number(w.latitude),
      longitude: w.longitude == null ? null : Number(w.longitude),
      radiusM: Number(w.radius_m ?? 150),
      isActive: Boolean(w.is_active),
      receiveStart,
      receiveEnd,
      acceptsIntake:
        Boolean(w.is_active) &&
        (!ENFORCE_INTAKE_WINDOW || withinWindow(clock, receiveStart, receiveEnd)),
    };
  });
}

export interface StationInput {
  code: string;
  name: string;
  type?: string | null;
  branchId: string;
  defaultSectorId?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  radiusM?: number;
  receiveStart: string;
  receiveEnd: string;
  isActive?: boolean;
}

export interface StationPatch {
  name?: string;
  type?: string | null;
  branchId?: string;
  defaultSectorId?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  radiusM?: number;
  receiveStart?: string;
  receiveEnd?: string;
  isActive?: boolean;
}

export async function createStation(input: StationInput): Promise<string> {
  const result = await requireSupabase()
    .from('stations')
    .insert({
      code: input.code.trim().toUpperCase(),
      name: input.name.trim(),
      type: input.type ?? null,
      branch_id: input.branchId,
      default_sector_id: input.defaultSectorId ?? null,
      latitude: input.latitude ?? null,
      longitude: input.longitude ?? null,
      radius_m: input.radiusM ?? 150,
      receive_start: input.receiveStart,
      receive_end: input.receiveEnd,
      is_active: input.isActive ?? true,
    })
    .select('id')
    .single();
  return unwrap(result as DbResult<{ id: string }>, 'No se pudo crear la estación').id;
}

export async function updateStation(id: string, patch: StationPatch): Promise<void> {
  const row: Record<string, unknown> = {};
  if (patch.name !== undefined) row.name = patch.name.trim();
  if (patch.type !== undefined) row.type = patch.type;
  if (patch.branchId !== undefined) row.branch_id = patch.branchId;
  if (patch.defaultSectorId !== undefined) row.default_sector_id = patch.defaultSectorId;
  if (patch.latitude !== undefined) row.latitude = patch.latitude;
  if (patch.longitude !== undefined) row.longitude = patch.longitude;
  if (patch.radiusM !== undefined) row.radius_m = patch.radiusM;
  if (patch.receiveStart !== undefined) row.receive_start = patch.receiveStart;
  if (patch.receiveEnd !== undefined) row.receive_end = patch.receiveEnd;
  if (patch.isActive !== undefined) row.is_active = patch.isActive;
  if (Object.keys(row).length === 0) return;
  const { error } = await requireSupabase().from('stations').update(row).eq('id', id);
  if (error) throw new Error(describeError(error));
}

/* ---------------------------------- Sedes ---------------------------------- */

export interface BranchRecord {
  id: string;
  code: string;
  name: string;
  city: string | null;
  address: string | null;
  totalCapacity: number;
  timezone: string;
  isActive: boolean;
}

function toBranch(row: Record<string, unknown>): BranchRecord {
  return {
    id: row.id as string,
    code: row.code as string,
    name: row.name as string,
    city: (row.city as string | null) ?? null,
    address: (row.address as string | null) ?? null,
    totalCapacity: Number(row.total_capacity ?? 0),
    timezone: (row.timezone as string | null) ?? 'America/Bogota',
    isActive: Boolean(row.is_active),
  };
}

export async function listBranches(): Promise<BranchRecord[]> {
  const { data, error } = await requireSupabase()
    .from('branches')
    .select('id, code, name, city, address, total_capacity, timezone, is_active')
    .order('name', { ascending: true });
  if (error) throw new Error(describeError(error));
  return (data ?? []).map((row) => toBranch(row as Record<string, unknown>));
}

export interface BranchInput {
  code: string;
  name: string;
  city?: string | null;
  address?: string | null;
  totalCapacity?: number;
  timezone?: string;
  isActive?: boolean;
}

export async function createBranch(input: BranchInput): Promise<string> {
  const result = await requireSupabase()
    .from('branches')
    .insert({
      code: input.code.trim().toUpperCase(),
      name: input.name.trim(),
      city: input.city?.trim() || null,
      address: input.address?.trim() || null,
      total_capacity: input.totalCapacity ?? 0,
      timezone: input.timezone || 'America/Bogota',
      is_active: input.isActive ?? true,
    })
    .select('id')
    .single();
  return unwrap(result as DbResult<{ id: string }>, 'No se pudo crear la sede').id;
}

export interface BranchPatch {
  name?: string;
  city?: string | null;
  address?: string | null;
  totalCapacity?: number;
  timezone?: string;
  isActive?: boolean;
}

export async function updateBranch(id: string, patch: BranchPatch): Promise<void> {
  const row: Record<string, unknown> = {};
  if (patch.name !== undefined) row.name = patch.name.trim();
  if (patch.city !== undefined) row.city = patch.city?.trim() || null;
  if (patch.address !== undefined) row.address = patch.address?.trim() || null;
  if (patch.totalCapacity !== undefined) row.total_capacity = patch.totalCapacity;
  if (patch.timezone !== undefined) row.timezone = patch.timezone;
  if (patch.isActive !== undefined) row.is_active = patch.isActive;
  if (Object.keys(row).length === 0) return;
  const { error } = await requireSupabase().from('branches').update(row).eq('id', id);
  if (error) throw new Error(describeError(error));
}

export async function deleteBranch(id: string): Promise<void> {
  const { error } = await requireSupabase().from('branches').delete().eq('id', id);
  if (error) throw new Error(describeError(error));
}

/* ------------------------------- Parqueaderos ------------------------------ */

export interface ParkingLotOption {
  id: string;
  branchId: string;
  code: string;
  name: string;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  radiusM: number;
  isActive: boolean;
}

function toParkingLot(row: Record<string, unknown>): ParkingLotOption {
  return {
    id: row.id as string,
    branchId: row.branch_id as string,
    code: row.code as string,
    name: row.name as string,
    address: (row.address as string | null) ?? null,
    latitude: row.latitude == null ? null : Number(row.latitude),
    longitude: row.longitude == null ? null : Number(row.longitude),
    radiusM: Number(row.radius_m ?? 150),
    isActive: Boolean(row.is_active),
  };
}

export async function listParkingLots(branchId?: string | null): Promise<ParkingLotOption[]> {
  let query = requireSupabase()
    .from('parking_lots')
    .select('id, branch_id, code, name, address, latitude, longitude, radius_m, is_active')
    .order('name', { ascending: true });
  if (branchId) query = query.eq('branch_id', branchId);
  const { data, error } = await query;
  if (error) throw new Error(describeError(error));
  return (data ?? []).map((row) => toParkingLot(row as Record<string, unknown>));
}

export interface ParkingLotInput {
  branchId: string;
  code: string;
  name: string;
  address?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  radiusM?: number;
  isActive?: boolean;
}

export async function createParkingLot(input: ParkingLotInput): Promise<string> {
  const result = await requireSupabase()
    .from('parking_lots')
    .insert({
      branch_id: input.branchId,
      code: input.code.trim().toUpperCase(),
      name: input.name.trim(),
      address: input.address?.trim() || null,
      latitude: input.latitude ?? null,
      longitude: input.longitude ?? null,
      radius_m: input.radiusM ?? 150,
      is_active: input.isActive ?? true,
    })
    .select('id')
    .single();
  return unwrap(result as DbResult<{ id: string }>, 'No se pudo crear el parqueadero').id;
}

export interface ParkingLotPatch {
  name?: string;
  address?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  radiusM?: number;
  isActive?: boolean;
}

export async function updateParkingLot(id: string, patch: ParkingLotPatch): Promise<void> {
  const row: Record<string, unknown> = {};
  if (patch.name !== undefined) row.name = patch.name.trim();
  if (patch.address !== undefined) row.address = patch.address?.trim() || null;
  if (patch.latitude !== undefined) row.latitude = patch.latitude;
  if (patch.longitude !== undefined) row.longitude = patch.longitude;
  if (patch.radiusM !== undefined) row.radius_m = patch.radiusM;
  if (patch.isActive !== undefined) row.is_active = patch.isActive;
  if (Object.keys(row).length === 0) return;
  const { error } = await requireSupabase().from('parking_lots').update(row).eq('id', id);
  if (error) throw new Error(describeError(error));
}

export async function deleteParkingLot(id: string): Promise<void> {
  const { error } = await requireSupabase().from('parking_lots').delete().eq('id', id);
  if (error) throw new Error(describeError(error));
}

/** Asigna (o quita, con `null`) el parqueadero de un sector. */
export async function setSectorParkingLot(
  sectorId: string,
  parkingLotId: string | null,
): Promise<void> {
  const { error } = await requireSupabase()
    .from('sectors')
    .update({ parking_lot_id: parkingLotId })
    .eq('id', sectorId);
  if (error) throw new Error(describeError(error));
}

/* --------------------------- Bitacora / geocercas -------------------------- */

export type TrackingEventType = 'ENTER' | 'EXIT';

export interface TrackingEventRecord {
  id: string;
  orderId: string | null;
  branchId: string | null;
  userId: string | null;
  parkingLotId: string | null;
  stationId: string | null;
  eventType: TrackingEventType;
  latitude: number | null;
  longitude: number | null;
  accuracyM: number | null;
  distanceM: number | null;
  occurredAt: string;
}

export async function listTrackingEvents(orderId?: string | null): Promise<TrackingEventRecord[]> {
  let query = requireSupabase()
    .from('tracking_events')
    .select(
      'id, order_id, branch_id, user_id, parking_lot_id, station_id, event_type, latitude, longitude, accuracy_m, distance_m, occurred_at',
    )
    .order('occurred_at', { ascending: false })
    .limit(200);
  if (orderId) query = query.eq('order_id', orderId);
  const { data, error } = await query;
  if (error) throw new Error(describeError(error));
  return (data ?? []).map((row) => ({
    id: row.id as string,
    orderId: (row.order_id as string | null) ?? null,
    branchId: (row.branch_id as string | null) ?? null,
    userId: (row.user_id as string | null) ?? null,
    parkingLotId: (row.parking_lot_id as string | null) ?? null,
    stationId: (row.station_id as string | null) ?? null,
    eventType: row.event_type as TrackingEventType,
    latitude: row.latitude == null ? null : Number(row.latitude),
    longitude: row.longitude == null ? null : Number(row.longitude),
    accuracyM: row.accuracy_m == null ? null : Number(row.accuracy_m),
    distanceM: row.distance_m == null ? null : Number(row.distance_m),
    occurredAt: row.occurred_at as string,
  }));
}

export interface RecordTrackingEventInput {
  orderId?: string | null;
  branchId?: string | null;
  userId?: string | null;
  parkingLotId?: string | null;
  stationId?: string | null;
  eventType: TrackingEventType;
  latitude: number;
  longitude: number;
  accuracyM?: number | null;
  distanceM?: number | null;
}

export async function recordTrackingEvent(input: RecordTrackingEventInput): Promise<string> {
  const result = await requireSupabase()
    .from('tracking_events')
    .insert({
      order_id: input.orderId ?? null,
      branch_id: input.branchId ?? null,
      user_id: input.userId ?? null,
      parking_lot_id: input.parkingLotId ?? null,
      station_id: input.stationId ?? null,
      event_type: input.eventType,
      latitude: input.latitude,
      longitude: input.longitude,
      accuracy_m: input.accuracyM ?? null,
      distance_m: input.distanceM ?? null,
    })
    .select('id')
    .single();
  return unwrap(result as DbResult<{ id: string }>, 'No se pudo registrar el evento').id;
}

/* ------------------------------ Administracion ----------------------------- */

export type AdminUserAction = 'create' | 'update_auth' | 'update' | 'delete' | 'toggle_status';

export async function adminUsers<T = unknown>(
  action: AdminUserAction,
  payload: Record<string, unknown>,
): Promise<T> {
  const { data, error } = await requireSupabase().functions.invoke('admin-users', {
    body: { action, ...payload },
  });
  if (error) throw new Error(error.message || 'No se pudo ejecutar la operacion de administracion');
  const result = data as { error?: string } & T;
  if (result && typeof result === 'object' && 'error' in result && result.error) {
    throw new Error(String(result.error));
  }
  return result;
}

/**
 * Reemplaza los roles de un usuario. El primero de la lista queda como rol
 * primario y el resto como roles adicionales (multirol).
 */
export async function setUserRoles(userId: string, roleCodes: string[]): Promise<void> {
  await rpc('set_user_roles', { p_user_id: userId, p_role_codes: roleCodes });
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
  // Se quitan los separadores que la gente escribe (ABC-123, ABC 123, ABC.123):
  // el esquema guarda la placa sin guion, y con el guion la validacion fallaba.
  const plate = input.plate.toUpperCase().trim().replace(/[\s.-]/g, '');
  // El esquema exige ^[A-Z0-9]{3,10}$ (schema.sql). Validar aca en vez de dejar
  // que el error llegue como "check constraint violation" (o que una placa
  // invalida quede bloqueada en la cola offline al sincronizar).
  if (!/^[A-Z0-9]{3,10}$/.test(plate)) {
    throw new Error('Placa inválida: usa solo letras y números, entre 3 y 10 caracteres.');
  }
  const payload: Record<string, unknown> = {
    customer_id: input.userId,
    plate,
    brand: input.brand ?? null,
    model: input.model ?? null,
    year: input.year ?? null,
    color: input.color ?? null,
    vehicle_type: input.vehicleType ?? 'CAR',
    status: 'ACTIVE',
  };
  try {
    const result = await requireSupabase()
      .from('vehicles')
      .insert(payload)
      .select('id')
      .single();
    markOnline();
    return unwrap(result as DbResult<{ id: string }>, 'No se pudo crear el vehiculo').id;
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    markOffline();
    const id = await queueCreate('vehicles', payload);
    await addLocalVehicle({
      id,
      customer_id: input.userId,
      plate: payload.plate as string,
      brand: (payload.brand as string | null) ?? null,
      model: (payload.model as string | null) ?? null,
      year: (payload.year as number | null) ?? null,
      color: (payload.color as string | null) ?? null,
      vehicle_type: payload.vehicle_type as string,
      status: 'ACTIVE',
    });
    return id;
  }
}

export async function findVehicleByPlate(plate: string): Promise<VehicleOption | null> {
  // Misma normalizacion que createVehicle: quitar separadores para que una
  // placa escrita "ABC-123" encuentre la "ABC123" ya guardada.
  const normalized = plate.toUpperCase().trim().replace(/[\s.-]/g, '');
  try {
    const { data, error } = await requireSupabase()
      .from('vehicles')
      .select('id, plate, brand, model, customer_id')
      .eq('plate', normalized)
      .maybeSingle();
    if (error) throw new Error(describeError(error));
    markOnline();
    if (!data) return null;
    return {
      id: data.id as string,
      plate: data.plate as string,
      label: `${data.plate}${data.brand ? ` · ${data.brand}` : ''}${data.model ? ` ${data.model}` : ''}`,
      customerId: (data.customer_id as string | null) ?? null,
    };
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    markOffline();
    const ds = await liveDataset();
    const known = ds.vehicles.find((v) => v.plate === normalized);
    if (known) {
      return { id: known.id, plate: normalized, label: labelFor(known.id, ds), customerId: known.userId ?? null };
    }
    const local = (await listLocalVehicles()).find((v) => v.plate === normalized);
    if (local) {
      return {
        id: local.id,
        plate: normalized,
        label: `${normalized}${local.brand ? ` · ${local.brand}` : ''}${local.model ? ` ${local.model}` : ''}`,
        customerId: local.customer_id,
      };
    }
    return null;
  }
}

function labelFor(id: string, ds: DemoDataset): string {
  const known = ds.vehicles.find((v) => v.id === id);
  if (!known) return '';
  return `${known.plate}${known.brand ? ` · ${known.brand}` : ''}${known.model ? ` ${known.model}` : ''}`;
}

/** Estados de una orden que significan "el vehiculo sigue dentro del servicio". */
const OPEN_ORDER_STATUSES: readonly OrderStatus[] = ['PENDING', 'IN_PROGRESS'];

export interface OpenOrderMatch {
  id: string;
  orderNumber: string;
}

/**
 * Busca una orden sin cerrar del mismo vehiculo. Evita que el banco reciba dos
 * veces el mismo carro: mientras la orden anterior siga PENDING o IN_PROGRESS,
 * el vehiculo ya esta en el sistema y no debe generar otra orden.
 *
 * Offline devuelve `null` (no se puede comprobar): el chequeo local del dataset
 * en la vista es el que cubre ese caso.
 */
export async function findOpenOrderForVehicle(vehicleId: string): Promise<OpenOrderMatch | null> {
  try {
    const { data, error } = await requireSupabase()
      .from('orders')
      .select('id, order_number')
      .eq('vehicle_id', vehicleId)
      .in('status', OPEN_ORDER_STATUSES)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(describeError(error));
    markOnline();
    if (!data) return null;
    return { id: data.id as string, orderNumber: data.order_number as string };
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    markOffline();
    return null;
  }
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
  stationId?: string | null;
  destinationStationId?: string | null;
  sectorId?: string | null;
  /** Parqueadero al que ira el vehiculo, elegido en el ingreso (opcional). */
  parkingLotId?: string | null;
  receivedBy?: string | null;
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
  // Regla de negocio: un vehiculo no puede tener dos ordenes abiertas a la vez.
  // Se centraliza aqui para cubrir cualquier punto de alta (banco, consola) y
  // se comprueba antes de consumir un numero de orden.
  const open = await findOpenOrderForVehicle(input.vehicleId);
  if (open) {
    throw new Error(
      `El vehículo ya tiene una orden abierta (${open.orderNumber}). Ciérrala o cancélala antes de crear otra.`,
    );
  }
  // El id se genera una sola vez y viaja por la via online y la offline: si el
  // INSERT remoto llega al servidor pero la respuesta se pierde, el reintento
  // (offline) usa el mismo id y la PK lo delata como ya sincronizado en lugar
  // de crear una orden duplicada.
  const id = clientId();
  try {
    return await createOrderRemote(input, id);
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    markOffline();
    return createOrderLocal(input, id);
  }
}

async function createOrderRemote(input: CreateOrderInput, id: string): Promise<CreatedOrder> {
  const orderNumber = await rpc<string>('next_order_number');

  const orderResult = await requireSupabase()
    .from('orders')
    .insert({
      id,
      order_number: orderNumber,
      branch_id: input.branchId,
      customer_id: input.userId,
      vehicle_id: input.vehicleId,
      station_id: input.stationId ?? null,
      destination_station_id: input.destinationStationId ?? null,
      sector_id: input.sectorId ?? null,
      parking_lot_id: input.parkingLotId ?? null,
      received_by: input.receivedBy ?? null,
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

  markOnline();
  return { id: order.id, orderNumber: order.order_number };
}

async function createOrderLocal(input: CreateOrderInput, id: string): Promise<CreatedOrder> {
  // Sin red la numeracion sale del cork reservado (numero real del dia) o de
  // un numero provisional que el sync renumera al recuperar conexion.
  const number = orderNumberForNewOrder();
  const now = new Date().toISOString();
  const needsRenumber = number.provisional;
  const orderPayload: Record<string, unknown> = {
    id,
    order_number: number.number,
    branch_id: input.branchId,
    customer_id: input.userId,
    vehicle_id: input.vehicleId,
    station_id: input.stationId ?? null,
    destination_station_id: input.destinationStationId ?? null,
    sector_id: input.sectorId ?? null,
    parking_lot_id: input.parkingLotId ?? null,
    received_by: input.receivedBy ?? null,
    coupon_id: input.couponId ?? null,
    status: 'PENDING',
    source: input.source ?? 'WALK_IN',
    requested_at: now,
  };
  if (needsRenumber) orderPayload.needsRenumber = true;
  await queueCreate('orders', orderPayload, { needsRenumber });

  for (const item of input.items) {
    const discount = item.discount ?? 0;
    await queueCreate('order_items', {
      order_id: id,
      service_id: item.serviceId,
      quantity: item.quantity,
      unit_price: item.unitPrice,
      discount,
      subtotal: round2(item.quantity * item.unitPrice - discount),
      status: 'ACTIVE',
    });
  }

  return { id, orderNumber: number.number };
}

export async function setOrderStatus(
  orderId: string,
  status: OrderStatus,
  reason?: string,
): Promise<void> {
  const patch: Record<string, unknown> = { status };
  if (status === 'CANCELLED') patch.cancel_reason = reason ?? 'Cancelada por el operador';
  try {
    const result = await requireSupabase()
      .from('orders')
      .update(patch)
      .eq('id', orderId)
      .select('id');
    unwrapUpdated(result as DbResult<{ id: string }[]>, 'No se pudo actualizar el estado de la orden');
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    markOffline();
    await queueUpdate('orders', orderId, patch);
  }
}

export interface OrderCompletionState {
  status: OrderStatus;
  total: number;
  itemsComplete: boolean;
  paid: number;
}

/**
 * Estado real de la orden para decidir si cierra al cobrar.
 *
 * No sirve leerlo del dataset: la recarga agrupada (`reloadCoalesced`) puede
 * resolverse con una pisada atras y el pago recien insertado todavia no
 * apareceria, dejando la orden IN_PROGRESS paga y sin que nadie reintente el
 * cierre. Es una sola consulta (orden con sus items y pagos embebidos) para
 * que el cierre dispare apenas termina el cobro, con la misma cuenta que usa
 * la base: `sum(amount - refunded_amount)` de los pagos APPROVED.
 */
export async function getOrderCompletionState(
  orderId: string,
): Promise<OrderCompletionState | null> {
  const sb = requireSupabase();
  const { data, error } = await sb
    .from('orders')
    .select(
      'status, total, order_items(status), payments(status, amount, refunded_amount)',
    )
    .eq('id', orderId)
    .maybeSingle();
  if (error) throw new Error(describeError(error));
  if (!data) return null;
  const row = data as unknown as {
    status: string;
    total: number | null;
    order_items: { status: string }[] | null;
    payments: { status: string; amount: number; refunded_amount: number | null }[] | null;
  };
  const itemRows = row.order_items ?? [];
  const paymentRows = (row.payments ?? []).filter((pay) => pay.status === 'APPROVED');
  return {
    status: row.status as OrderStatus,
    total: Number(row.total ?? 0),
    itemsComplete: !itemRows.some((item) => item.status !== 'COMPLETED'),
    paid: paymentRows.reduce(
      (sum, pay) => sum + Number(pay.amount) - Number(pay.refunded_amount ?? 0),
      0,
    ),
  };
}

/**
 * Cancela una orden PENDING que quedo a medias (fallo la evidencia).
 *
 * Al recibir un vehiculo la orden nace antes de subir los archivos; si la
 * subida falla, esa orden sin operacion quedaba PENDING e invisible para
 * siempre (y el numero de orden se consumia). Aqui se marca CANCELLED con
 * motivo, en lugar de borrarla: no necesita permiso de borrado y deja huella
 * auditable. Si el rol no puede siquiera actualizarla, se ignora en silencio.
 */
export async function discardPendingOrder(orderId: string): Promise<void> {
  try {
    const { error } = await requireSupabase()
      .from('orders')
      .update({
        status: 'CANCELLED',
        cancel_reason: 'Ingreso incompleto: fallo la subida de la evidencia.',
      })
      .eq('id', orderId);
    // PostgREST devuelve el fallo en `error`, no lanzando: sin esto una
    // cancelacion rechazada por RLS pasaba desapercibida y la orden quedaba
    // PENDING (numero consumido) sin dejar rastro.
    if (error) console.warn('[discardPendingOrder] no se pudo cancelar:', error.message);
  } catch (cause) {
    // Best effort: el error original que provoco la cancelacion es el importante.
    if (!isNetworkFailure(cause)) console.warn('[discardPendingOrder] fallo:', cause);
  }
}

/**
 * Anula (revierte) una orden con motivo. El servidor decide el nivel permitido
 * segun que tan avanzada este la operacion (`order_revert_tier`): las tempranas
 * las puede anular cualquier rol operativo; las avanzadas o con pago aprobado,
 * solo ADMIN / DEVELOPER.
 */
export async function revertOrder(orderId: string, reason: string): Promise<void> {
  try {
    const { error } = await requireSupabase().rpc('revert_order', {
      p_order_id: orderId,
      p_reason: reason,
    });
    if (error) throw new Error(describeError(error));
    markOnline();
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    markOffline();
    await enqueue({
      id: clientId(),
      kind: 'RPC',
      rpcName: 'revert_order',
      table: '',
      payload: { p_order_id: orderId, p_reason: reason },
      createdAt: new Date().toISOString(),
    });
  }
}

/**
 * Corrige la placa de un vehiculo mal registrado. Solo se permite mientras la
 * operacion sigue temprana (el vehiculo aun no se ha guardado del todo).
 */
export async function correctVehiclePlate(orderId: string, plate: string): Promise<void> {
  try {
    const { error } = await requireSupabase().rpc('correct_vehicle_plate', {
      p_order_id: orderId,
      p_new_plate: plate,
    });
    if (error) throw new Error(describeError(error));
    markOnline();
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    markOffline();
    await enqueue({
      id: clientId(),
      kind: 'RPC',
      rpcName: 'correct_vehicle_plate',
      table: '',
      payload: { p_order_id: orderId, p_new_plate: plate },
      createdAt: new Date().toISOString(),
    });
  }
}

/**
 * Deshace una solicitud de retiro pedida por equivocacion: la operacion vuelve
 * a PARKED, el vehiculo reaparece en "Recibidos" y se limpia el destino. La
 * orden sigue en curso (no se anula).
 */
export async function cancelParkingExitRequest(operationId: string): Promise<void> {
  try {
    const { error } = await requireSupabase().rpc('cancel_parking_exit_request', {
      p_op_id: operationId,
    });
    if (error) throw new Error(describeError(error));
    markOnline();
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    markOffline();
    await enqueue({
      id: clientId(),
      kind: 'RPC',
      rpcName: 'cancel_parking_exit_request',
      table: '',
      payload: { p_op_id: operationId },
      createdAt: new Date().toISOString(),
    });
  }
}

export async function setOrderReceivedBy(orderId: string, userId: string | null): Promise<void> {
  try {
    const { error } = await requireSupabase()
      .from('orders')
      .update({ received_by: userId })
      .eq('id', orderId);
    if (error) throw new Error(describeError(error));
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    markOffline();
    await queueUpdate('orders', orderId, { received_by: userId });
  }
}

export async function setOrderDeliveredBy(orderId: string, userId: string | null): Promise<void> {
  try {
    const result = await requireSupabase()
      .from('orders')
      .update({ delivered_by: userId })
      .eq('id', orderId)
      .select('id');
    unwrapUpdated(result as DbResult<{ id: string }[]>, 'No se pudo registrar quien entrego');
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    markOffline();
    await queueUpdate('orders', orderId, { delivered_by: userId });
  }
}

export async function setOrderDeliveryAssignment(
  orderId: string,
  userId: string | null,
): Promise<void> {
  // Va por RPC y no por UPDATE directo: el KEY elige el conductor del retiro
  // pero no tiene `orders.manage`, y la politica `orders_update` bloqueaba la
  // escritura sin lanzar error (afectaba 0 filas y la asignacion se perdia).
  try {
    const { error } = await requireSupabase().rpc('assign_delivery_driver', {
      p_order_id: orderId,
      p_user_id: userId,
    });
    if (error) throw new Error(describeError(error));
    markOnline();
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    markOffline();
    await enqueue({
      id: clientId(),
      kind: 'RPC',
      rpcName: 'assign_delivery_driver',
      table: '',
      payload: { p_order_id: orderId, p_user_id: userId },
      createdAt: new Date().toISOString(),
    });
  }
}

/**
 * El BANCO delega en un valet la entrega y el cobro de una orden. A diferencia
 * de `setOrderDeliveryAssignment` (solo el conductor), este fija tambien
 * `payment_delegated_to`: el valet vera "Entregar y pagar".
 */
export async function delegateDeliveryAndPayment(
  orderId: string,
  userId: string | null,
): Promise<void> {
  try {
    const { error } = await requireSupabase().rpc('delegate_delivery_and_payment', {
      p_order_id: orderId,
      p_user_id: userId,
    });
    if (error) throw new Error(describeError(error));
    markOnline();
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    markOffline();
    await enqueue({
      id: clientId(),
      kind: 'RPC',
      rpcName: 'delegate_delivery_and_payment',
      table: '',
      payload: { p_order_id: orderId, p_user_id: userId },
      createdAt: new Date().toISOString(),
    });
  }
}

/** Registra el destino del vehiculo (restaurante/sector) cuando se pide el retiro. */
export async function setOrderDestination(
  orderId: string,
  destinationStationId: string | null,
  sectorId: string | null,
): Promise<void> {
  const patch = { destination_station_id: destinationStationId, sector_id: sectorId };
  try {
    const { error } = await requireSupabase()
      .from('orders')
      .update(patch)
      .eq('id', orderId);
    if (error) throw new Error(describeError(error));
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    markOffline();
    await queueUpdate('orders', orderId, patch);
  }
}

/** Ubicacion de entrega (texto libre): a donde llego el vehiculo al entregarse. */
export async function setOrderDeliveryLocation(
  orderId: string,
  location: string | null,
): Promise<void> {
  const patch = { delivery_location: location };
  try {
    const { error } = await requireSupabase()
      .from('orders')
      .update(patch)
      .eq('id', orderId);
    if (error) throw new Error(describeError(error));
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    markOffline();
    await queueUpdate('orders', orderId, patch);
  }
}

/**
 * Quien cobra al entregar: se decide al solicitar el retiro. `DELIVERER`
 * significa "el valet que entregue" y la delegacion se resuelve sola cuando
 * el KEY asigna el conductor (assign_delivery_driver); `BANK` es el banco.
 */
export async function setOrderPaymentOwner(
  orderId: string,
  owner: 'BANK' | 'DELIVERER',
): Promise<void> {
  const patch = { payment_owner: owner };
  try {
    const { error } = await requireSupabase()
      .from('orders')
      .update(patch)
      .eq('id', orderId);
    if (error) throw new Error(describeError(error));
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    markOffline();
    await queueUpdate('orders', orderId, patch);
  }
}

export async function setOrderItemStatus(itemId: string, status: string): Promise<void> {
  try {
    const result = await requireSupabase()
      .from('order_items')
      .update({ status })
      .eq('id', itemId)
      .select('id');
    unwrapUpdated(result as DbResult<{ id: string }[]>, 'No se pudo actualizar el servicio');
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    markOffline();
    await queueUpdate('order_items', itemId, { status });
  }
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
  const payload: Record<string, unknown> = {
    order_id: input.orderId,
    vehicle_id: input.vehicleId,
    inspected_by: input.inspectedBy ?? null,
    inspection_type: input.inspectionType,
    mileage: input.mileage ?? null,
    fuel_level: input.fuelLevel ?? null,
    has_damage: input.hasDamage ?? false,
    customer_signed: input.customerSigned ?? false,
    observations: input.observations ?? null,
  };
  try {
    const result = await requireSupabase()
      .from('vehicle_inspections')
      .insert(payload)
      .select('id')
      .single();
    markOnline();
    return unwrap(result as DbResult<{ id: string }>, 'No se pudo crear la inspeccion').id;
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    markOffline();
    return queueCreate('vehicle_inspections', payload);
  }
}

export interface AddInspectionPhotoInput {
  inspectionId: string;
  photoType: PhotoType;
  file: File;
}

const INSPECTION_BUCKET = 'inspection-photos';

export async function addInspectionPhoto(input: AddInspectionPhotoInput): Promise<string> {
  const client = requireSupabase();
  const file = await compressImage(input.file);
  const ext = file.name.split('.').pop() ?? 'jpg';
  const path = `${input.inspectionId}/${input.photoType}-${Date.now()}.${ext}`;
  try {
    const upload = await client.storage.from(INSPECTION_BUCKET).upload(path, file, {
      // La ruta lleva timestamp, asi que el contenido de la URL nunca cambia.
      cacheControl: '31536000, immutable',
      // `upsert` era un no-op con timestamp en la ruta: cada subida es un archivo
      // nuevo aunque repitas el mismo `photoType`.
      upsert: false,
      contentType: file.type || undefined,
    });
    if (upload.error) throw new Error(upload.error.message);
    const url = client.storage.from(INSPECTION_BUCKET).getPublicUrl(path).data.publicUrl;
    const { error } = await client
      .from('vehicle_inspection_photos')
      .insert({ inspection_id: input.inspectionId, photo_type: input.photoType, photo_url: url });
    if (error) throw new Error(describeError(error));
    markOnline();
    return url;
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    markOffline();
    // Sin red la foto espera en IndexedDB y se sube con el sync.
    return queueMedia('vehicle_inspection_photos', {
      inspection_id: input.inspectionId,
      photo_type: input.photoType,
    }, file);
  }
}

/* ------------------------------- Parqueo ----------------------------------- */

export interface CreateParkingOperationInput {
  orderItemId: string;
  vehicleId: string;
  parkingSpaceId?: string | null;
  parkingLotId?: string | null;
  ticketCode?: string | null;
}

export async function createParkingOperation(input: CreateParkingOperationInput): Promise<string> {
  const payload: Record<string, unknown> = {
    order_item_id: input.orderItemId,
    vehicle_id: input.vehicleId,
    parking_space_id: input.parkingSpaceId ?? null,
    parking_lot_id: input.parkingLotId ?? null,
    ticket_code: input.ticketCode ?? null,
    entry_at: new Date().toISOString(),
    status: 'RECEIVED',
  };
  try {
    const result = await requireSupabase()
      .from('parking_operations')
      .insert(payload)
      .select('id')
      .single();
    if (result.error) {
      // Unicidad por item: ya existe una operacion (un valet llego primero o un
      // intento anterior quedo a medias). El mensaje generico de Postgres no le
      // dice nada al usuario.
      if (result.error.code === '23505') {
        throw new Error('Este vehículo ya fue recibido por otro usuario. Recarga la lista.');
      }
      throw new Error(describeError(result.error));
    }
    markOnline();
    return (result.data as { id: string }).id;
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    markOffline();
    // El conflicto de "ya recibido" se evalua al sincronizar (queda en cola con
    // mensaje claro) porque sin red no se puede consultar el unique.
    return queueCreate('parking_operations', payload);
  }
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
  try {
    const result = await requireSupabase()
      .from('parking_operations')
      .update(patch)
      .eq('id', operationId)
      .select('id');
    unwrapUpdated(
      result as DbResult<{ id: string }[]>,
      'No se pudo actualizar la operacion de parqueo',
    );
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    markOffline();
    await queueUpdate('parking_operations', operationId, patch);
  }
}

/**
 * Estaciona un vehiculo en una sola escritura: plaza + PARKED + parked_at.
 *
 * La plaza y el estado van juntos a proposito: en dos updates separados, si el
 * segundo falla, el trigger de espacios deja la plaza marcada como ocupada sin
 * que el vehiculo haya quedado parqueado (o al reves).
 */
export async function parkParkingOperation(operationId: string, spaceId: string): Promise<void> {
  const patch: Record<string, unknown> = {
    parking_space_id: spaceId,
    status: 'PARKED' satisfies ParkingOperationStatus,
    parked_at: new Date().toISOString(),
  };
  try {
    const { error } = await requireSupabase()
      .from('parking_operations')
      .update(patch)
      .eq('id', operationId);
    if (error) throw new Error(describeError(error));
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    markOffline();
    await queueUpdate('parking_operations', operationId, patch);
  }
}

/** Asigna (o cambia) el espacio fisico de una operacion de parqueo. */
export async function setParkingOperationSpace(
  operationId: string,
  spaceId: string | null,
): Promise<void> {

  try {
    const { error } = await requireSupabase()
      .from('parking_operations')
      .update({ parking_space_id: spaceId })
      .eq('id', operationId);
    if (error) throw new Error(describeError(error));
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    markOffline();
    await queueUpdate('parking_operations', operationId, { parking_space_id: spaceId });
  }
}

export async function setSpaceStatus(spaceId: string, status: string): Promise<void> {
  try {
    const { error } = await requireSupabase()
      .from('parking_spaces')
      .update({ status })
      .eq('id', spaceId);
    if (error) throw new Error(describeError(error));
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    markOffline();
    await queueUpdate('parking_spaces', spaceId, { status });
  }
}

/* ------------------------------ Asignaciones ------------------------------- */

export interface CreateAssignmentInput {
  orderItemId: string;
  staffId: string;
  assignmentRole: AssignmentRole;
  /**
   * Estado inicial. Por defecto ASSIGNED; al valet que ya tomo las llaves se le
   * registra IN_PROGRESS para que su carga de trabajo sea visible al instante.
   */
  status?: AssignmentStatus;
}

export async function createAssignment(input: CreateAssignmentInput): Promise<string> {
  const status = input.status ?? 'ASSIGNED';
  const now = new Date().toISOString();
  const payload: Record<string, unknown> = {
    order_item_id: input.orderItemId,
    staff_id: input.staffId,
    assignment_role: input.assignmentRole,
    status,
    assigned_at: now,
    ...(status === 'IN_PROGRESS' ? { started_at: now } : {}),
  };
  try {
    const result = await requireSupabase()
      .from('service_assignments')
      .insert(payload)
      .select('id')
      .single();
    markOnline();
    return unwrap(result as DbResult<{ id: string }>, 'No se pudo crear la asignacion').id;
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    markOffline();
    return queueCreate('service_assignments', payload);
  }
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
  try {
    const { error } = await requireSupabase()
      .from('service_assignments')
      .update(patch)
      .eq('id', assignmentId);
    if (error) throw new Error(describeError(error));
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    markOffline();
    await queueUpdate('service_assignments', assignmentId, patch);
  }
}

/* --------------------------------- Pagos ----------------------------------- */

export interface CreatePaymentInput {
  orderId: string;
  amount: number;
  method: PaymentMethod;
  /** Propina: se guarda aparte de `amount` (solo valor del servicio). */
  tip?: number;
  reference?: string;
  collectedBy?: string | null;
}

export async function createPayment(input: CreatePaymentInput): Promise<string> {
  if (!Number.isFinite(input.amount) || input.amount <= 0) {
    throw new Error('El monto del pago debe ser mayor a cero');
  }
  const tip = input.tip ?? 0;
  if (!Number.isFinite(tip) || tip < 0) {
    throw new Error('La propina no puede ser negativa');
  }
  const reference = input.reference ?? `PET-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const payload: Record<string, unknown> = {
    order_id: input.orderId,
    amount: input.amount,
    tip: Math.max(0, tip),
    method: input.method,
    status: 'APPROVED',
    reference,
    created_by: input.collectedBy ?? null,
    paid_at: new Date().toISOString(),
  };
  try {
    const result = await requireSupabase()
      .from('payments')
      .insert(payload)
      .select('id')
      .single();
    markOnline();
    return unwrap(result as DbResult<{ id: string }>, 'No se pudo registrar el pago').id;
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    markOffline();
    return queueCreate('payments', payload);
  }
}

export async function refundPayment(paymentId: string, amount: number): Promise<{ status: string; refundedAmount: number }> {
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('El monto del reembolso debe ser mayor a cero');
  }
  const sink = (data: unknown) =>
    data as unknown as { status: string; refundedAmount: number };
  try {
    // Unicamente el RPC refund_payment puede tocar los pagos: la politica de
    // escritura de la tabla solo admite INSERT (validando payments.manage y el
    // tope de sobrepago). El RPC valida el permiso payments.refund, el ambito
    // de la sede y conserva APPROVED en los reembolsos parciales.
    const { data, error } = await requireSupabase().rpc('refund_payment', {
      payment_id: paymentId,
      amount,
    });
    if (error) throw new Error(describeError(error));
    markOnline();
    return sink(data);
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    markOffline();
    await enqueue({
      id: clientId(),
      kind: 'RPC',
      rpcName: 'refund_payment',
      table: '',
      payload: { payment_id: paymentId, amount },
      createdAt: new Date().toISOString(),
    });
    // El corte deja el pago como esta (APPROVED): el sync reaplicara el RPC
    // y refrescara el dataset con el estado real.
    return { status: 'APPROVED', refundedAmount: 0 };
  }
}

/* -------------------------------- Reclamos --------------------------------- */

export interface CreateDamageClaimInput {
  orderId: string;
  description: string;
  estimatedCost?: number | null;
}

export async function createDamageClaim(input: CreateDamageClaimInput): Promise<string> {
  const payload: Record<string, unknown> = {
    order_id: input.orderId,
    description: input.description,
    estimated_cost: input.estimatedCost ?? null,
    status: 'OPEN',
  };
  try {
    const result = await requireSupabase()
      .from('damage_claims')
      .insert(payload)
      .select('id')
      .single();
    markOnline();
    return unwrap(result as DbResult<{ id: string }>, 'No se pudo crear el reclamo').id;
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    markOffline();
    return queueCreate('damage_claims', payload);
  }
}

/* ----------------------- Medios de la orden (Storage) ---------------------- */

export type MediaKind =
  | 'VALUABLE'
  | 'VEHICLE'
  | 'SIGNATURE'
  | 'DAMAGE'
  | 'RECEIPT'
  | 'PARKING';
export type MediaType = 'PHOTO' | 'VIDEO';

const MEDIA_BUCKET = 'media';

/**
 * Variantes de descarga que sirve Storage con transformacion al vuelo.
 *
 * La grilla pinta miniaturas de ~84 px y antes bajaba la foto completa (300 KB
 * por celda); con 200 px alcanza para 2x. El visor pide 640/960/1280 px segun
 * el ancho de pantalla, y el original queda en `url` para abrirlo a demanda.
 */
const MEDIA_THUMB = { width: 200, height: 200, resize: 'cover' as const, quality: 60 };
const MEDIA_PREVIEW = { width: 1280, quality: 72 } as const;
const MEDIA_PREVIEW_STEPS = [
  { width: 640, quality: 65 },
  { width: 960, quality: 68 },
] as const;

export interface OrderMediaItem {
  id: string;
  kind: MediaKind;
  mediaType: MediaType;
  /** Original en Storage (para inspeccionar de cerca). */
  url: string;
  /** Miniatura transformada; solo en fotos. */
  thumbUrl?: string;
  /** Version de pantalla completa transformada; solo en fotos. */
  previewUrl?: string;
  /** `srcset` 640/960/1280 para que el visor baje solo lo que necesita. */
  previewSrcset?: string;
  description: string | null;
  createdAt: string;
}

function detectMediaType(file: File): MediaType {
  if (file.type.startsWith('video/')) return 'VIDEO';
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  return ['mp4', 'm4v', 'mov', '3gp', '3g2', 'webm', 'avi', 'mkv'].includes(ext)
    ? 'VIDEO'
    : 'PHOTO';
}

/** Content-Type conocidos por extension, para cuando el navegador no informa. */
const MIME_BY_EXT: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  '3gp': 'video/3gpp',
  '3g2': 'video/3gpp2',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
};

/**
 * Content-Type de la subida.
 *
 * En el movil el archivo elegido a veces llega vacio o como
 * `application/octet-stream` (Descargas o el selector de documentos): Storage
 * lo rechaza aunque la extension sea valida. Se decide por la extension
 * cuando el navegador no informa un tipo util.
 */
function mediaContentType(file: File, ext: string, mediaType: MediaType): string {
  const declared = file.type.trim();
  if (/^(image|video)\//.test(declared)) return declared;
  return MIME_BY_EXT[ext] ?? (mediaType === 'VIDEO' ? 'video/mp4' : 'image/jpeg');
}

/**
 * Devuelve el archivo con el tipo corregido.
 *
 * Pasa el tipo por la propia referencia (y no por la opcion `contentType` de
 * la subida): el navegador arma el multipart con el tipo del Blob, asi que
 * `contentType` solo no evita el rechazo de Storage.
 */
function withContentType(file: File, type: string): File {
  if (file.type === type) return file;
  return new File([file], file.name, { type, lastModified: file.lastModified });
}

export interface UploadOrderMediaInput {
  orderId: string;
  file: File;
  kind: MediaKind;
  mediaType?: MediaType;
  description?: string | null;
  inspectionId?: string | null;
  /** Lado mayor maximo en px al comprimir. Por defecto 1280. */
  maxSize?: number;
  /** Calidad JPEG 0..1 al comprimir. Por defecto 0.75. */
  quality?: number;
}

export async function uploadOrderMedia(input: UploadOrderMediaInput): Promise<string> {
  // Se valida antes de tocar Storage: tamano y formato fuera de lo admitido se
  // detectan aca (mensaje claro) y no despues de haber creado media orden a media.
  const problem = mediaProblem(input.file);
  if (problem) throw new Error(problem);

  const mediaType = input.mediaType ?? detectMediaType(input.file);
  const fallbackExt = mediaType === 'VIDEO' ? 'mp4' : 'jpg';

  // Las fotos se comprimen antes de subir: la del movil pesa varios MB y no
  // aporta nada a 1280 px. Los videos van intactos.
  const file =
    mediaType === 'PHOTO'
      ? await compressImage(input.file, { maxSize: input.maxSize, quality: input.quality })
      : input.file;

  try {
    return await uploadOrderMediaRemote(input, file, mediaType, fallbackExt);
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    markOffline();
    // Sin red la evidencia se guarda en IndexedDB con su fila pendiente y el
    // sync la sube apenas vuelva la conexion.
    return queueMedia('order_media', {
      order_id: input.orderId,
      inspection_id: input.inspectionId ?? null,
      kind: input.kind,
      media_type: mediaType,
      description: input.description ?? null,
      filename: file.name,
    }, file);
  }
}

async function uploadOrderMediaRemote(
  input: UploadOrderMediaInput,
  file: File,
  mediaType: MediaType,
  fallbackExt: string,
): Promise<string> {
  const client = requireSupabase();
  const ext = file.name.split('.').pop()?.toLowerCase() || fallbackExt;
  const token = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const path = `${input.orderId}/${input.kind.toLowerCase()}/${token}.${ext}`;
  const contentType = mediaContentType(file, ext, mediaType);

  const attempt = (): Promise<{ error: { message: string } | null }> =>
    client.storage
      .from(MEDIA_BUCKET)
      .upload(path, withContentType(file, contentType), {
        // Las rutas llevan timestamp y token: el contenido de una URL nunca cambia,
        // asi que se puede cachear para siempre en lugar de una hora.
        cacheControl: '31536000, immutable',
        upsert: false,
        contentType,
      });

  let upload = await attempt();
  // Un solo reintento para fallos transitorios de red (timeout, socket): los
  // errores de tamano/formato/politica ya se descartaron arriba y no se repiten.
  if (upload.error && /timed? ?out|timeout|network|socket|abort|fetch|ECONN/i.test(upload.error.message)) {
    await new Promise((resolve) => setTimeout(resolve, 600));
    upload = await attempt();
  }
  if (upload.error) throw new Error(describeError(upload.error.message));

  const url = client.storage.from(MEDIA_BUCKET).getPublicUrl(path).data.publicUrl;
  const { error } = await client.from('order_media').insert({
    order_id: input.orderId,
    inspection_id: input.inspectionId ?? null,
    kind: input.kind,
    media_type: mediaType,
    storage_path: path,
    description: input.description ?? null,
  });
  if (error) throw new Error(describeError(error));
  return url;
}

/**
 * Guarda la firma (data URL del canvas) en Storage.
 *
 * Los canvas de firma exportan ya a JPEG: son trazos sobre blanco, y el PNG a
 * resolucion de pantalla pesaba varios cientos de KB sin verse mejor.
 */
function dataUrlToBlob(dataUrl: string): Blob {
  const parts = dataUrl.split(',', 2);
  const header = parts.length > 0 ? parts[0] : '';
  const data = parts.length > 1 ? parts[1] : '';
  const mimeMatch = header ? header.match(/:(.*?);/) : null;
  const mime = mimeMatch?.[1] ?? 'image/jpeg';
  const base64 = data ?? '';
  const byteString = atob(base64);
  const array = new Uint8Array(byteString.length);
  for (let i = 0; i < byteString.length; i++) {
    array[i] = byteString.charCodeAt(i);
  }
  return new Blob([array], { type: mime });
}

export async function saveSignature(orderId: string, dataUrl: string): Promise<string> {
  const blob = dataUrlToBlob(dataUrl);
  const file = new File([blob], `firma-${Date.now()}.jpg`, {
    type: blob.type || 'image/jpeg',
  });
  return uploadOrderMedia({
    orderId,
    file,
    kind: 'SIGNATURE',
    mediaType: 'PHOTO',
    maxSize: 1200,
  });
}

export async function listOrderMedia(orderId: string): Promise<OrderMediaItem[]> {
  const client = requireSupabase();
  let remote: OrderMediaItem[] = [];
  try {
    const { data, error } = await client
      .from('order_media')
      .select('id, kind, media_type, storage_path, description, created_at')
      .eq('order_id', orderId)
      .order('created_at', { ascending: true });
    if (error) throw new Error(describeError(error));
    remote = (data ?? []).map((m) => {
      const path = m.storage_path as string;
      const bucket = client.storage.from(MEDIA_BUCKET);
      const photo = m.media_type === 'PHOTO';
      const variant = (transform: { width: number; quality: number }) =>
        bucket.getPublicUrl(path, { transform }).data.publicUrl;
      const previewUrl = photo ? variant(MEDIA_PREVIEW) : undefined;
      return {
        id: m.id as string,
        kind: m.kind as MediaKind,
        mediaType: m.media_type as MediaType,
        url: bucket.getPublicUrl(path).data.publicUrl,
        thumbUrl: photo
          ? bucket.getPublicUrl(path, { transform: MEDIA_THUMB }).data.publicUrl
          : undefined,
        previewUrl,
        previewSrcset: previewUrl
          ? [
              ...MEDIA_PREVIEW_STEPS.map((step) => `${variant(step)} ${step.width}w`),
              `${previewUrl} ${MEDIA_PREVIEW.width}w`,
            ].join(', ')
          : undefined,
        description: (m.description as string | null) ?? null,
        createdAt: m.created_at as string,
      };
    });
  } catch (error) {
    // Sin red no hay filas remotas que mostrar: se pintan solo las pendientes.
    if (!isNetworkFailure(error)) throw error;
    markOffline();
  }
  return [...remote, ...(await pendingMediaItems(orderId))];
}

/**
 * Media de la orden que aun espera subida: el sync no la sincronizo y sin ella
 * la vista del operador no se enteraria de que la evidencia ya existe.
 */
async function pendingMediaItems(orderId: string): Promise<OrderMediaItem[]> {
  const { blobGet } = await import('@/lib/offline');
  const pending = await pendingMediaForOrder(orderId);
  const items: OrderMediaItem[] = [];
  for (const op of pending) {
    const blob = op.mediaId ? await blobGet(op.mediaId) : null;
    items.push({
      id: op.id,
      kind: op.payload.kind as MediaKind,
      mediaType: op.payload.media_type as MediaType,
      url: blob ? URL.createObjectURL(blob) : '',
      description: (op.payload.description as string | null) ?? null,
      createdAt: op.createdAt,
    });
  }
  return items;
}

/* ------------------------------- Servicios --------------------------------- */

export interface ServiceRecord {
  id: string;
  code: string;
  name: string;
  description: string | null;
  serviceType: string;
  billingUnit: string;
  price: number;
  taxRate: number;
  isActive: boolean;
}

export async function listServices(): Promise<ServiceRecord[]> {
  const { data, error } = await requireSupabase()
    .from('services')
    .select('id, code, name, description, service_type, billing_unit, price, tax_rate, is_active')
    .order('service_type', { ascending: true })
    .order('name', { ascending: true });
  if (error) throw new Error(describeError(error));
  return (data ?? []).map((s) => ({
    id: s.id as string,
    code: s.code as string,
    name: s.name as string,
    description: (s.description as string | null) ?? null,
    serviceType: s.service_type as string,
    billingUnit: s.billing_unit as string,
    price: Number(s.price ?? 0),
    taxRate: Number(s.tax_rate ?? 0),
    isActive: Boolean(s.is_active),
  }));
}

export interface ServiceInput {
  code: string;
  name: string;
  description?: string | null;
  serviceType: string;
  billingUnit: string;
  price: number;
  taxRate?: number;
  isActive?: boolean;
}

export async function createService(input: ServiceInput): Promise<string> {
  const result = await requireSupabase()
    .from('services')
    .insert({
      code: input.code.trim().toUpperCase(),
      name: input.name.trim(),
      description: input.description ?? null,
      service_type: input.serviceType,
      billing_unit: input.billingUnit,
      price: input.price,
      tax_rate: input.taxRate ?? 0,
      is_active: input.isActive ?? true,
    })
    .select('id')
    .single();
  return unwrap(result as DbResult<{ id: string }>, 'No se pudo crear el servicio').id;
}

export interface ServicePatch {
  name?: string;
  description?: string | null;
  serviceType?: string;
  billingUnit?: string;
  price?: number;
  taxRate?: number;
  isActive?: boolean;
}

export async function updateService(id: string, patch: ServicePatch): Promise<void> {
  const row: Record<string, unknown> = {};
  if (patch.name !== undefined) row.name = patch.name.trim();
  if (patch.description !== undefined) row.description = patch.description;
  if (patch.serviceType !== undefined) row.service_type = patch.serviceType;
  if (patch.billingUnit !== undefined) row.billing_unit = patch.billingUnit;
  if (patch.price !== undefined) row.price = patch.price;
  if (patch.taxRate !== undefined) row.tax_rate = patch.taxRate;
  if (patch.isActive !== undefined) row.is_active = patch.isActive;
  if (Object.keys(row).length === 0) return;
  const { error } = await requireSupabase().from('services').update(row).eq('id', id);
  if (error) throw new Error(describeError(error));
}

/* --------------------------- Asignacion de estaciones ---------------------- */

export interface UserStationLink {
  userId: string;
  stationId: string;
}

export async function listUserStations(): Promise<UserStationLink[]> {
  const { data, error } = await requireSupabase()
    .from('user_stations')
    .select('user_id, station_id');
  if (error) throw new Error(describeError(error));
  return (data ?? []).map((r) => ({
    userId: r.user_id as string,
    stationId: r.station_id as string,
  }));
}

export async function setUserStations(userId: string, stationIds: string[]): Promise<void> {
  const client = requireSupabase();
  const removed = await client.from('user_stations').delete().eq('user_id', userId);
  if (removed.error) throw new Error(describeError(removed.error));
  if (stationIds.length === 0) return;
  const rows = stationIds.map((stationId) => ({
    user_id: userId,
    station_id: stationId,
  }));
  const inserted = await client.from('user_stations').insert(rows);
  if (inserted.error) throw new Error(describeError(inserted.error));
}

/* --------------------------------- Turnos ---------------------------------- */

export interface ShiftRecord {
  id: string;
  code: string;
  name: string;
  startTime: string;
  endTime: string;
  isActive: boolean;
}

export async function listShifts(): Promise<ShiftRecord[]> {
  const { data, error } = await requireSupabase()
    .from('shift_schedules')
    .select('id, code, name, start_time, end_time, is_active')
    .order('start_time', { ascending: true });
  if (error) throw new Error(describeError(error));
  return (data ?? []).map((r) => ({
    id: r.id as string,
    code: r.code as string,
    name: r.name as string,
    startTime: (r.start_time as string).slice(0, 5),
    endTime: (r.end_time as string).slice(0, 5),
    isActive: Boolean(r.is_active),
  }));
}

export interface ShiftPatch {
  name?: string;
  startTime?: string;
  endTime?: string;
  isActive?: boolean;
}

export async function updateShift(id: string, patch: ShiftPatch): Promise<void> {
  const row: Record<string, unknown> = {};
  if (patch.name !== undefined) row.name = patch.name.trim();
  if (patch.startTime !== undefined) row.start_time = patch.startTime;
  if (patch.endTime !== undefined) row.end_time = patch.endTime;
  if (patch.isActive !== undefined) row.is_active = patch.isActive;
  if (Object.keys(row).length === 0) return;
  const { error } = await requireSupabase().from('shift_schedules').update(row).eq('id', id);
  if (error) throw new Error(describeError(error));
}

export interface ShiftClosureRecord {
  id: string;
  branchId: string;
  shiftId: string;
  shiftCode: string;
  entryDate: string;
  closedAt: string;
  collected: number;
  pending: number;
  reassigned: number;
}

/** Cierres de caja por turno (los mas recientes primero). */
export async function listShiftClosures(
  branchId?: string | null,
  limit = 30,
): Promise<ShiftClosureRecord[]> {
  let query = requireSupabase()
    .from('shift_closures')
    .select('id, branch_id, shift_id, entry_date, closed_at, collected, pending, reassigned, shift:shift_schedules(code)')
    .order('closed_at', { ascending: false })
    .limit(limit);
  if (branchId) query = query.eq('branch_id', branchId);
  const { data, error } = await query;
  if (error) throw new Error(describeError(error));
  return (data ?? []).map((r) => {
    const shift = (Array.isArray(r.shift) ? r.shift[0] : r.shift) as { code?: string } | null;
    return {
      id: r.id as string,
      branchId: r.branch_id as string,
      shiftId: r.shift_id as string,
      shiftCode: shift?.code ?? '—',
      entryDate: r.entry_date as string,
      closedAt: r.closed_at as string,
      collected: Number(r.collected ?? 0),
      pending: Number(r.pending ?? 0),
      reassigned: Number(r.reassigned ?? 0),
    };
  });
}

/* -------------------------------- Cronograma ------------------------------- */

/**
 * Una entrada del cronograma: una persona en un puesto (estacion) durante un
 * turno en una fecha concreta. El nombre/ubicacion del puesto se resuelve con
 * `station_id`; la persona con `user_id`.
 */
export interface ScheduleEntryRecord {
  id: string;
  entryDate: string;
  shiftId: string;
  stationId: string;
  userId: string;
  role: string;
  branchId: string | null;
  notes: string | null;
}

export interface ScheduleEntryInput {
  entryDate: string;
  shiftId: string;
  stationId: string;
  userId: string;
  role: string;
  branchId?: string | null;
  notes?: string | null;
}

/** Entradas del cronograma dentro de un rango de fechas (inclusive). */
export async function listScheduleEntries(
  from: string,
  to: string,
): Promise<ScheduleEntryRecord[]> {
  const { data, error } = await requireSupabase()
    .from('schedule_entries')
    .select('id, entry_date, shift_id, station_id, user_id, role, branch_id, notes')
    .gte('entry_date', from)
    .lte('entry_date', to)
    .order('entry_date', { ascending: true });
  if (error) throw new Error(describeError(error));
  return (data ?? []).map((r) => ({
    id: r.id as string,
    entryDate: r.entry_date as string,
    shiftId: r.shift_id as string,
    stationId: r.station_id as string,
    userId: r.user_id as string,
    role: r.role as string,
    branchId: (r.branch_id as string | null) ?? null,
    notes: (r.notes as string | null) ?? null,
  }));
}

export async function createScheduleEntry(input: ScheduleEntryInput): Promise<string> {
  const result = await requireSupabase()
    .from('schedule_entries')
    .insert({
      entry_date: input.entryDate,
      shift_id: input.shiftId,
      station_id: input.stationId,
      user_id: input.userId,
      role: input.role,
      branch_id: input.branchId ?? null,
      notes: input.notes ?? null,
    })
    .select('id')
    .single();
  return unwrap(result as DbResult<{ id: string }>, 'No se pudo crear la entrada del cronograma')
    .id;
}

export interface ScheduleEntryPatch {
  entryDate?: string;
  shiftId?: string;
  stationId?: string;
  userId?: string;
  role?: string;
  branchId?: string | null;
  notes?: string | null;
}

export async function updateScheduleEntry(id: string, patch: ScheduleEntryPatch): Promise<void> {
  const row: Record<string, unknown> = {};
  if (patch.entryDate !== undefined) row.entry_date = patch.entryDate;
  if (patch.shiftId !== undefined) row.shift_id = patch.shiftId;
  if (patch.stationId !== undefined) row.station_id = patch.stationId;
  if (patch.userId !== undefined) row.user_id = patch.userId;
  if (patch.role !== undefined) row.role = patch.role;
  if (patch.branchId !== undefined) row.branch_id = patch.branchId;
  if (patch.notes !== undefined) row.notes = patch.notes;
  if (Object.keys(row).length === 0) return;
  const { error } = await requireSupabase().from('schedule_entries').update(row).eq('id', id);
  if (error) throw new Error(describeError(error));
}

export async function deleteScheduleEntry(id: string): Promise<void> {
  const { error } = await requireSupabase().from('schedule_entries').delete().eq('id', id);
  if (error) throw new Error(describeError(error));
}

/* --------------------------- Notificaciones push --------------------------- */

export interface PushTokenRecord {
  userId: string;
  token: string;
  platform: string;
  userAgent: string | null;
}

/**
 * Registra (o reemplaza) el token FCM del dispositivo para el usuario actual.
 *
 * El reemplazo lo hace la base (RPC `register_push_token`, security definer):
 * el delete-then-insert del cliente quedaba bloqueado por RLS cuando el token
 * aun pertenecia a otra cuenta (mismo navegador) y chocaba con el unique.
 */
export async function registerPushToken(
  userId: string,
  token: string,
  platform = 'web',
  userAgent: string | null = null,
): Promise<void> {
  const { error } = await requireSupabase().rpc('register_push_token', {
    p_user_id: userId,
    p_token: token,
    p_platform: platform,
    p_user_agent: userAgent,
  });
  if (error) throw new Error(describeError(error));
}

export async function removePushToken(token: string): Promise<void> {
  const { error } = await requireSupabase().from('push_tokens').delete().eq('token', token);
  if (error) throw new Error(describeError(error));
}

/* ------------------------------- WhatsApp ---------------------------------- */

export interface WhatsAppPushNotice {
  userIds: string[];
  title: string;
  body: string;
  url?: string;
  data?: Record<string, string>;
}

export interface SendWhatsAppInput {
  /** Telefono destino (cualquier formato). Alternativa a `customerId`. */
  to?: string;
  /** Resuelve el telefono del cliente en el servidor. */
  customerId?: string;
  orderId?: string;
  branchId?: string;
  /** Texto libre (dentro de la ventana de 24h o con numero de prueba). */
  text?: string;
  /** Plantilla aprobada, para iniciar la conversacion fuera de la ventana. */
  template?: { name: string; language?: string; components?: unknown[] };
  /** Push combinado a los usuarios indicados (staff). */
  push?: WhatsAppPushNotice;
  /** Guardar en la bitacora `whatsapp_messages`. Default true. */
  record?: boolean;
}

export interface SendWhatsAppResult {
  ok: boolean;
  messageId?: string | null;
  push?: unknown;
}

/**
 * Envia un mensaje de WhatsApp (y opcionalmente push) via la Edge Function
 * `whatsapp-send`. Lanza si el envio falla; quien la invoca decide si es
 * best-effort (no debe romper el flujo operativo).
 */
export async function sendWhatsAppMessage(input: SendWhatsAppInput): Promise<SendWhatsAppResult> {
  const { data, error } = await requireSupabase().functions.invoke('whatsapp-send', { body: input });
  if (error) {
    // La Edge Function devuelve { error } con el motivo real (p.ej. falta de
    // configuracion); supabase-js solo expone un mensaje generico.
    let serverMessage: string | null = null;
    const context = (error as { context?: Response }).context;
    if (context && typeof context.clone === 'function') {
      try {
        const body = (await context.clone().json()) as { error?: string };
        serverMessage = body?.error ?? null;
      } catch {
        serverMessage = null;
      }
    }
    throw new Error(serverMessage ?? describeError(error));
  }
  const result = data as (SendWhatsAppResult & { error?: string }) | null;
  if (result?.error) throw new Error(result.error);
  return result ?? { ok: true };
}

export interface WhatsappMessage {
  id: string;
  /** `IN` = entrante (del cliente), `OUT` = enviado por la operacion. */
  direction: string;
  status: string | null;
  orderId: string | null;
  fromPhone: string | null;
  toPhone: string | null;
  body: string | null;
  error: string | null;
  createdAt: string;
}

/**
 * Bitacora de WhatsApp de la sede (entrantes y salientes), mas recientes
 * primero. Sirve para mostrar el estado del aviso al cliente, permitir
 * reenviarlo y detectar solicitudes entrantes ("pidio por WhatsApp").
 */
export async function listWhatsappMessages(
  branchId?: string | null,
  limit = 200,
): Promise<WhatsappMessage[]> {
  let query = requireSupabase()
    .from('whatsapp_messages')
    .select('id, direction, status, order_id, from_phone, to_phone, body, error, created_at')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (branchId) query = query.eq('branch_id', branchId);
  const { data, error } = await query;
  if (error) throw new Error(describeError(error));
  return (data ?? []).map((m) => ({
    id: m.id as string,
    direction: (m.direction as string) ?? 'OUT',
    status: (m.status as string | null) ?? null,
    orderId: (m.order_id as string | null) ?? null,
    fromPhone: (m.from_phone as string | null) ?? null,
    toPhone: (m.to_phone as string | null) ?? null,
    body: (m.body as string | null) ?? null,
    error: (m.error as string | null) ?? null,
    createdAt: (m.created_at as string) ?? '',
  }));
}

/* ------------------------------- Modulos ---------------------------------- */

/**
 * Activa o desactiva un modulo para toda la plataforma (salvo DEVELOPER).
 * Requiere el permiso `modules.manage`.
 */
export async function setModuleActive(moduleKey: string, active: boolean): Promise<void> {
  const { error } = await requireSupabase().rpc('set_module_active', {
    p_key: moduleKey,
    p_active: active,
  });
  if (error) throw new Error(describeError(error));
}

/**
 * Guarda un valor de configuracion global (p.ej. el layout del formulario de
 * recepcion). Requiere el permiso `modules.manage`.
 */
export async function setAppSetting(key: string, value: string): Promise<void> {
  const { error } = await requireSupabase().rpc('set_app_setting', {
    p_key: key,
    p_value: value,
  });
  if (error) throw new Error(describeError(error));
}

/**
 * Muestra u oculta un modulo para un rol. Requiere `modules.manage`.
 */
export async function setModuleRole(
  moduleKey: string,
  roleCode: string,
  enabled: boolean,
): Promise<void> {
  const { error } = await requireSupabase().rpc('set_module_role', {
    p_key: moduleKey,
    p_role: roleCode,
    p_enabled: enabled,
  });
  if (error) throw new Error(describeError(error));
}

/* ------------------------------- Auditoria -------------------------------- */

export type AuditKind = 'user_action' | 'process' | 'system';
export type AuditStatus = 'success' | 'error';
export type AuditSource = 'web' | 'rpc' | 'edge' | 'cron' | 'db';

export interface AuditEventInput {
  action: string;
  kind?: AuditKind;
  module?: string | null;
  entityType?: string | null;
  entityId?: string | null;
  status?: AuditStatus;
  message?: string | null;
  detail?: Record<string, unknown> | null;
  durationMs?: number | null;
  source?: AuditSource;
  requestId?: string | null;
}

/**
 * Registra un evento de auditoria a nombre del usuario de la sesion.
 *
 * Es best-effort: si falla (p.ej. sin red) no lanza, para no romper la accion
 * del usuario que se estaba registrando.
 */
export async function logAuditEvent(input: AuditEventInput): Promise<void> {
  try {
    const { error } = await requireSupabase().rpc('log_audit_event', {
      p_action: input.action,
      p_kind: input.kind ?? 'user_action',
      p_module: input.module ?? null,
      p_entity_type: input.entityType ?? null,
      p_entity_id: input.entityId ?? null,
      p_status: input.status ?? 'success',
      p_message: input.message ?? null,
      p_detail: input.detail ?? null,
      p_duration_ms: input.durationMs ?? null,
      p_source: input.source ?? 'web',
      p_request_id: input.requestId ?? null,
    });
    if (error) throw new Error(describeError(error));
  } catch {
    /* la auditoria nunca debe romper el flujo del usuario */
  }
}

export interface AuditLogRecord {
  id: string;
  createdAt: string;
  actorId: string | null;
  actorRole: string | null;
  branchId: string | null;
  kind: string;
  source: string | null;
  module: string | null;
  action: string;
  entityType: string | null;
  entityId: string | null;
  status: AuditStatus;
  message: string | null;
  detail: Record<string, unknown> | null;
  durationMs: number | null;
  requestId: string | null;
  actor: { name: string; lastName: string } | null;
  branch: { name: string } | null;
}

export interface AuditLogFilters {
  limit?: number;
  before?: string | null;
  actorId?: string | null;
  kind?: AuditKind | null;
  status?: AuditStatus | null;
  module?: string | null;
  search?: string | null;
}

/** Bitacora filtrable. Requiere el permiso `audit.view`. */
export async function listAuditLog(filters: AuditLogFilters = {}): Promise<AuditLogRecord[]> {
  const { data, error } = await requireSupabase().rpc('list_audit_log', {
    p_limit: filters.limit ?? 100,
    p_before: filters.before ?? null,
    p_actor: filters.actorId ?? null,
    p_kind: filters.kind ?? null,
    p_status: filters.status ?? null,
    p_module: filters.module ?? null,
    p_search: filters.search ?? null,
  });
  if (error) throw new Error(describeError(error));
  return ((data ?? []) as Array<Record<string, unknown>>).map((row) => {
    const actor = row.actor as { name?: string; last_name?: string } | null;
    const branch = row.branch as { name?: string } | null;
    return {
      id: row.id as string,
      createdAt: row.created_at as string,
      actorId: (row.actor_id as string | null) ?? null,
      actorRole: (row.actor_role as string | null) ?? null,
      branchId: (row.branch_id as string | null) ?? null,
      kind: (row.kind as string) ?? 'user_action',
      source: (row.source as string | null) ?? null,
      module: (row.module as string | null) ?? null,
      action: row.action as string,
      entityType: (row.entity_type as string | null) ?? null,
      entityId: (row.entity_id as string | null) ?? null,
      status: (row.status as AuditStatus) ?? 'success',
      message: (row.message as string | null) ?? null,
      detail: (row.detail as Record<string, unknown> | null) ?? null,
      durationMs: row.duration_ms == null ? null : Number(row.duration_ms),
      requestId: (row.request_id as string | null) ?? null,
      actor: actor ? { name: actor.name ?? '', lastName: actor.last_name ?? '' } : null,
      branch: branch ? { name: branch.name ?? '' } : null,
    };
  });
}
