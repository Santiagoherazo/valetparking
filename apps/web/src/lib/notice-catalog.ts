/**
 * Catalogo de avisos push, dividido por ROL RECEPTOR (ADMIN, KEY, VALET, BANCO).
 *
 * Cada rol tiene su bloque con un evento por caso (`NOTICES.BANCO.deliveryDone`,
 * `NOTICES.VALET.newArrival`, ...). La funcion de cada evento arma solo el
 * contenido (titulo, cuerpo y a que pantalla abre); quien llama decide los
 * destinatarios con `sendNotice`. Asi el texto de cada aviso vive en un unico
 * lugar por rol, en vez de repartido en cada vista.
 *
 * El transporte (FCM / Web Push) y los permisos siguen en `lib/notifications.ts`
 * (NO TOCAR). El cliente queda fuera: sus avisos van por WhatsApp.
 *
 * Nota: el recordatorio "Retiro sin atender 15 min" del KEY no esta aqui porque
 * lo dispara el servidor con pg_cron (`retiro-reminder`), no la app.
 */

import { money } from '@/lib/format';
import { notifyPush } from '@/lib/notifications';

export interface NoticeContent {
  title: string;
  body: string;
  /** Ruta interna a la que abre la notificacion al tocarla. */
  url: string;
}

export const NOTICES = {
  ADMIN: {
    /** Una novedad/daño reportado al entregar (va a los administradores). */
    incidentReported: (v: { plate: string; client: string }): NoticeContent => ({
      title: 'Novedad reportada en una entrega',
      body: `${v.plate} · ${v.client}`,
      url: '/admin?tab=novedades',
    }),
  },

  KEY: {
    // El KEY recibe hoy el recordatorio de retiro desde el servidor; no hay
    // avisos disparados por el cliente para este rol.
  },

  VALET: {
    /** Hay un vehiculo nuevo por llevar al parqueadero. */
    newArrival: (v: { plate: string }): NoticeContent => ({
      title: `Nuevo ingreso · ${v.plate}`,
      body: 'Hay un vehículo por llevar al parqueadero.',
      url: '/?v=keys',
    }),

    /** El KEY le asigna un retiro: es la instruccion de trabajo, no solo el dato. */
    takeToDestination: (v: {
      plate: string;
      orderNumber: string;
      lot: string;
      destination: string;
    }): NoticeContent => ({
      title: `Llévalo a ${v.destination} · ${v.plate}`,
      body: `Recoge las llaves en ${v.lot} y lleva el vehículo ${v.plate} (orden ${v.orderNumber}) a ${v.destination}.`,
      url: '/?v=deliveries',
    }),

    /** El GPS detecto que dejo el carro y se fue: debe confirmar la entrega. */
    confirmDelivery: (v: {
      plate: string;
      orderNumber: string;
      station: string;
    }): NoticeContent => ({
      title: `Confirma la entrega · ${v.plate}`,
      body: `${v.plate} (orden ${v.orderNumber}) sigue como no entregado en ${v.station}. Confírmalo para liberar tu turno.`,
      url: '/?v=deliveries',
    }),

    /** Lleva mucho listo para entregar (sin GPS): recordatorio suave. */
    deliveryPending: (v: { plate: string; orderNumber: string; minutes: number }): NoticeContent => ({
      title: `Entrega pendiente · ${v.plate}`,
      body: `${v.plate} (orden ${v.orderNumber}) lleva ${v.minutes} minutos lista para entregar. Confírmala para liberar tu turno.`,
      url: '/?v=deliveries',
    }),

    /** Su entrega se cerro sola por GPS: queda en el historial. */
    deliveryClosedByGps: (v: { plate: string; orderNumber: string }): NoticeContent => ({
      title: `Entrega cerrada automáticamente · ${v.plate}`,
      body: `${v.plate} (orden ${v.orderNumber}) se marcó entregada por GPS. Revisa tu historial.`,
      url: '/?v=history',
    }),
  },

  BANCO: {
    /** El KEY da la salida: el vehiculo sale del parqueadero hacia el punto. */
    exitGiven: (v: {
      plate: string;
      driver: string;
      orderNumber: string;
      destination: string;
    }): NoticeContent => ({
      title: `Salida dada · ${v.plate}`,
      body: `${v.driver} saca el vehículo ${v.plate} (orden ${v.orderNumber}) del parqueadero y lo lleva a ${v.destination}.`,
      url: '/?v=operacion',
    }),

    /** El valet confirma el parqueo: el carro ya esta guardado (y donde). */
    vehicleParked: (v: { plate: string; orderNumber: string; lot: string }): NoticeContent => ({
      title: `Vehículo parqueado · ${v.plate}`,
      body: `El vehículo ${v.plate} (orden ${v.orderNumber}) ya quedó guardado en ${v.lot}.`,
      url: '/?v=operacion',
    }),

    /** El valet entrega: la tarjeta de cobro del BANCO se activa desde aqui. */
    deliveryDone: (v: { plate: string; orderNumber: string }): NoticeContent => ({
      title: `Entregado · ${v.plate}`,
      body: `El vehículo ${v.plate} (orden ${v.orderNumber}) ya quedó entregado. Ya puedes cobrar.`,
      url: '/?v=entregas',
    }),

    /** El valet cobro el saldo que el BANCO le delego: la plata quedo en sus manos. */
    paymentReceived: (v: {
      plate: string;
      amount: number;
      method: string;
      orderNumber: string;
    }): NoticeContent => ({
      title: `Pago recibido · ${v.plate}`,
      body: `El valet cobró ${money(v.amount)} ${
        v.method === 'CASH' ? 'en efectivo' : 'por transferencia'
      } (orden ${v.orderNumber}).`,
      url: '/?v=entregas',
    }),

    /** El GPS cerro la entrega (el valet se fue sin confirmarla). Falta el cobro. */
    autoDeliveryDone: (v: {
      plate: string;
      orderNumber: string;
      station: string;
    }): NoticeContent => ({
      title: `Entrega confirmada por GPS · ${v.plate}`,
      body: `El vehículo ${v.plate} (orden ${v.orderNumber}) se entregó en ${v.station}. Falta el cobro.`,
      url: '/?v=entregas',
    }),
  },
} as const;

/** Rol de personal que recibe avisos (el cliente va por WhatsApp). */
export type NoticeRole = keyof typeof NOTICES;

/** Destinatarios: un rol de la sede, o usuarios concretos. */
export interface NoticeAudience {
  role?: NoticeRole;
  branchId?: string | null;
  userIds?: string[];
  /** Datos extra para el deep-link de la notificacion. */
  data?: Record<string, string>;
}

/**
 * Envia un aviso del catalogo. Best-effort: `notifyPush` ya traga los errores,
 * asi que nunca frena el flujo que lo invoca.
 */
export function sendNotice(notice: NoticeContent, audience: NoticeAudience): void {
  void notifyPush({
    toRoles: audience.role ? [audience.role] : undefined,
    branchId: audience.branchId ?? null,
    userIds: audience.userIds,
    data: audience.data,
    title: notice.title,
    body: notice.body,
    url: notice.url,
  });
}
