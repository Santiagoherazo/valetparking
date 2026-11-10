/**
 * Seed de "demo minima" para Supabase.
 *
 * Crea: roles, sedes, servicios, tarifas, cupones, espacios, cuentas
 * (admin/staff/clientes) y un historico reciente de ordenes completadas +
 * algunas ordenes activas. Respeta los triggers de la base (totales, historial,
 * transiciones, inspecciones y pagos).
 *
 * Uso:
 *   $env:SUPABASE_URL="https://xxx.supabase.co"
 *   $env:SUPABASE_SERVICE_ROLE_KEY="..."
 *   node scripts/seed-supabase.mjs
 *
 * Tambien lee un archivo .env.seed en la raiz (ver .env.seed.example).
 */

import { createClient } from '@supabase/supabase-js';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function loadEnvFile(file) {
  const path = resolve(root, file);
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (match && !process.env[match[1]]) {
      process.env[match[1]] = match[2].replace(/^["']|["']$/g, '');
    }
  }
}

loadEnvFile('.env.seed');
loadEnvFile('apps/web/.env');
loadEnvFile('.env');

const url = process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const PASSWORD = process.env.SEED_PASSWORD;

if (!url || !serviceKey) {
  console.error('Falta configurar las credenciales del proyecto.');
  process.exit(1);
}

if (!PASSWORD) {
  console.error(
    'Falta SEED_PASSWORD: define una clave para las cuentas sembradas (no hay una por defecto).',
  );
  process.exit(1);
}

if (!/(localhost|127\.0\.0\.1)/.test(url)) {
  console.warn(`Aviso: el seed apunta a un proyecto no local (${url}); creara cuentas ahi.`);
}

const supabase = createClient(url, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

let numberingClient = null;

/* --------------------------- utilidades ----------------------------------- */

function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

const rng = makeRng(20260901);
let paymentSeq = 0;
const pick = (arr) => arr[Math.floor(rng() * arr.length)];
const randInt = (min, max) => Math.floor(rng() * (max - min + 1)) + min;
const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

function iso(daysAgo, hour = 12, minute = 0) {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  d.setHours(hour, minute, 0, 0);
  return d.toISOString();
}

function log(message) {
  console.log(`  ${message}`);
}

async function must(promise, context) {
  const { data, error } = await promise;
  if (error) throw new Error(`${context}: ${error.message}`);
  return data;
}

/* ------------------------------ catalogos --------------------------------- */

const BRANCHES = [
  { code: 'NORTE', name: 'Sede Norte', city: 'Bogota', address: 'Calle 100 #15-20', total_capacity: 120, timezone: 'America/Bogota' },
  { code: 'CENTRO', name: 'Sede Centro', city: 'Bogota', address: 'Carrera 7 #32-10', total_capacity: 80, timezone: 'America/Bogota' },
];

const SERVICES = [
  { code: 'PARK_HORA', name: 'Parqueadero por hora', service_type: 'PARKING', billing_unit: 'HOUR', price: 6500, tax_rate: 0 },
  { code: 'PARK_DIA', name: 'Parqueadero dia completo', service_type: 'PARKING', billing_unit: 'DAY', price: 42000, tax_rate: 0 },
  { code: 'PARK_VIP', name: 'Parqueadero VIP por hora', service_type: 'PARKING', billing_unit: 'HOUR', price: 12500, tax_rate: 0 },
  { code: 'VALET_PARK', name: 'Valet parking', service_type: 'VALET', billing_unit: 'FIXED', price: 35000, tax_rate: 0 },
  { code: 'DRIVER_H', name: 'Conductor por hora', service_type: 'DRIVER', billing_unit: 'HOUR', price: 26000, tax_rate: 0 },
];

const COUPONS = [
  { code: 'BIENVENIDO10', type: 'PERCENT', value: 10, max_uses: 500, is_active: true },
  { code: 'DESCUENTO5000', type: 'AMOUNT', value: 5000, max_uses: 200, is_active: true },
];

const STAFF = [
  { email: 'admin@valetparking.local', name: 'Ana', lastName: 'Administradora', role: 'ADMIN', branch: null, doc: '1000000001' },
  { email: 'banco@valetparking.local', name: 'Beto', lastName: 'Banco', role: 'BANCO', branch: 'NORTE', doc: '1000000010' },
  { email: 'key@valetparking.local', name: 'Karla', lastName: 'Key', role: 'KEY', branch: 'NORTE', doc: '1000000011' },
  { email: 'valet1@valetparking.local', name: 'Valentina', lastName: 'Valet', role: 'VALET', branch: 'NORTE', doc: '1000000004' },
  { email: 'valet2@valetparking.local', name: 'Victor', lastName: 'Valet', role: 'VALET', branch: 'NORTE', doc: '1000000005' },
];

// Estaciones: los clientes servidos por cada sede.
const STATIONS = [
  { code: 'MISTURA', name: 'Restaurante Mistura', type: 'RESTAURANT', branch: 'NORTE', address: 'Calle 100 #15-20' },
  { code: 'BANCO_ANDINO', name: 'Banco Andino', type: 'BANK', branch: 'NORTE', address: 'Calle 100 #15-20' },
  { code: 'HOTEL_ZOOM', name: 'Hotel Zoom', type: 'HOTEL', branch: 'CENTRO', address: 'Carrera 7 #32-10' },
];

const CLIENT_NAMES = [
  ['Carlos', 'Ramirez'], ['Maria', 'Gomez'], ['Andres', 'Perez'], ['Laura', 'Torres'],
  ['Julian', 'Castillo'], ['Sofia', 'Herrera'], ['Diego', 'Moreno'], ['Camila', 'Rojas'],
  ['Felipe', 'Navarro'], ['Paula', 'Suarez'],
];

const PLATE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
function plate() {
  const l = () => PLATE_LETTERS[Math.floor(rng() * PLATE_LETTERS.length)];
  return `${l()}${l()}${l()}${randInt(100, 999)}`;
}

/* ------------------------------- upserts ---------------------------------- */

async function upsertByCode(table, rows) {
  const out = {};
  for (const row of rows) {
    const data = await must(
      supabase.from(table).upsert(row, { onConflict: 'code' }).select('id, code').single(),
      `upsert ${table} ${row.code}`,
    );
    out[data.code] = data.id;
  }
  return out;
}

async function ensureSpaces(branchId, prefix, count, startFloor) {
  const rows = [];
  let n = 1;
  for (let i = 0; i < count; i += 1) {
    const zone = ['A', 'B', 'C'][i % 3];
    const type = i % 17 === 0 ? 'VIP' : i % 13 === 0 ? 'MOTORCYCLE' : i % 11 === 0 ? 'EV' : i % 19 === 0 ? 'ACCESSIBLE' : 'STANDARD';
    rows.push({
      branch_id: branchId,
      code: `${prefix}-${zone}${String(n).padStart(3, '0')}`,
      zone,
      floor: startFloor + (i % 2),
      space_type: type,
      status: 'AVAILABLE',
    });
    n += 1;
  }
  // eslint-disable-next-line no-unused-vars
  const { error } = await supabase.from('parking_spaces').upsert(rows, { onConflict: 'branch_id,code' });
  if (error) throw new Error(`espacios: ${error.message}`);
  return rows.length;
}

/* -------------------------------- usuarios -------------------------------- */

async function findUserByEmail(email) {
  const data = await must(
    supabase.from('users').select('id').eq('email', email).maybeSingle(),
    `buscar usuario ${email}`,
  );
  return data?.id ?? null;
}

async function ensureUser({ email, name, lastName, role, branchId, doc, documentType = 'CC' }) {
  const metadata = {
    name,
    last_name: lastName,
    document_type: documentType,
    document_number: doc,
    role_code: role,
  };
  const { data, error } = await supabase.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: metadata,
  });

  let id = data?.user?.id ?? null;
  if (error && !/already|registered|exists/i.test(error.message)) {
    throw new Error(`usuario ${email}: ${error.message}`);
  }
  if (!id) id = await findUserByEmail(email);
  if (!id) {
    const list = await supabase.auth.admin.listUsers({ page: 1, perPage: 1000 });
    id = list.data?.users.find((u) => u.email === email)?.id ?? null;
  }
  if (!id) throw new Error(`No se pudo obtener el id de ${email}`);

  const roleRow = await must(supabase.from('roles').select('id').eq('code', role).single(), `rol ${role}`);
  await must(
    supabase
      .from('users')
      .update({
        role_id: roleRow.id,
        branch_id: branchId,
        name,
        last_name: lastName,
        document_type: documentType,
        document_number: doc,
        status: 'ACTIVE',
      })
      .eq('id', id),
    `actualizar perfil ${email}`,
  );
  return id;
}

