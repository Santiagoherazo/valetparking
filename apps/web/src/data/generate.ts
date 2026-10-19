/**
 * Genera el dataset de la demo.
 *
 * Reproduce una operacion de valet parking plausible durante 60 dias: picos de
 * llegada en la manana (8-10) y en la tarde (17-19), estancias mas largas en
 * fin de semana, tasa de cancelacion ~6%, uso de cupones ~12% y desordenes de
 * pago suficientes para que los indicadores de calidad de datos tengan signal.
 */

import {
  ASSIGNMENT_ROLES,
  PAYMENT_METHODS,
  PHOTO_TYPES,
  REQUIRED_PHOTO_TYPES,
  type AssignmentRole,
  type PaymentMethod,
  type SpaceType,
  type VehicleType,
} from '@valetparking/shared';
import { Rng, round2 } from './random';
import type {
  DamageClaim,
  DemoAssignment,
  DemoBranch,
  DemoCoupon,
  DemoCustomer,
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
  Rating,
} from './types';
import { ACTIVE_OPERATION_STATUSES } from './types';

const HOURS_OF_HISTORY = 60;
const SPACES_PER_BRANCH = 64;

/** Distribucion de llegadas por hora local: dos picos (manana y tarde). */
const ARRIVAL_WEIGHTS: readonly number[] = [
  0.1, 0.05, 0.05, 0.1, 0.3, 0.9, 1.8, 3.4, 5.0, 4.4, 3.2, 2.2, 1.8, 2.0, 2.2, 2.4, 3.2, 4.0, 3.4, 2.4,
  1.8, 1.2, 0.6, 0.3,
];

const FIRST_NAMES = [
  'Ana', 'Carlos', 'Laura', 'Diego', 'Sofia', 'Andres', 'Valentina', 'Camilo', 'Mariana', 'Sebastian',
  'Isabella', 'Juan', 'Catalina', 'Nicolas', 'Paula', 'Santiago', 'Manuela', 'Alejandro', 'Lucia', 'Felipe',
  'Daniela', 'Esteban', 'Carolina', 'Mauricio', 'Gabriela', 'Javier', 'Rocio', 'Andres', 'Veronica', 'Ricardo',
  'Paola', 'Humberto', 'Claudia', 'Fernando', 'Ximena', 'Guillermo', 'Adriana', 'Ricardo', 'Natalia', 'Oscar',
];

const LAST_NAMES = [
  'Rodriguez', 'Gomez', 'Martinez', 'Lopez', 'Hernandez', 'Garcia', 'Perez', 'Sanchez', 'Ramirez', 'Torres',
  'Flores', 'Rivera', 'Gomez', 'Diaz', 'Morales', 'Ortiz', 'Castro', 'Vargas', 'Mendez', 'Jimenez',
  'Rojas', 'Silva', 'Castillo', 'Molina', 'Romero', 'Alvarez', 'Zapata', 'Navarro', 'Guerrero', 'Dominguez',
];

const BRANDS = [
  ['Toyota', 'Corolla'], ['Toyota', 'Hilux'], ['Mazda', 'CX-5'], ['Mazda', '3'], ['Renault', 'Duster'],
  ['Renault', 'Sandero'], ['Chevrolet', 'Onix'], ['Chevrolet', 'Spark'], ['Hyundai', 'Tucson'],
  ['Hyundai', 'i20'], ['Kia', 'Rio'], ['Kia', 'Sportage'], ['Volkswagen', 'Gol'], ['Volkswagen', 'Tiguan'],
  ['BMW', 'X3'], ['Ford', 'Fiesta'], ['Nissan', 'Versa'], ['Suzuki', 'Vitara'], ['JAC', 'T6'], ['Great Wall', 'Haval H6'],
] as const;

const COLORS = ['Blanco', 'Negro', 'Gris', 'Plata', 'Azul', 'Rojo', 'Verde', 'Beige'];

const CANCEL_REASONS = [
  'El cliente cancelo antes de estacionar',
  'El vehiculo no ingreso al parqueadero',
  'Documentación incompleta del vehículo',
  'Problema mecánico del vehículo',
  'Cambio de plan del cliente',
];

const DAMAGE_DESCRIPTIONS = [
  'Rayón en la puerta delantera derecha',
  'Rayón en el bumper trasero',
  'Raspado en el rin derecho',
  'Golpe leve en el guardabarros trasero',
  'Esquine en la esquina frontal izquierda',
  'Mancha o daño en el tapizado del conductor',
];

const RATING_COMMENTS = [
  'Excelente atención, el valet muy amable.',
  'Todo rápido y ordenado.',
  'El vehiculo se entrego a tiempo.',
  'Buen servicio, volvería.',
  'Un poco de demora en la entrega.',
  'Me sentí seguro dejando el carro.',
  'El proceso fue cómodo desde la app.',
  'Entrega tardía más de lo esperado.',
  'Nada que recortar, muy profesionales.',
];

const ZONES = ['A', 'B', 'C', 'D'] as const;

const SPACE_TYPES_BY_ZONE: Record<string, SpaceType[]> = {
  A: ['VIP', 'EV', 'ACCESSIBLE', 'STANDARD'],
  B: ['STANDARD', 'STANDARD', 'STANDARD', 'MOTORCYCLE'],
  C: ['STANDARD', 'STANDARD', 'EV', 'STANDARD'],
  D: ['MOTORCYCLE', 'MOTORCYCLE', 'STANDARD', 'STANDARD'],
};

