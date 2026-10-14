/**
 * Dashboards y alertas automaticas.
 *
 * Fuente: "Parking_Modelo_Datos_y_KPIs" v1.0, sección 7.
 */

import type { RoleCode } from './enums';

export type DashboardCode = 'executive' | 'operational' | 'financial' | 'staff' | 'customers' | 'quality';

export interface DashboardDefinition {
  readonly code: DashboardCode;
  readonly title: string;
  readonly audience: string;
  readonly description: string;
  /** KPIs del documento que lo componen. */
  readonly kpiIds: readonly string[];
  /** Rutas del frontend donde se renderiza. */
  readonly route: string;
  /**
   * `true` si todos sus KPIs tienen vista SQL en esta entrega (fase 3).
   * Los dashboards de clientes, personal y calidad dependen de fase 4.
   */
  readonly availableInPhase3: boolean;
}

export const DASHBOARDS = [
  {
    code: 'executive',
    title: 'Ejecutivo',
    audience: 'Gerencia',
    description:
      'Ingresos netos, crecimiento MoM, ticket promedio, ocupación promedio, clientes activos, NPS, tasa de cancelación, costo de siniestralidad.',
    kpiIds: ['F02', 'F07', 'F05', 'P02', 'C02', 'Q02', 'O04', 'I07'],
    route: '/dashboards/executive',
    availableInPhase3: false,
  },
  {
    code: 'operational',
    title: 'Operativo en vivo',
    audience: 'Supervisor',
    description:
      'Ocupación actual, espacios disponibles, órdenes en curso, distribución de estados, entregas pendientes, carga por empleado, asignaciones atascadas, overstay.',
    kpiIds: ['P01', 'P05', 'O03', 'V07', 'V08', 'S08', 'D08', 'P15'],
    route: '/dashboards/operational',
    availableInPhase3: false,
  },
  {
    code: 'financial',
    title: 'Financiero',
    audience: 'Administración',
    description:
      'Ingresos por servicio, método de pago, sede; aprobación y rechazo de pagos, reembolsos, cartera pendiente, descuentos.',
    kpiIds: ['F03', 'F11', 'F19', 'F12', 'F13', 'F14', 'F15', 'F09'],
    route: '/dashboards/financial',
    availableInPhase3: false,
  },
  {
    code: 'staff',
    title: 'Personal',
    audience: 'Recursos humanos',
    description:
      'Servicios por empleado, tiempos de respuesta y servicio, aceptación, productividad, calificación, ranking.',
    kpiIds: ['S01', 'S02', 'S04', 'S05', 'S07', 'S10', 'S13'],
    route: '/dashboards/staff',
    availableInPhase3: false,
  },
  {
    code: 'customers',
    title: 'Clientes',
    audience: 'Marketing',
    description:
      'Nuevos, recurrentes, retención, churn, LTV, segmentos, top clientes, canales, efectividad de cupones.',
    kpiIds: ['C01', 'C03', 'C05', 'C06', 'C07', 'C14', 'C09', 'O12', 'F10'],
    route: '/dashboards/customers',
    availableInPhase3: false,
  },
  {
    code: 'quality',
    title: 'Calidad y riesgo',
    audience: 'Supervision / operación',
    description:
      'Cobertura de inspecciones, fotos completas, daños, reclamos, diferencias de combustible y kilometraje, calidad de datos.',
    kpiIds: ['I01', 'I02', 'I04', 'I06', 'I09', 'I10', 'D01', 'D02', 'D03', 'D04', 'D05', 'D06', 'D07', 'D08'],
    route: '/dashboards/quality',
    availableInPhase3: false,
  },
] as const satisfies readonly DashboardDefinition[];

export const DASHBOARD_BY_CODE: ReadonlyMap<string, DashboardDefinition> = new Map(
  DASHBOARDS.map((d) => [d.code, d]),
);

/** Roles con acceso a cada dashboard, derivado de su audiencia. */
export const DASHBOARD_ROLES: Readonly<Record<DashboardCode, readonly RoleCode[]>> = {
  executive: ['ADMIN', 'DEVELOPER'],
  operational: ['ADMIN', 'DEVELOPER', 'VALET', 'BANCO', 'KEY'],
  financial: ['ADMIN', 'DEVELOPER'],
  staff: ['ADMIN', 'DEVELOPER'],
  customers: ['ADMIN', 'DEVELOPER'],
  quality: ['ADMIN', 'DEVELOPER'],
};

