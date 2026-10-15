/**
 * Espejo local de filas creadas sin red y cache de ids de rol.
 *
 * Cuando un flujo crea un cliente o un vehiculo estando offline, la fila no
 * existe en la base ni en el snapshot persistido del dataset: durante el corte,
 * las busquedas (`findCustomerByPhone`, `findVehicleByPlate`) deben seguir
 * encontrandola para no duplicar el registro al continuar el flujo (p.ej.
 * recibir dos vehiculos del mismo cliente nuevo).
 *
 * Las filas se guardan en una lista plana por tabla y se retiran cuando la
 * operacion del outbox que las creo se sincroniza (lo hace `lib/offline/sync`).
 */

import { kvGet, kvSet, withKvLock } from '@/lib/offline/db';

const LOCAL_CUSTOMERS_KEY = 'local.customers';
const LOCAL_VEHICLES_KEY = 'local.vehicles';
const ROLES_KEY = 'roles.cache';

export interface LocalCustomerRow {
  id: string;
  branch_id: string | null;
  name: string;
  last_name: string;
  email: string | null;
  phone: string;
  document_type: string | null;
  document_number: string | null;
  status: 'ACTIVE';
}

export interface LocalVehicleRow {
  id: string;
  customer_id: string;
  plate: string;
  brand: string | null;
  model: string | null;
  year: number | null;
  color: string | null;
  vehicle_type: string;
  status: 'ACTIVE';
}

async function readRows<T>(key: string): Promise<T[]> {
  return (await kvGet<T[]>(key)) ?? [];
}

async function writeRows<T>(key: string, rows: T[]): Promise<void> {
  await kvSet(key, rows);
}

export async function listLocalCustomers(): Promise<LocalCustomerRow[]> {
  return readRows<LocalCustomerRow>(LOCAL_CUSTOMERS_KEY);
}

export async function listLocalVehicles(): Promise<LocalVehicleRow[]> {
  return readRows<LocalVehicleRow>(LOCAL_VEHICLES_KEY);
}

export async function addLocalCustomer(row: LocalCustomerRow): Promise<void> {
  await withKvLock(async () => {
    const rows = await listLocalCustomers();
    await writeRows(LOCAL_CUSTOMERS_KEY, [...rows, row]);
  });
}

export async function addLocalVehicle(row: LocalVehicleRow): Promise<void> {
  await withKvLock(async () => {
    const rows = await listLocalVehicles();
    await writeRows(LOCAL_VEHICLES_KEY, [...rows, row]);
  });
}

export async function removeLocalRow(
  table: 'customers' | 'vehicles',
  id: string,
): Promise<void> {
  await withKvLock(async () => {
    const key = table === 'vehicles' ? LOCAL_VEHICLES_KEY : LOCAL_CUSTOMERS_KEY;
    const rows = await readRows<{ id: string }>(key);
    await writeRows(key, rows.filter((r) => r.id !== id));
  });
}

/* ------------------------------- Roles (ids) ------------------------------ */

export async function listRoleIdCache(): Promise<Record<string, string>> {
  return (await kvGet<Record<string, string>>(ROLES_KEY)) ?? {};
}

export async function rememberRoleIds(map: Record<string, string>): Promise<void> {
  await withKvLock(async () => {
    const merged = { ...(await listRoleIdCache()), ...map };
    await kvSet(ROLES_KEY, merged);
  });
}