/**
 * Cliente: persona SIN cuenta (auth_user_id null). Solo datos + vehiculos.
 */
async function ensureCustomer({ email, name, lastName, doc, documentType = 'CC' }) {
  const existing = await must(
    supabase.from('customers').select('id').eq('document_number', doc).maybeSingle(),
    `buscar cliente ${doc}`,
  );
  if (existing?.id) return existing.id;

  const created = await must(
    supabase
      .from('customers')
      .insert({
        branch_id: null,
        name,
        last_name: lastName,
        document_type: documentType,
        document_number: doc,
        email,
        phone: `30${randInt(10000000, 99999999)}`,
        status: 'ACTIVE',
      })
      .select('id')
      .single(),
    `crear cliente ${doc}`,
  );
  return created.id;
}

/* -------------------------------- ordenes --------------------------------- */

async function nextOrderNumber() {
  // `next_order_number()` exige `auth.uid()` con permiso `orders.create`; el
  // cliente service_role no tiene usuario. Se numera con una sesion de ADMIN y
  // se sigue escribiendo con el cliente service_role.
  if (!numberingClient) {
    numberingClient = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { error } = await numberingClient.auth.signInWithPassword({
      email: 'admin@valetparking.local',
      password: PASSWORD,
    });
    if (error) throw new Error(`login para numerar ordenes: ${error.message}`);
  }
  return must(numberingClient.rpc('next_order_number'), 'next_order_number');
}