/* -------------------------------------------------------------------------- */
/* Alertas automaticas (sección 7)                                            */
/* -------------------------------------------------------------------------- */

export type AlertMetric =
  | 'occupancy_high'
  | 'occupancy_low'
  | 'delivery_sla_breach'
  | 'simultaneous_exit_requests'
  | 'overstay'
  | 'assignment_not_accepted'
  | 'assignment_stuck'
  | 'payment_rejection_rate'
  | 'fuel_difference'
  | 'mileage_difference'
  | 'order_completed_unpaid'
  | 'order_completed_without_exit_inspection';

export interface AlertRule {
  readonly metric: AlertMetric;
  readonly description: string;
  /**
   * Umbral. Los valores concretos son una de las "decisiones pendientes" del
   * documento; se parametrizan en `alert_thresholds` (tabla de configuracion).
   */
  readonly thresholdKey: string;
  readonly kpiIds: readonly string[];
  readonly defaultThreshold: number | null;
  readonly unit: 'PERCENT' | 'MINUTES' | 'COUNT' | 'ABSOLUTE';
}

export const ALERT_RULES = [
  {
    metric: 'occupancy_high',
    description: 'Ocupación mayor al 90% por más de 30 minutos',
    thresholdKey: 'occupancy_high_pct',
    kpiIds: ['P01'],
    defaultThreshold: 90,
    unit: 'PERCENT',
  },
  {
    metric: 'occupancy_low',
    description: 'Ocupación menor al 20% por más de 30 minutos',
    thresholdKey: 'occupancy_low_pct',
    kpiIds: ['P01'],
    defaultThreshold: 20,
    unit: 'PERCENT',
  },
  {
    metric: 'delivery_sla_breach',
    description: 'Tiempo de entrega por encima del SLA',
    thresholdKey: 'delivery_sla_minutes',
    kpiIds: ['V04'],
    defaultThreshold: 15,
    unit: 'MINUTES',
  },
  {
    metric: 'simultaneous_exit_requests',
    description: 'Más de N solicitudes de salida simultaneas',
    thresholdKey: 'max_simultaneous_exit_requests',
    kpiIds: ['V08'],
    defaultThreshold: 5,
    unit: 'COUNT',
  },
  {
    metric: 'overstay',
    description: 'Operación de parqueo sin salida por más de N horas',
    thresholdKey: 'overstay_hours',
    kpiIds: ['P15'],
    defaultThreshold: 72,
    unit: 'MINUTES',
  },
  {
    metric: 'assignment_not_accepted',
    description: 'Asignación sin aceptar por más de 3 minutos',
    thresholdKey: 'assignment_accept_minutes',
    kpiIds: ['S08'],
    defaultThreshold: 3,
    unit: 'MINUTES',
  },
  {
    metric: 'assignment_stuck',
    description: 'Asignación en IN_PROGRESS por más de N horas sin finished_at',
    thresholdKey: 'assignment_stuck_hours',
    kpiIds: ['D08'],
    defaultThreshold: 8,
    unit: 'MINUTES',
  },
  {
    metric: 'payment_rejection_rate',
    description: 'Tasa de rechazo de pagos por encima del umbral en una hora',
    thresholdKey: 'payment_rejection_pct',
    kpiIds: ['F13'],
    defaultThreshold: 10,
    unit: 'PERCENT',
  },
  {
    metric: 'fuel_difference',
    description: 'Diferencia de combustible fuera de rango entre ENTRY y EXIT',
    thresholdKey: 'fuel_delta_pct',
    kpiIds: ['I09'],
    defaultThreshold: 25,
    unit: 'ABSOLUTE',
  },
  {
    metric: 'mileage_difference',
    description: 'Diferencia de kilometraje fuera de rango entre ENTRY y EXIT',
    thresholdKey: 'mileage_delta_km',
    kpiIds: ['I10'],
    defaultThreshold: 100,
    unit: 'ABSOLUTE',
  },
  {
    metric: 'order_completed_unpaid',
    description: 'Orden completada sin pago aprobado',
    thresholdKey: 'order_completed_unpaid',
    kpiIds: ['D01'],
    defaultThreshold: 0,
    unit: 'COUNT',
  },
  {
    metric: 'order_completed_without_exit_inspection',
    description: 'Orden completada sin inspección de salida',
    thresholdKey: 'order_completed_without_exit_inspection',
    kpiIds: ['D03'],
    defaultThreshold: 0,
    unit: 'COUNT',
  },
] as const satisfies readonly AlertRule[];