function iso(d: Date): string {
  return d.toISOString();
}

function plateFromRng(rng: Rng, index: number): string {
  const letters = 'ABCDEFGHJKLMNPRSTUVWXYZ';
  const digits = '0123456789';
  let plate = '';
  for (let i = 0; i < 3; i += 1) plate += letters[rng.int(0, letters.length - 1)];
  plate += digits[rng.int(0, 9)];
  for (let i = 0; i < 2; i += 1) plate += letters[rng.int(0, letters.length - 1)];
  for (let i = 0; i < 2; i += 1) plate += digits[rng.int(0, 9)];
  return `${plate}${index % 10}`;
}

function vehicleTypeFor(brandModel: readonly [string, string], rng: Rng): VehicleType {
  if (brandModel[0] === 'Suzuki' || brandModel[0] === 'Great Wall' || brandModel[0] === 'JAC') {
    return 'SUV';
  }
  return rng.weighted<VehicleType>(['CAR', 'SUV', 'MOTORCYCLE', 'VAN', 'TRUCK'], [70, 18, 8, 3, 1]);
}

export function generateDataset(seed = 20260101): DemoDataset {
  const rng = new Rng(seed);
  const now = new Date();

  /* ------------------------------- Roles -------------------------------- */
  const roles: DemoRole[] = [
    { id: 'r-admin', code: 'ADMIN', name: 'Administrador' },
    { id: 'r-valet', code: 'VALET', name: 'Valet' },
    { id: 'r-banco', code: 'BANCO', name: 'Banco' },
    { id: 'r-key', code: 'KEY', name: 'Key' },
  ];

  /* ------------------------------ Sedes --------------------------------- */
  const branches: DemoBranch[] = [
    {
      id: 'b-centro',
      code: 'BGC',
      name: 'Sede Centro',
      city: 'Bogotá',
      address: 'Carrera 7 # 32-16',
      totalCapacity: SPACES_PER_BRANCH,
      timezone: 'America/Bogota',
      utcOffsetHours: -5,
    },
    {
      id: 'b-aeropuerto',
      code: 'BGA',
      name: 'Aeropuerto El Dorado',
      city: 'Bogotá',
      address: 'Terminal 2, muelle de parqueo',
      totalCapacity: SPACES_PER_BRANCH,
      timezone: 'America/Bogota',
      utcOffsetHours: -5,
    },
  ];

  /* ---------------------------- Servicios -------------------------------- */
  const services: DemoService[] = [
    {
      id: 's-hora',
      code: 'PARK_HORA',
      name: 'Parqueo por hora',
      description: 'Tarifa por hora Vehicular continental. Máximo 10 horas por día.',
      serviceType: 'PARKING',
      billingUnit: 'HOUR',
      price: 6500,
      taxRate: 0,
      isActive: true,
    },
    {
      id: 's-dia',
      code: 'PARK_DIA',
      name: 'Parqueo día completo',
      description: 'Tarifa fija por jornada de hasta 12 horas.',
      serviceType: 'PARKING',
      billingUnit: 'DAY',
      price: 42000,
      taxRate: 0,
      isActive: true,
    },
    {
      id: 's-vip',
      code: 'PARK_VIP',
      name: 'Parqueo VIP',
      description: 'Espacio cubierto con wash y custodia prioritaria.',
      serviceType: 'PARKING',
      billingUnit: 'HOUR',
      price: 12500,
      taxRate: 0,
      isActive: true,
    },
    {
      id: 's-valet',
      code: 'VALET_PARK',
      name: 'Valet Parking',
      description: 'Recogida en el acceso y entrega a pie de vehículo.',
      serviceType: 'VALET',
      billingUnit: 'FIXED',
      price: 35000,
      taxRate: 0,
      isActive: true,
    },
    {
      id: 's-driver',
      code: 'DRIVER_H',
      name: 'Chofer part-time',
      description: 'Conductor durante la reunion.',
      serviceType: 'DRIVER',
      billingUnit: 'HOUR',
      price: 26000,
      taxRate: 0,
      isActive: true,
    },
  ];

  const serviceRates: DemoServiceRate[] = services
    .filter((s) => s.billingUnit !== 'FIXED')
    .flatMap((s) =>
      branches.map((b) => ({
        id: `sr-${s.code}-${b.code}`,
        serviceId: s.id,
        branchId: b.id,
        vehicleType: null,
        price: b.id === 'b-aeropuerto' ? round2(s.price * 1.18) : s.price,
        validFrom: iso(new Date(now.getTime() - 200 * 86400000)),
        validTo: null,
      })),
    );

  /* ------------------------------ Cupones -------------------------------- */
  const coupons: DemoCoupon[] = [
    {
      id: 'c-welcome',
      code: 'BIENVENIDO15',
      type: 'PERCENT',
      value: 15,
      validFrom: iso(new Date(now.getTime() - 120 * 86400000)),
      validTo: null,
      maxUses: null,
      isActive: true,
    },
    {
      id: 'c-valet20',
      code: 'VALET20',
      type: 'AMOUNT',
      value: 12000,
      validFrom: iso(new Date(now.getTime() - 90 * 86400000)),
      validTo: iso(new Date(now.getTime() + 60 * 86400000)),
      maxUses: 500,
      isActive: true,
    },
    {
      id: 'c-finde',
      code: 'FINDE10',
      type: 'PERCENT',
      value: 10,
      validFrom: iso(new Date(now.getTime() - 45 * 86400000)),
      validTo: iso(new Date(now.getTime() + 30 * 86400000)),
      maxUses: null,
      isActive: true,
    },
    {
      id: 'c-expirado',
      code: 'VERANO2025',
      type: 'PERCENT',
      value: 25,
      validFrom: iso(new Date(now.getTime() - 400 * 86400000)),
      validTo: iso(new Date(now.getTime() - 200 * 86400000)),
      maxUses: null,
      isActive: false,
    },
  ];

  /* ------------------------------ Usuarios ------------------------------- */
  const staff: DemoUser[] = [];

  const staffSpec: Array<{ role: DemoUser['role']; count: number }> = [
    { role: 'ADMIN', count: 3 },
    { role: 'VALET', count: 9 },
    { role: 'BANCO', count: 4 },
    { role: 'KEY', count: 4 },
  ];

  for (const { role, count } of staffSpec) {
    for (let i = 0; i < count; i += 1) {
      const first = FIRST_NAMES[(rng.int(0, FIRST_NAMES.length - 1) + i) % FIRST_NAMES.length] as string;
      const last = LAST_NAMES[(rng.int(0, LAST_NAMES.length - 1) + i * 3) % LAST_NAMES.length] as string;
      staff.push({
        id: `u-staff-${role.toLowerCase()}-${i + 1}`,
        role,
        roles: [role],
        branchId: branches[i % branches.length]?.id ?? null,
        name: first,
        lastName: last,
        email: `${first.toLowerCase()}.${last.toLowerCase()}${i + 1}@valetparking.co`,
        phone: `3${rng.int(10, 19)}${rng.int(1000000, 9999999)}`,
        documentType: 'CC',
        documentNumber: `${rng.int(10000000, 99999999)}`,
        status: 'ACTIVE',
        createdAt: iso(new Date(now.getTime() - rng.int(120, 400) * 86400000)),
        lastLoginAt: iso(new Date(now.getTime() - rng.int(1, 72) * 3600000)),
      });
    }
  }

  /* ------------------------------ Clientes ------------------------------- */
  const customers: DemoCustomer[] = [];
  const clientCount = 180;
  for (let i = 0; i < clientCount; i += 1) {
    const first = rng.pick(FIRST_NAMES);
    const last = rng.pick(LAST_NAMES);
    // El 65% de los clientes se registro en los ultimos 90 dias: da forma a la
    // cohorte de clientes nuevos (KPI C01) y a la retencion.
    const daysAgo = rng.bool(0.65) ? rng.int(1, 90) : rng.int(91, 400);
    customers.push({
      id: `u-cli-${String(i + 1).padStart(4, '0')}`,
      branchId: null,
      name: first,
      lastName: last,
      email: `${first.toLowerCase()}.${last.toLowerCase()}${i + 1}@correo.com`,
      phone: `3${rng.int(10, 19)}${rng.int(1000000, 9999999)}`,
      documentType: 'CC',
      documentNumber: `${rng.int(10000000, 99999999)}`,
      status: rng.bool(0.97) ? 'ACTIVE' : 'SUSPENDED',
      createdAt: iso(new Date(now.getTime() - daysAgo * 86400000)),
    });
  }

  /* ----------------------------- Vehiculos ------------------------------- */
  const vehicles: DemoVehicle[] = [];
  let vehicleCounter = 0;
  for (const customer of customers) {
    const count = rng.weighted([1, 1, 1, 2, 3], [46, 22, 12, 14, 6]);
    for (let v = 0; v < count; v += 1) {
      const brandModel = rng.pick(BRANDS);
      const year = rng.int(2014, 2026);
      vehicleCounter += 1;
      vehicles.push({
        id: `v-${String(vehicleCounter).padStart(4, '0')}`,
        userId: customer.id,
        plate: plateFromRng(rng, vehicleCounter),
        brand: brandModel[0],
        model: brandModel[1],
        year,
        color: rng.pick(COLORS),
        vehicleType: vehicleTypeFor(brandModel, rng),
        status: 'ACTIVE',
      });
    }
  }

  /* ------------------------------ Espacios -------------------------------- */
  const spaces: DemoSpace[] = [];
  for (const branch of branches) {
    for (let i = 0; i < SPACES_PER_BRANCH; i += 1) {
      const zone = ZONES[Math.floor(i / 16)] as string;
      const floor = Math.floor(i / 16) + 1;
      const types = SPACE_TYPES_BY_ZONE[zone] ?? ['STANDARD'];
      const type = types[i % types.length] as SpaceType;
      spaces.push({
        id: `sp-${branch.code}-${String(i + 1).padStart(3, '0')}`,
        branchId: branch.id,
        code: `${zone}-${String((i % 16) + 1).padStart(2, '0')}`,
        zone,
        floor,
        spaceType: type,
        // Un 4% del inventario queda en mantenimiento: da signal al KPI P06.
        status: rng.bool(0.04) ? 'MAINTENANCE' : 'AVAILABLE',
      });
    }
  }

  /* ------------------------- Ordenes y transacciones ------------------- */
  const orders: DemoOrder[] = [];
  const orderItems: DemoOrderItem[] = [];
  const payments: DemoPayment[] = [];
  const parkingOperations: DemoParkingOperation[] = [];
  const assignments: DemoAssignment[] = [];
  const inspections: DemoInspection[] = [];
  const orderStatusHistory: DemoOrderStatusEvent[] = [];
  const damageClaims: DamageClaim[] = [];
  const ratings: Rating[] = [];

  const valetStaff = staff.filter((u) => u.role === 'VALET');
  const driverStaff = staff.filter((u) => u.role === 'KEY');
  const parkingServices = services.filter((s) => s.serviceType === 'PARKING');
  const valetService = services.find((s) => s.serviceType === 'VALET');
  const driverService = services.find((s) => s.serviceType === 'DRIVER');

  let orderSeq = 0;
  let itemSeq = 0;
  let paymentSeq = 0;
  let opSeq = 0;
  let assignSeq = 0;
  let inspectionSeq = 0;
  let photoSeq = 0;
  let ratingSeq = 0;
  let claimSeq = 0;

  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const currentHour = now.getHours();

  /**
   * Espacios ya tomados por operaciones vivas, indexados por sede.
   *
   * Sin este control dos vehiculos pueden acabar en el mismo espacio, y entonces
   * P01 (ocupacion) y D04 (estado inconsistente) dan cifras que no cuadran con
   * la realidad del tablero.
   */
  const liveOccupancy = new Map<string, Set<string>>();

  for (let dayOffset = HOURS_OF_HISTORY; dayOffset >= 0; dayOffset -= 1) {
    const dayStart = new Date(startOfToday.getTime() - dayOffset * 86400000);
    const dow = dayStart.getDay();
    const isWeekend = dow === 0 || dow === 6;
    const isToday = dayOffset === 0;

    // Volumen: mas carga entre semana, algo mas de recorrido el fin de semana.
    let baseOrders = isWeekend ? rng.int(26, 38) : rng.int(34, 52);

    // Crecimiento suave mes a mes para que el KPI de crecimiento (F07) sea positivo.
    const growth = 1 + ((HOURS_OF_HISTORY - dayOffset) / HOURS_OF_HISTORY) * 0.18;
    baseOrders = Math.round(baseOrders * growth);

    // Hoy solo se genero lo que ha ocurrido hasta la hora actual.
    if (isToday) {
      const progress = Math.max(0.25, Math.min(1, (currentHour + 1) / 22));
      baseOrders = Math.max(4, Math.round(baseOrders * progress * 1.15));
    }

    for (const branch of branches) {
      const branchOrders = Math.max(2, Math.round(baseOrders / 2) + rng.int(-2, 3));

      const HOUR_INDEXES: readonly number[] = ARRIVAL_WEIGHTS.map((_, h) => h);

      for (let o = 0; o < branchOrders; o += 1) {
        // "Hoy" solo puede muestrear las horas que ya ocurrieron; el resto
        // receives peso cero y el sampler las descarta.
        const arrivalWeights = ARRIVAL_WEIGHTS.map((w, h) => (isToday && h > currentHour ? 0 : w));
        const arrivalHour = rng.weighted(HOUR_INDEXES, arrivalWeights);

        const createdAt = new Date(dayStart);
        createdAt.setHours(arrivalHour, rng.int(0, 59), rng.int(0, 59), 0);

        // Ordenes del futuro no existen.
        if (createdAt.getTime() > now.getTime()) continue;

        const customer = rng.pick(customers);
        const ownedVehicles = vehicles.filter((v) => v.userId === customer.id);
        if (ownedVehicles.length === 0) continue;
        const vehicle = rng.pick(ownedVehicles);

        orderSeq += 1;
        const orderId = `o-${String(orderSeq).padStart(6, '0')}`;
        const ymd = `${createdAt.getFullYear()}${String(createdAt.getMonth() + 1).padStart(2, '0')}${String(createdAt.getDate()).padStart(2, '0')}`;
        const orderNumber = `ORD-${ymd}-${String(orderSeq).padStart(6, '0')}`;

        /* --- Composicion de la orden --- */
        const wantsValet = rng.bool(0.34);
        const wantsDriver = rng.bool(0.11);
        const parkingService = rng.weighted(
          parkingServices,
          parkingServices.map((s) => (s.code === 'PARK_VIP' ? 0.18 : 1)),
        );

        const chosen: DemoService[] = [parkingService as DemoService];
        if (wantsValet && valetService) chosen.push(valetService);
        if (wantsDriver && driverService) chosen.push(driverService);

        const items: DemoOrderItem[] = [];
        let subtotal = 0;

        for (const service of chosen) {
          itemSeq += 1;
          const rate =
            serviceRates.find(
              (r) => r.serviceId === service.id && r.branchId === branch.id,
            )?.price ?? service.price;

          let quantity = 1;
          let unitPrice = rate;

          if (service.billingUnit === 'HOUR') {
            // Se factura un minimo de 2 horas y se redondea a horas enteras.
            quantity = Math.max(2, Math.min(12, Math.round(rng.gaussian(5.5, 2.4))));
            unitPrice = rate;
          } else if (service.billingUnit === 'DAY') {
            quantity = 1;
          } else {
            quantity = service.serviceType === 'DRIVER' ? Math.max(2, Math.min(10, Math.round(rng.gaussian(4, 1.6)))) : 1;
          }

          const lineSubtotal = round2(quantity * unitPrice);
          subtotal += lineSubtotal;
          items.push({
            id: `oi-${String(itemSeq).padStart(7, '0')}`,
            orderId,
            serviceId: service.id,
            quantity,
            unitPrice,
            discount: 0,
            subtotal: lineSubtotal,
            status: 'ACTIVE',
          });
        }

        /* --- Cupon --- */
        const coupon = rng.bool(0.12) ? rng.pick(coupons.filter((c) => c.isActive)) : undefined;
        let discount = 0;
        if (coupon) {
          discount =
            coupon.type === 'PERCENT'
              ? round2((subtotal * coupon.value) / 100)
              : Math.min(coupon.value, subtotal);
        }

        const taxable = items.filter((it) => {
          const svc = services.find((s) => s.id === it.serviceId);
          return (svc?.taxRate ?? 0) > 0;
        });
        const tax = round2(
          taxable.reduce((acc, it) => {
            const svc = services.find((s) => s.id === it.serviceId);
            return acc + (it.subtotal * (svc?.taxRate ?? 0));
          }, 0),
        );
        const total = round2(subtotal - discount + tax);

        /* --- Estado de la orden --- */
        const cancelProb = isToday ? 0.04 : 0.06;
        const isCancelled = rng.bool(cancelProb);
        const isPending = !isCancelled && isToday && arrivalHour >= currentHour - 1 && rng.bool(0.4);
        const isInProgress = !isCancelled && !isPending && isToday && arrivalHour >= currentHour - 4;
        const status: DemoOrder['status'] = isCancelled
          ? 'CANCELLED'
          : isPending
            ? 'PENDING'
            : isInProgress
              ? 'IN_PROGRESS'
              : 'COMPLETED';

        const completedAt = status === 'COMPLETED' ? new Date(createdAt.getTime() + rng.int(45, 600) * 60000) : null;
        const cancelledAt = status === 'CANCELLED' ? new Date(createdAt.getTime() + rng.int(3, 40) * 60000) : null;

        const order: DemoOrder = {
          id: orderId,
          orderNumber,
          branchId: branch.id,
          userId: customer.id,
          vehicleId: vehicle.id,
          couponId: coupon?.id ?? null,
          status,
          source: rng.weighted(['APP', 'WEB', 'WALK_IN', 'PHONE'] as const, [38, 22, 30, 10]),
          subtotal,
          discount,
          tax,
          total,
          cancelReason: status === 'CANCELLED' ? rng.pick(CANCEL_REASONS) : null,
          requestedAt: iso(createdAt),
          completedAt: completedAt ? iso(completedAt) : null,
          cancelledAt: cancelledAt ? iso(cancelledAt) : null,
          createdAt: iso(createdAt),
          items: [],
        };

        orderItems.push(...items);
        for (const it of items) {
          it.status = status === 'COMPLETED' ? 'COMPLETED' : status === 'CANCELLED' ? 'CANCELLED' : 'ACTIVE';
        }

        /* --- Bitacora de estados --- */
        orderStatusHistory.push({
          id: `osh-${orderSeq}-1`,
          orderId,
          fromStatus: null,
          toStatus: 'PENDING',
          changedAt: iso(createdAt),
          changedByName: `${customer.name} ${customer.lastName}`,
        });
        if (status !== 'PENDING') {
          orderStatusHistory.push({
            id: `osh-${orderSeq}-2`,
            orderId,
            fromStatus: 'PENDING',
            toStatus: status === 'CANCELLED' ? 'CANCELLED' : 'IN_PROGRESS',
            changedAt: iso(new Date(createdAt.getTime() + rng.int(2, 25) * 60000)),
            changedByName: 'Operación',
          });
        }
        if (status === 'COMPLETED' && completedAt) {
          orderStatusHistory.push({
            id: `osh-${orderSeq}-3`,
            orderId,
            fromStatus: 'IN_PROGRESS',
            toStatus: 'COMPLETED',
            changedAt: iso(completedAt),
            changedByName: 'Operación',
          });
        }

        /* --- Inspecciones --- */
        const requiresInspection = chosen.some((s) => s.serviceType === 'PARKING' || s.serviceType === 'VALET');
        const entryMileage = 15000 + rng.int(0, 120000);
        const entryFuel = rng.int(25, 100);
        const entryDamage = rng.bool(0.17);
        const entryHasAllPhotos = rng.bool(0.86);

        if (requiresInspection && status !== 'CANCELLED') {
          inspectionSeq += 1;
          const entryId = `ins-${inspectionSeq}`;
          const inspectedBy = rng.pick(staff.filter((u) => u.role === 'VALET'))?.id ?? null;
          const entryPhotosArr: DemoInspectionPhoto[] = [];
          const photoTypes = entryHasAllPhotos ? REQUIRED_PHOTO_TYPES : rng.sample([...PHOTO_TYPES], rng.int(2, 5));
          for (const pt of photoTypes) {
            photoSeq += 1;
            entryPhotosArr.push({
              id: `ph-${photoSeq}`,
              inspectionId: entryId,
              photoType: pt,
              photoUrl: `/demo/fotos/${pt.toLowerCase()}.jpg`,
            });
          }
          const entry: DemoInspection = {
            id: entryId,
            orderId,
            vehicleId: vehicle.id,
            inspectedBy,
            inspectionType: 'ENTRY',
            mileage: entryMileage,
            fuelLevel: entryFuel,
            hasDamage: entryDamage,
            customerSigned: rng.bool(0.9),
            observations: entryDamage ? 'Se registra daño previo visible. Firmado por el cliente.' : null,
            createdAt: iso(new Date(createdAt.getTime() + 60000)),
            photos: entryPhotosArr,
          };
          inspections.push(entry);

          if (status === 'COMPLETED') {
            inspectionSeq += 1;
            const exitId = `ins-${inspectionSeq}`;
            const newDamage = rng.bool(0.035);
            const fuelDrop = newDamage ? rng.int(12, 30) : rng.int(0, 4);
            const exitPhotosArr: DemoInspectionPhoto[] = [];
            const exitPhotoTypes = rng.bool(0.9) ? [...REQUIRED_PHOTO_TYPES] : rng.sample([...PHOTO_TYPES], rng.int(3, 5));
            for (const pt of exitPhotoTypes) {
              photoSeq += 1;
              exitPhotosArr.push({
                id: `ph-${photoSeq}`,
                inspectionId: exitId,
                photoType: pt,
                photoUrl: `/demo/fotos/${pt.toLowerCase()}.jpg`,
              });
            }
            inspections.push({
              id: exitId,
              orderId,
              vehicleId: vehicle.id,
              inspectedBy: rng.pick(staff.filter((u) => u.role === 'VALET'))?.id ?? null,
              inspectionType: 'EXIT',
              mileage: entryMileage + rng.int(8, 180),
              fuelLevel: Math.max(0, entryFuel - fuelDrop),
              hasDamage: entryDamage || newDamage,
              customerSigned: rng.bool(0.96),
              observations: newDamage ? 'Nuevo daño detectado en la entrega.' : null,
              createdAt: iso(completedAt ?? createdAt),
              photos: exitPhotosArr,
            });

            /* --- Reclamos --- */
            if (newDamage && rng.bool(0.55)) {
              claimSeq += 1;
              const approved = rng.bool(0.65);
              const openedAt = new Date((completedAt ?? createdAt).getTime() + 3600000);
              const resolvedAt = approved ? new Date(openedAt.getTime() + rng.int(1, 21) * 86400000) : null;
              damageClaims.push({
                id: `dc-${String(claimSeq).padStart(5, '0')}`,
                orderId,
                description: rng.pick(DAMAGE_DESCRIPTIONS),
                estimatedCost: rng.int(8, 90) * 25000,
                paidCost: approved ? rng.int(5, 70) * 25000 : null,
                status: approved ? 'PAID' : rng.weighted(['OPEN', 'IN_REVIEW', 'REJECTED'] as const, [30, 40, 30]),
                openedAt: iso(openedAt),
                resolvedAt: resolvedAt ? iso(resolvedAt) : null,
              });
            }
          }
        }

        /* --- Operaciones de parqueo --- */
        const parkingItem = items.find((it) => parkingServices.some((s) => s.id === it.serviceId));
        if (parkingItem) {
          opSeq += 1;
          const stayHours = Math.max(0.5, Math.min(14, rng.gaussian(isWeekend ? 6.5 : 4.8, 2.6)));
          let exitAt: Date | null =
            status === 'COMPLETED'
              ? new Date(createdAt.getTime() + stayHours * 3600000)
              : status === 'CANCELLED'
                ? new Date(createdAt.getTime() + rng.int(5, 40) * 60000)
                : null;

          // Operaciones vivas: unas pocas quedan atascadas (KPI P15 overstay).
          const isOverstay = exitAt === null && isToday && rng.bool(0.07);

          // Solo se ofrecen espacios libres y fuera de mantenimiento. Si la sede
          // esta llena (capacidad superada en momentos pico) la operacion queda
          // SIN espacio (parking_space_id null), en lugar de robar uno de otra
          // sede o en mantenimiento: eso romperia el unique parcial de uso de
          // espacios al sincronizar y dejaria datos imposibles.
          const taken = liveOccupancy.get(branch.id) ?? new Set<string>();
          const availableSpaces = spaces.filter(
            (s) => s.branchId === branch.id && s.status !== 'MAINTENANCE' && !taken.has(s.id),
          );
          const space =
            availableSpaces.length > 0
              ? (rng.pick(availableSpaces) as DemoSpace)
              : (null as DemoSpace | null);

          let opStatus: DemoParkingOperation['status'] = 'COMPLETED';
          let entryAt = new Date(createdAt.getTime() - 120000);
          let parkedAt: Date | null = new Date(entryAt.getTime() + rng.int(2, 12) * 60000);
          let exitRequestedAt: Date | null = null;
          let readyAt: Date | null = null;

          if (isOverstay) {
            entryAt = new Date(now.getTime() - rng.int(96, 220) * 3600000);
            parkedAt = new Date(entryAt.getTime() + 6 * 60000);
            opStatus = 'PARKED';
          } else if (status === 'PENDING') {
            entryAt = new Date(createdAt.getTime() - 30000);
            parkedAt = null;
            opStatus = 'RECEIVED';
          } else if (status === 'CANCELLED') {
            exitAt = new Date(createdAt.getTime() + rng.int(5, 40) * 60000);
            parkedAt = new Date(entryAt.getTime() + 5 * 60000);
            opStatus = 'CANCELLED';
          } else if (status === 'IN_PROGRESS') {
            const elapsed = (now.getTime() - createdAt.getTime()) / 3600000;
            if (elapsed > stayHours * 0.8) {
              exitRequestedAt = new Date(now.getTime() - rng.int(3, 50) * 60000);
              opStatus = rng.weighted(['EXIT_REQUESTED', 'READY_FOR_DELIVERY', 'DELIVERED'] as const, [45, 35, 20]);
              if (opStatus !== 'EXIT_REQUESTED') {
                readyAt = new Date((exitRequestedAt ?? now).getTime() + rng.int(4, 25) * 60000);
              }
              exitAt = opStatus === 'DELIVERED' ? new Date(now.getTime() - rng.int(1, 20) * 60000) : null;
            } else {
              opStatus = 'PARKED';
            }
          } else if (exitAt) {
            // Las operaciones ya entregadas tambien pasaron por el circuito de
            // valet. Sin estos timestamps V02 (tiempo de entrega) y V04 (SLA)
            // se quedan sin datos, porque las operaciones vivas son una decena.
            const leadMinutes = rng.bool(0.75) ? rng.int(4, 12) : rng.int(13, 35);
            exitRequestedAt = new Date(exitAt.getTime() - leadMinutes * 60000);
            readyAt = new Date(
              exitRequestedAt.getTime() + rng.int(2, Math.max(2, leadMinutes - 1)) * 60000,
            );
          }

          const billedMinutes =
            exitAt && entryAt
              ? Math.max(0, Math.round((exitAt.getTime() - entryAt.getTime()) / 60000))
              : null;

          // Si la operacion queda abierta, el espacio queda bloqueado para el
          // resto del lote: es lo que impide la doble ocupacion.
          if (space && ACTIVE_OPERATION_STATUSES.includes(opStatus)) {
            taken.add(space.id);
            liveOccupancy.set(branch.id, taken);
          }

          parkingOperations.push({
            id: `pop-${String(opSeq).padStart(6, '0')}`,
            orderItemId: parkingItem.id,
            orderId,
            parkingSpaceId: isOverstay || status !== 'CANCELLED' ? space?.id ?? null : null,
            vehicleId: vehicle.id,
            ticketCode: `T-${String(opSeq).padStart(6, '0')}`,
            entryAt: iso(entryAt),
            parkedAt: parkedAt ? iso(parkedAt) : null,
            exitRequestedAt: exitRequestedAt ? iso(exitRequestedAt) : null,
            readyAt: readyAt ? iso(readyAt) : null,
            exitAt: exitAt ? iso(exitAt) : null,
            billedMinutes,
            status: opStatus,
          });
        }

        /* --- Asignaciones de personal --- */
        for (const item of items) {
          const svc = services.find((s) => s.id === item.serviceId);
          if (!svc) continue;

          const pool: DemoUser[] =
            svc.serviceType === 'VALET' ? valetStaff : svc.serviceType === 'DRIVER' ? driverStaff : [];
          if (pool.length === 0) continue;

          // VALET puede requerir dos empleados (el hallazgo #6 del documento).
          const needed = svc.serviceType === 'VALET' ? rng.weighted([1, 2], [78, 22]) : 1;
          const chosenStaff = rng.sample(pool, needed);

          for (const person of chosenStaff) {
            assignSeq += 1;
            const role: AssignmentRole = svc.serviceType === 'DRIVER' ? 'DRIVER' : rng.pick(ASSIGNMENT_ROLES.filter((r) => r === 'VALET') as AssignmentRole[]);
            const assignedAt = new Date(createdAt.getTime() + rng.int(0, 4) * 60000);
            const rejected = rng.bool(0.05);
            const acceptedAt = rejected ? null : new Date(assignedAt.getTime() + rng.int(1, 9) * 60000);
            const startedAt = acceptedAt ? new Date(acceptedAt.getTime() + rng.int(1, 12) * 60000) : null;
            const finishedAt =
              status === 'COMPLETED' && startedAt
                ? new Date(startedAt.getTime() + rng.int(12, 110) * 60000)
                : null;

            let asStatus: DemoAssignment['status'] = 'PENDING';
            if (rejected) asStatus = 'CANCELLED';
            else if (status === 'CANCELLED') asStatus = 'CANCELLED';
            else if (status === 'COMPLETED') asStatus = 'COMPLETED';
            else if (status === 'IN_PROGRESS' && startedAt && now.getTime() - startedAt.getTime() > 0) asStatus = rng.weighted(['ACCEPTED', 'IN_PROGRESS'] as const, [25, 75]);
            else if (acceptedAt) asStatus = 'ACCEPTED';
            else asStatus = 'ASSIGNED';

            assignments.push({
              id: `sa-${String(assignSeq).padStart(6, '0')}`,
              orderItemId: item.id,
              orderId,
              staffId: person.id,
              assignmentRole: role,
              status: asStatus,
              assignedAt: iso(assignedAt),
              acceptedAt: acceptedAt ? iso(acceptedAt) : null,
              startedAt: startedAt ? iso(startedAt) : null,
              finishedAt: finishedAt ? iso(finishedAt) : null,
              rejectReason: rejected ? 'El empleado no podia atender en esa franja' : null,
            });
          }
        }

        /* --- Pagos --- */
        if (status === 'COMPLETED' || status === 'IN_PROGRESS') {
          const method = rng.weighted([...PAYMENT_METHODS], [22, 34, 24, 12, 8]) as PaymentMethod;
          // 12% de pagos partidos: es la razon por la que orders-payments es 1:N.
          // Un pago rechazado no se combina con anticipo: el reintento cubre el
          // total completo y sumarlos dejaria la orden sobrecargada.
          const isRejected = rng.bool(0.035);
          const isPartialFirst = !isRejected && rng.bool(0.12);
          const hasRefund = status === 'COMPLETED' && !isRejected && rng.bool(0.022);

          // El cobro se hace mayormente al recoger el vehiculo. Sin esto todos
          // los pagos caerian antes de completedAt y F16 (tiempo entre entrega y
          // cobro) se quedaria sin datos.
          const canPayAtPickup = status === 'COMPLETED' && completedAt !== null;
          const payAtPickup = canPayAtPickup && rng.bool(0.55);
          // El anticipo y su complemento deben sumar exactamente el total, asi
          // que la proporcion se sortea una sola vez.
          const advanceRatio = isPartialFirst ? rng.float(0.3, 0.6) : 0;
          // Un cobro nunca puede estar en el futuro: tampoco el anticipo, que
          // salia adelante cuando la orden se creaba minutos antes de generar.
          const advanceCapMs = now.getTime() - 120000;
          const advanceAtMs = Math.min(
            createdAt.getTime() + rng.int(1, 8) * 60000,
            advanceCapMs,
          );

          let settleAtMs =
            payAtPickup && completedAt
              ? completedAt.getTime() + rng.int(1, 22) * 60000
              : createdAt.getTime() + rng.int(9, 16) * 60000;
          if (isPartialFirst && settleAtMs <= advanceAtMs) {
            settleAtMs = advanceAtMs + rng.int(2, 30) * 60000;
          }
          // Un cobro nunca puede estar en el futuro.
          settleAtMs = Math.min(settleAtMs, now.getTime() - 60000);

          const makePayment = (
            amountValue: number,
            payStatus: DemoPayment['status'],
            createdAtMs: number,
          ) => {
            paymentSeq += 1;
            const isApproved = payStatus === 'APPROVED';
            payments.push({
              id: `pay-${String(paymentSeq).padStart(6, '0')}`,
              orderId,
              amount: round2(amountValue),
              tip: isApproved && rng.bool(0.3) ? round2(amountValue * rng.float(0.05, 0.15)) : 0,
              method,
              status: payStatus,
              reference: `REF-${String(paymentSeq).padStart(8, '0')}`,
              refundedAmount: 0,
              paidAt: isApproved ? iso(new Date(createdAtMs)) : null,
              refundedAt: null,
              createdAt: iso(new Date(createdAtMs)),
            });
            return payments[payments.length - 1] as DemoPayment;
          };

          if (isPartialFirst) {
            makePayment(round2(total * advanceRatio), 'APPROVED', advanceAtMs);
          }

          if (isRejected) {
            makePayment(total, 'REJECTED', settleAtMs - 120000);
            if (canPayAtPickup) {
              makePayment(total, 'APPROVED', settleAtMs);
            }
          } else {
            const remaining = round2(total - total * advanceRatio);
            const created = makePayment(remaining, 'APPROVED', settleAtMs);

            if (hasRefund) {
              // Un reembolso parcial deja el pago APPROVED; solo el total
              // (importe completo) lo degrada a REFUNDED. Mezclar ambos casos
              // hacian que F02 (ingreso neto) no cuadrara con F01.
              const isFullRefund = rng.bool(0.3);
              const refundAmount = isFullRefund
                ? created.amount
                : round2(created.amount * rng.float(0.2, 0.6));
              created.refundedAmount = round2(refundAmount);
              if (isFullRefund) created.status = 'REFUNDED';
              created.refundedAt = iso(new Date(settleAtMs + rng.int(1, 20) * 3600000));
            }
          }
        }

        /* --- Calificacion --- */
        if (status === 'COMPLETED' && rng.bool(0.56)) {
          ratingSeq += 1;
          const score = rng.weighted([1, 2, 3, 4, 5], [3, 6, 14, 32, 45]);
          ratings.push({
            id: `rt-${String(ratingSeq).padStart(6, '0')}`,
            orderId,
            userId: customer.id,
            staffId: assignments.find((a) => a.orderId === orderId)?.staffId ?? null,
            score,
            nps: rng.weighted([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10], [1, 1, 2, 2, 2, 3, 4, 7, 14, 26, 38]),
            comment: rng.bool(0.7) ? rng.pick(RATING_COMMENTS) : null,
            createdAt: iso(new Date((completedAt ?? createdAt).getTime() + rng.int(10, 2880) * 60000)),
          });
        }

        order.items = items;
        orders.push(order);
      }
    }
  }

  /* --- Sincronizar el estado de los espacios con las operaciones vivas --- */
  const occupiedSpaceIds = new Set(
    parkingOperations
      .filter((op) => op.parkingSpaceId && ACTIVE_OPERATION_STATUSES.includes(op.status))
      .map((op) => op.parkingSpaceId as string),
  );
  for (const space of spaces) {
    if (space.status === 'MAINTENANCE') continue;
    if (occupiedSpaceIds.has(space.id)) space.status = 'OCCUPIED';
  }

  orders.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  const shifts: DemoShift[] = [
    { id: 'shift-t1', code: 'T1', name: 'Turno 1 · día', startTime: '06:00', endTime: '18:30', isActive: true },
    { id: 'shift-t2', code: 'T2', name: 'Turno 2 · tarde/noche', startTime: '18:30', endTime: '00:00', isActive: true },
    { id: 'shift-t3', code: 'T3', name: 'Turno 3 · madrugada', startTime: '00:00', endTime: '04:00', isActive: true },
  ];

  return {
    roles,
    branches,
    users: staff,
    customers,
    vehicles,
    services,
    serviceRates,
    coupons,
    spaces,
    orders,
    orderStatusHistory,
    payments,
    parkingOperations,
    assignments,
    inspections,
    damageClaims,
    ratings,
    shifts,
    tracking: [],
    modules: [],
  };
}