async function createOrderShell({ branchId, userId, vehicleId, createdAt, source, services }) {
  const orderNumber = await nextOrderNumber();
  const order = await must(
    supabase
      .from('orders')
      .insert({
        order_number: orderNumber,
        branch_id: branchId,
        customer_id: userId,
        vehicle_id: vehicleId,
        status: 'PENDING',
        source,
        requested_at: createdAt,
        created_at: createdAt,
      })
      .select('id, total')
      .single(),
    `crear orden ${orderNumber}`,
  );

  const items = services.map((svc) => {
    const discount = 0;
    return {
      order_id: order.id,
      service_id: svc.id,
      quantity: svc.quantity ?? 1,
      unit_price: svc.unit_price,
      discount,
      subtotal: round2((svc.quantity ?? 1) * svc.unit_price - discount),
      status: 'ACTIVE',
      created_at: createdAt,
    };
  });
  await must(supabase.from('order_items').insert(items), 'crear items');

  const refreshed = await must(
    supabase.from('orders').select('id, total').eq('id', order.id).single(),
    'leer totales',
  );
  return { id: order.id, orderNumber, total: Number(refreshed.total) };
}

async function addInspection({ orderId, vehicleId, type, createdAt, inspectedBy }) {
  await must(
    supabase.from('vehicle_inspections').insert({
      order_id: orderId,
      vehicle_id: vehicleId,
      inspected_by: inspectedBy,
      inspection_type: type,
      mileage: randInt(15000, 120000),
      fuel_level: randInt(25, 100),
      has_damage: rng() < 0.08,
      customer_signed: true,
      created_at: createdAt,
    }),
    `inspeccion ${type}`,
  );
}

async function completeOrder({ orderId, vehicleId, createdAt, completedAt, inspectedBy }) {
  await addInspection({ orderId, vehicleId, type: 'ENTRY', createdAt, inspectedBy });
  await must(supabase.from('orders').update({ status: 'IN_PROGRESS' }).eq('id', orderId), 'in progress');
  await addInspection({ orderId, vehicleId, type: 'EXIT', createdAt: completedAt, inspectedBy });

  const totals = await must(supabase.from('orders').select('total').eq('id', orderId).single(), 'total');
  await must(
    supabase.from('payments').insert({
      order_id: orderId,
      amount: Number(totals.total),
      method: pick(['CASH', 'CARD', 'PSE', 'TRANSFER', 'WALLET']),
      status: 'APPROVED',
      reference: `SEED-${orderId.slice(0, 8)}-${(paymentSeq += 1).toString(36)}`,
      paid_at: completedAt,
      created_at: completedAt,
    }),
    'crear pago',
  );

  await must(
    supabase.from('order_items').update({ status: 'COMPLETED' }).eq('order_id', orderId),
    'completar items',
  );
  await must(
    supabase.from('orders').update({ status: 'COMPLETED', completed_at: completedAt }).eq('id', orderId),
    'completar orden',
  );
}

async function addRating({ orderId, userId, staffId, createdAt }) {
  await must(
    supabase.from('ratings').insert({
      order_id: orderId,
      customer_id: userId,
      staff_id: staffId,
      score: pick([4, 5, 5, 5, 3]),
      nps: pick([8, 9, 10, 10, 7]),
      comment: null,
      created_at: createdAt,
    }),
    'crear rating',
  ).catch(() => undefined);
}

/* --------------------------------- main ----------------------------------- */

async function main() {
  console.log('Aplicando seed de demo minima...');

  const roles = await upsertByCode('roles', [
    { code: 'ADMIN', name: 'Administrador', is_system: true },
    { code: 'VALET', name: 'Valet', is_system: true },
    { code: 'BANCO', name: 'Banco', is_system: true },
    { code: 'KEY', name: 'Key', is_system: true },
    { code: 'CUSTOMER', name: 'Cliente', is_system: true },
  ]);
  log(`roles: ${Object.keys(roles).length}`);

  // Eliminar cuentas heredadas del modelo de roles anterior.
  const LEGACY_STAFF = ['supervisor@valetparking.local', 'cajero@valetparking.local', 'driver1@valetparking.local'];
  for (const email of LEGACY_STAFF) {
    const legacy = await must(
      supabase.from('users').select('id').eq('email', email).maybeSingle(),
      `buscar legado ${email}`,
    );
    if (!legacy?.id) continue;
    await supabase.auth.admin.deleteUser(legacy.id).catch(() => {});
    await supabase
      .from('users')
      .delete()
      .eq('id', legacy.id)
      .then(
        () => {},
        () => {},
      );
  }
  log('legado: limpiado');

  const branches = await upsertByCode('branches', BRANCHES);
  log(`sedes: ${Object.keys(branches).length}`);

  const stations = await upsertByCode(
    'stations',
    STATIONS.map((w) => ({
      code: w.code,
      name: w.name,
      type: w.type,
      address: w.address,
      branch_id: branches[w.branch],
    })),
  );
  log(`estaciones: ${Object.keys(stations).length}`);

  // Sectores del patio, dos por sede: son los que trae el form del banco.
  const sectors = await upsertByCode(
    'sectors',
    Object.keys(branches).flatMap((branchCode) => [
      { code: `${branchCode}-A`, name: 'Sector A', branch_id: branches[branchCode] },
      { code: `${branchCode}-B`, name: 'Sector B', branch_id: branches[branchCode] },
    ]),
  );
  log(`sectores: ${Object.keys(sectors).length}`);

  // Cada banco arranca con el primer sector de su sede ya preseleccionado.
  for (const w of STATIONS.filter((station) => station.type === 'BANK')) {
    const sectorId = sectors[`${w.branch}-A`];
    if (!sectorId) continue;
    const { error } = await supabase
      .from('stations')
      .update({ default_sector_id: sectorId })
      .eq('code', w.code);
    if (error) throw new Error(`sector por defecto de ${w.code}: ${error.message}`);
  }

  const services = await upsertByCode('services', SERVICES);
  log(`servicios: ${Object.keys(services).length}`);

  await upsertByCode('coupons', COUPONS.map((c) => ({ ...c, valid_from: iso(120).slice(0, 10) })));
  log('cupones ok');

  const parkingServices = ['PARK_HORA', 'PARK_DIA', 'PARK_VIP'];

  // Tarifas por vehiculo (una vez).
  const { count: rateCount, error: rateError } = await supabase
    .from('service_rates')
    .select('id', { count: 'exact', head: true });
  if (rateError) throw new Error(`tarifas: ${rateError.message}`);
  if (!rateCount) {
    const rows = [];
    for (const code of parkingServices) {
      rows.push({ service_id: services[code], branch_id: branches.NORTE, vehicle_type: 'CAR', price: SERVICES.find((s) => s.code === code).price });
      rows.push({ service_id: services[code], branch_id: branches.NORTE, vehicle_type: 'SUV', price: SERVICES.find((s) => s.code === code).price + 2000 });
    }
    await must(supabase.from('service_rates').insert(rows), 'tarifas');
    log(`tarifas: ${rows.length}`);
  }

  await ensureSpaces(branches.NORTE, 'N', 90, 1);
  await ensureSpaces(branches.CENTRO, 'C', 60, 1);
  log('espacios ok');

  // Cuentas de personal.
  const staffIds = {};
  for (const s of STAFF) {
    staffIds[s.email] = await ensureUser({
      email: s.email,
      name: s.name,
      lastName: s.lastName,
      role: s.role,
      branchId: s.branch ? branches[s.branch] : null,
      doc: s.doc,
    });
  }
  log(`staff: ${Object.keys(staffIds).length}`);

  await must(
    supabase
      .from('user_stations')
      .upsert(
        { user_id: staffIds['valet1@valetparking.local'], station_id: stations.MISTURA },
        { onConflict: 'user_id,station_id' },
      ),
    'asignar valet a estacion MISTURA',
  );

  const inspectors = [staffIds['valet1@valetparking.local'], staffIds['valet2@valetparking.local']];

  // Clientes con vehiculos.
  const clients = [];
  for (let i = 0; i < CLIENT_NAMES.length; i += 1) {
    const [name, lastName] = CLIENT_NAMES[i];
    const email = `cliente${i + 1}@valetparking.local`;
    const id = await ensureCustomer({
      email,
      name,
      lastName,
      doc: `200000000${i + 1}`,
    });

    let vehicleId = null;
    const existing = await must(
      supabase.from('vehicles').select('id').eq('customer_id', id).limit(1).maybeSingle(),
      'buscar vehiculo',
    );
    if (existing?.id) {
      vehicleId = existing.id;
    } else {
      const v = await must(
        supabase
          .from('vehicles')
          .insert({
            customer_id: id,
            plate: plate(),
            brand: pick(['Renault', 'Chevrolet', 'Mazda', 'Kia', 'Toyota', 'Nissan']),
            model: pick(['Logan', 'Onix', '3', 'Rio', 'Corolla', 'Versa']),
            year: randInt(2015, 2024),
            color: pick(['Blanco', 'Negro', 'Gris', 'Rojo', 'Azul']),
            vehicle_type: pick(['CAR', 'CAR', 'CAR', 'SUV', 'MOTORCYCLE']),
          })
          .select('id')
          .single(),
        'crear vehiculo',
      );
      vehicleId = v.id;
    }

    clients.push({ id, vehicleId, name, lastName });
  }
  log(`clientes: ${clients.length}`);

  const { count: existingOrders } = await supabase
    .from('orders')
    .select('id', { count: 'exact', head: true });
  const skipOrders = (existingOrders ?? 0) > 0;
  if (skipOrders) log(`ordenes existentes: ${existingOrders} (se omite la generacion)`);

  // Historico de ordenes completadas en los ultimos 45 dias.
  let completed = 0;
  for (const client of clients) {
    if (skipOrders) break;
    const orderCount = randInt(3, 6);
    for (let k = 0; k < orderCount; k += 1) {
      const daysAgo = randInt(1, 45);
      const createdAt = iso(daysAgo, randInt(7, 20), randInt(0, 59));
      const completedAt = iso(daysAgo, Math.min(23, new Date(createdAt).getHours() + randInt(1, 4)), randInt(0, 59));
      const svcCode = pick(parkingServices);
      const base = SERVICES.find((s) => s.code === svcCode).price;
      const orderServices = [{ id: services[svcCode], unit_price: base, quantity: randInt(1, 3) }];
      if (rng() < 0.35) orderServices.push({ id: services.VALET_PARK, unit_price: SERVICES.find((s) => s.code === 'VALET_PARK').price, quantity: 1 });

      const order = await createOrderShell({
        branchId: rng() < 0.7 ? branches.NORTE : branches.CENTRO,
        userId: client.id,
        vehicleId: client.vehicleId,
        createdAt,
        source: pick(['APP', 'WEB', 'WALK_IN']),
        services: orderServices,
      });
      await completeOrder({
        orderId: order.id,
        vehicleId: client.vehicleId,
        createdAt,
        completedAt,
        inspectedBy: pick(inspectors),
      });
      if (rng() < 0.5) {
        await addRating({ orderId: order.id, userId: client.id, staffId: pick(inspectors), createdAt: completedAt });
      }
      completed += 1;
    }
  }
  log(`ordenes completadas: ${completed}`);

  // Ordenes activas (PENDING y una en parqueo) para operar.
  const activeSpecs = [
    { status: 'PENDING' },
    { status: 'PENDING' },
    { status: 'PARKED' },
    { status: 'PARKED' },
    { status: 'IN_PROGRESS' },
  ];
  let active = 0;
  for (let i = 0; i < activeSpecs.length; i += 1) {
    if (skipOrders) break;
    const client = clients[i % clients.length];
    const branchId = branches.NORTE;
    const createdAt = iso(0, randInt(7, Math.max(8, new Date().getHours())), randInt(0, 59));
    const order = await createOrderShell({
      branchId,
      userId: client.id,
      vehicleId: client.vehicleId,
      createdAt,
      source: 'WALK_IN',
      services: [{ id: services.PARK_HORA, unit_price: 6500, quantity: 1 }],
    });

    // Inspeccion ENTRY para los que ya estan en curso.
    if (activeSpecs[i].status !== 'PENDING') {
      await addInspection({ orderId: order.id, vehicleId: client.vehicleId, type: 'ENTRY', createdAt, inspectedBy: inspectors[0] });
      await must(supabase.from('orders').update({ status: 'IN_PROGRESS' }).eq('id', order.id), 'activar orden');
    }

    if (activeSpecs[i].status === 'PARKED') {
      // La transicion a PARKED exige una foto de la placa (mig. 43).
      await must(
        supabase.from('order_media').insert({
          order_id: order.id,
          kind: 'PARKING',
          media_type: 'PHOTO',
          storage_path: `seed/${order.id}/placa.jpg`,
          created_at: createdAt,
        }),
        'evidencia de parqueo',
      );
      const item = await must(
        supabase.from('order_items').select('id').eq('order_id', order.id).single(),
        'item para parqueo',
      );
      const space = await must(
        supabase.from('parking_spaces').select('id').eq('branch_id', branchId).eq('status', 'AVAILABLE').limit(1).maybeSingle(),
        'espacio disponible',
      );
      await must(
        supabase.from('parking_operations').insert({
          order_item_id: item.id,
          vehicle_id: client.vehicleId,
          parking_space_id: space?.id ?? null,
          ticket_code: `T-${1000 + i}`,
          entry_at: createdAt,
          parked_at: createdAt,
          status: 'PARKED',
        }),
        'crear parqueo',
      );
    }

    // Asignacion de valet para las activas.
    if (activeSpecs[i].status !== 'PENDING') {
      const item = await must(
        supabase.from('order_items').select('id').eq('order_id', order.id).single(),
        'item para asignar',
      );
      await must(
        supabase.from('service_assignments').insert({
          order_item_id: item.id,
          staff_id: staffIds['valet1@valetparking.local'],
          assignment_role: 'VALET',
          status: 'ASSIGNED',
          assigned_at: createdAt,
        }),
        'crear asignacion',
      );
    }
    active += 1;
  }
  log(`ordenes activas: ${active}`);

  console.log('Seed completado.');
  console.log('');
  console.log('Cuentas (password: la definida en SEED_PASSWORD):');
  for (const s of STAFF) console.log(`  ${s.role.padEnd(12)} ${s.email}`);
  console.log(`  CUSTOMER     ${CLIENT_NAMES.length} clientes de datos (sin cuenta)`);
}

main().catch((error) => {
  console.error('Seed fallo:', error.message ?? error);
  process.exit(1);
});
