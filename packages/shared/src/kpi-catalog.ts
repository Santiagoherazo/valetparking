/**
 * Catalogo de KPIs: 112 indicadores en 9 categorias.
 *
 * Fuente: "Parking_Modelo_Datos_y_KPIs" v1.0, seccion 4.
 *
 * Cada KPI declara:
 *  - `formula`   : la definicion tal como aparece en el documento.
 *  - `sources`   : tablas de donde sale (columna "Fuente").
 *  - `frequency` : frecuencia recomendada de consulta (columna "Frec.").
 *  - `requiresNewFields` : el asterisco (*) del documento. Indica que el KPI
 *    necesita tablas o campos que no existian en el modelo original.
 *  - `phase`     : fase del plan de implementacion (seccion 8) en la que
 *    el documento lo habilita. Fase 3 = sin asterisco, Fase 4 = con asterisco.
 *  - `view`      : nombre de la vista SQL que lo materializa.
 *
 * Nota sobre `requiresNewFields`: el documento es internamente inconsistente.
 * El detalle de la seccion 4 marca 37 KPIs con asterisco, pero el resumen de la
 * pagina 3 declara 34 (78 "calculables hoy"). La diferencia son tres KPIs cuyo
 * asterisco es un artefacto de maquetacion de la tabla: O01, P14 y D01 son
 * trivialmente calculables con el modelo original. Se resolvieron a favor del
 * resumen, que ademas es el unico conjunto internamente consistente
 * (78 + 34 = 112). Ver README, seccion "Discrepancias del documento fuente".
 */

export type KpiCategoryCode = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H' | 'I';

export type KpiFrequency =
  | 'REALTIME'
  | 'DIARIO'
  | 'SEMANAL'
  | 'MENSUAL'
  | 'TRIMESTRAL';

export const FREQUENCY_LABELS: Record<KpiFrequency, string> = {
  REALTIME: 'Tiempo real',
  DIARIO: 'Diario',
  SEMANAL: 'Semanal',
  MENSUAL: 'Mensual',
  TRIMESTRAL: 'Trimestral',
};

export interface KpiCategory {
  readonly code: KpiCategoryCode;
  readonly label: string;
  readonly description: string;
}

export const KPI_CATEGORIES = [
  { code: 'A', label: 'Financieros', description: 'Ingresos, descuentos, pagos y cartera.' },
  { code: 'B', label: 'Ordenes', description: 'Volumen, cancelacion y tiempos de ciclo.' },
  { code: 'C', label: 'Ocupacion y parqueo', description: 'Uso, rotacion yPermanencia de espacios.' },
  { code: 'D', label: 'Valet y entrega', description: 'Tiempos de recepcion, preparacion y entrega.' },
  { code: 'E', label: 'Personal', description: 'Carga, productividad y calidad del equipo.' },
  { code: 'F', label: 'Clientes y vehiculos', description: 'Captacion, retencion, churn y flota.' },
  { code: 'G', label: 'Inspecciones y danos', description: 'Cobertura de inspeccion y siniestralidad.' },
  { code: 'H', label: 'Satisfaccion', description: 'CSAT, NPS y respuesta.' },
  { code: 'I', label: 'Calidad de datos y control', description: 'Consistencia e integridad del dato.' },
] as const satisfies readonly KpiCategory[];

export interface KpiDefinition {
  readonly id: string;
  readonly category: KpiCategoryCode;
  readonly name: string;
  readonly formula: string;
  readonly sources: readonly string[];
  readonly frequency: KpiFrequency;
  readonly requiresNewFields: boolean;
  readonly phase: 3 | 4;
  readonly view: string;
  /**
   * `true` si la vista SQL existe en las migraciones de este repositorio.
   * Los KPIs de fase 4 quedan pendientes hasta que las tablas nuevas
   * (ratings, damage_claims, coupons, service_rates) acumulen datos reales.
   */
  readonly implemented: boolean;
}

const A = 'A';
const B = 'B';
const C_ = 'C';
const D = 'D';
const E = 'E';
const F = 'F';
const G = 'G';
const H = 'H';
const I = 'I';

const kpi = (
  id: string,
  category: KpiCategoryCode,
  name: string,
  formula: string,
  sources: string[],
  frequency: KpiFrequency,
  requiresNewFields = false,
): KpiDefinition => ({
  id,
  category,
  name,
  formula,
  sources,
  frequency,
  requiresNewFields,
  phase: requiresNewFields ? 4 : 3,
  view: `kpi_${id.toLowerCase()}`,
  implemented: !requiresNewFields,
});

/* ----------------------------- A. Financieros ---------------------------- */

export const FINANCIAL_KPIS: readonly KpiDefinition[] = [
  kpi('F01', A, 'Ingresos brutos', "SUM(payments.amount) WHERE status = 'APPROVED'", ['payments'], 'DIARIO', true),
  kpi('F02', A, 'Ingresos netos', 'Ingresos brutos - reembolsos (SUM refunded_amount)', ['payments'], 'DIARIO'),
  kpi('F03', A, 'Ingresos por servicio', 'SUM(order_items.subtotal) GROUP BY service', ['order_items', 'services'], 'DIARIO'),
  kpi('F04', A, 'Mix de ingresos', 'Ingreso de cada servicio / ingreso total (%)', ['order_items'], 'MENSUAL'),
  kpi('F05', A, 'Ticket promedio (AOV)', "SUM(orders.total) / COUNT(orders COMPLETED)", ['orders'], 'DIARIO'),
  kpi('F06', A, 'Ingresos por hora / dia / mes', 'SUM(payments.amount) agrupado por franja de paid_at', ['payments'], 'DIARIO'),
  kpi('F07', A, 'Crecimiento MoM', '(Ingreso mes - ingreso mes anterior) / ingreso mes anterior', ['payments'], 'MENSUAL'),
  kpi('F08', A, 'Total descontado', 'SUM(orders.discount)', ['orders'], 'MENSUAL'),
  kpi('F09', A, 'Tasa de descuento', 'SUM(discount) / SUM(subtotal) (%)', ['orders'], 'MENSUAL'),
  kpi('F10', A, 'Efectividad de cupones', 'Ordenes con cupon / ordenes totales; ingreso incremental', ['orders', 'coupons'], 'MENSUAL'),
  kpi('F11', A, 'Ingresos por metodo de pago', 'SUM(amount) GROUP BY method', ['payments'], 'SEMANAL', true),
  kpi('F12', A, 'Tasa de aprobacion de pagos', 'Pagos APPROVED / total de intentos (%)', ['payments'], 'DIARIO'),
  kpi('F13', A, 'Tasa de rechazo de pagos', "Pagos REJECTED / total de intentos (%)", ['payments'], 'DIARIO'),
  kpi('F14', A, 'Monto y tasa de reembolsos', 'SUM(refunded_amount); reembolsos / ingresos brutos', ['payments'], 'SEMANAL'),
  kpi('F15', A, 'Cartera pendiente', 'SUM(total) de ordenes COMPLETED sin pago APPROVED', ['orders', 'payments'], 'DIARIO', true),
  kpi('F16', A, 'Tiempo hasta el pago', 'AVG(paid_at - orders.completed_at)', ['orders', 'payments'], 'SEMANAL'),
  kpi('F17', A, 'Ingreso por espacio (RevPAS)', 'Ingresos de parqueo / numero de espacios (por dia)', ['order_items', 'parking_spaces'], 'DIARIO', true),
  kpi('F18', A, 'Ingreso por cliente (ARPU)', 'Ingresos / clientes activos del periodo', ['payments', 'users'], 'MENSUAL'),
  kpi('F19', A, 'Ingreso por sede', 'SUM(amount) GROUP BY branch', ['payments', 'orders', 'branches'], 'DIARIO'),
  kpi('F20', A, 'Ingreso por tipo de vehiculo', 'SUM(subtotal) GROUP BY vehicle_type', ['order_items', 'vehicles'], 'MENSUAL', true),
  kpi('F21', A, 'Impuestos recaudados', 'SUM(orders.tax)', ['orders'], 'MENSUAL'),
];

/* ------------------------------- B. Ordenes ------------------------------- */

export const ORDER_KPIS: readonly KpiDefinition[] = [
  kpi('O01', B, 'Ordenes creadas', 'COUNT(orders)', ['orders'], 'DIARIO'),
  kpi('O02', B, 'Ordenes completadas', "COUNT(orders WHERE status = 'COMPLETED')", ['orders'], 'DIARIO'),
  kpi('O03', B, 'Ordenes en curso', "COUNT(status IN PENDING, IN_PROGRESS) en tiempo real", ['orders'], 'REALTIME'),
  kpi('O04', B, 'Tasa de cancelacion', "CANCELLED / creadas (%)", ['orders'], 'DIARIO'),
  kpi('O05', B, 'Motivos de cancelacion', 'COUNT GROUP BY cancel_reason', ['orders'], 'SEMANAL'),
  kpi('O06', B, 'Tiempo de ciclo de la orden', 'AVG(completed_at - created_at)', ['orders'], 'DIARIO', true),
  kpi('O07', B, 'Tiempo en PENDING', 'AVG(tiempo hasta pasar a IN_PROGRESS)', ['order_status_history'], 'DIARIO', true),
  kpi('O08', B, 'Items por orden', 'COUNT(order_items) / COUNT(orders)', ['order_items'], 'SEMANAL', true),
  kpi('O09', B, 'Tasa de venta cruzada', 'Ordenes con 2 o mas servicios / ordenes totales (%)', ['order_items'], 'MENSUAL'),
  kpi('O10', B, 'Ordenes por franja horaria', 'COUNT GROUP BY hora de created_at', ['orders'], 'SEMANAL'),
  kpi('O11', B, 'Ordenes por dia de la semana', 'COUNT GROUP BY dia', ['orders'], 'MENSUAL'),
  kpi('O12', B, 'Ordenes por canal', 'COUNT GROUP BY source', ['orders'], 'MENSUAL'),
  kpi('O13', B, 'Servicios mas solicitados', 'COUNT(order_items) GROUP BY service (Top N)', ['order_items'], 'SEMANAL', true),
  kpi('O14', B, 'Cancelacion por servicio', 'order_items CANCELLED / total por servicio', ['order_items'], 'MENSUAL'),
];

/* -------------------------- C. Ocupacion y parqueo ------------------------ */

export const OCCUPANCY_KPIS: readonly KpiDefinition[] = [
  kpi('P01', C_, 'Ocupacion actual', "OCCUPIED / total de espacios no en MAINTENANCE (%)", ['parking_spaces'], 'REALTIME', true),
  kpi('P02', C_, 'Ocupacion promedio', 'AVG de ocupacion muestreada por hora', ['parking_operations', 'parking_spaces'], 'DIARIO'),
  kpi('P03', C_, 'Ocupacion pico', 'MAX de vehiculos simultaneos y hora en que ocurre', ['parking_operations'], 'DIARIO'),
  kpi('P04', C_, 'Ocupacion por zona y piso', "OCCUPIED / total GROUP BY zone, floor", ['parking_spaces'], 'DIARIO'),
  kpi('P05', C_, 'Espacios disponibles', "COUNT(status = 'AVAILABLE')", ['parking_spaces'], 'REALTIME'),
  kpi('P06', C_, 'Espacios en mantenimiento', "COUNT(MAINTENANCE) / total (%)", ['parking_spaces'], 'DIARIO'),
  kpi('P07', C_, 'Espacios reservados', "COUNT(RESERVED) / total (%)", ['parking_spaces'], 'DIARIO'),
  kpi('P08', C_, 'Rotacion de espacios', 'Operaciones de parqueo / espacios, por dia', ['parking_operations'], 'DIARIO'),
  kpi('P09', C_, 'Estancia promedio', 'AVG(exit_at - entry_at)', ['parking_operations'], 'DIARIO'),
  kpi('P10', C_, 'Estancia mediana y percentil 90', 'P50 y P90 de (exit_at - entry_at)', ['parking_operations'], 'SEMANAL'),
  kpi('P11', C_, 'Entradas y salidas por hora', 'COUNT entry_at y exit_at por hora', ['parking_operations'], 'DIARIO'),
  kpi('P12', C_, 'Utilizacion de espacios VIP', 'Horas ocupadas VIP / horas disponibles VIP', ['parking_operations', 'parking_spaces'], 'SEMANAL'),
  kpi('P13', C_, 'Tiempo ocioso de espacio', 'Horas AVAILABLE por espacio', ['parking_operations'], 'SEMANAL', true),
  kpi('P14', C_, 'Espacios mas / menos usados', 'COUNT(operaciones) GROUP BY parking_space', ['parking_operations'], 'MENSUAL'),
  kpi('P15', C_, 'Operaciones sin salida (overstay)', 'COUNT(exit_at IS NULL AND entry_at < now - N horas)', ['parking_operations'], 'REALTIME'),
  kpi('P16', C_, 'Uso por tipo de espacio', 'Operaciones GROUP BY space_type', ['parking_spaces'], 'MENSUAL'),
];

/* --------------------------- D. Valet y entrega --------------------------- */

export const VALET_KPIS: readonly KpiDefinition[] = [
  kpi('V01', D, 'Tiempo de recepcion a estacionado', 'AVG(parked_at - entry_at)', ['parking_operations'], 'DIARIO', true),
  kpi('V02', D, 'Tiempo de entrega al cliente', 'AVG(delivered - exit_requested_at)', ['parking_operations'], 'DIARIO', true),
  kpi('V03', D, 'Tiempo de preparacion del vehiculo', 'AVG(ready_at - exit_requested_at)', ['parking_operations'], 'DIARIO', true),
  kpi('V04', D, 'Cumplimiento de SLA de entrega', 'Entregas dentro del tiempo objetivo / total (%)', ['parking_operations'], 'DIARIO', true),
  kpi('V05', D, 'Entregas por hora', "COUNT(DELIVERED) por hora", ['parking_operations'], 'DIARIO', true),
  kpi('V06', D, 'Operaciones canceladas', 'CANCELLED / total (%)', ['parking_operations'], 'DIARIO'),
  kpi('V07', D, 'Distribucion de estados', 'COUNT GROUP BY status en tiempo real', ['parking_operations'], 'REALTIME'),
  kpi('V08', D, 'Pedidos de salida simultaneos', 'MAX(EXIT_REQUESTED a la vez)', ['parking_operations'], 'DIARIO'),
];

/* ------------------------------ E. Personal ------------------------------- */

export const STAFF_KPIS: readonly KpiDefinition[] = [
  kpi('S01', E, 'Servicios por empleado', "COUNT(assignments COMPLETED) GROUP BY staff_id", ['service_assignments'], 'DIARIO', true),
  kpi('S02', E, 'Tiempo de respuesta', 'AVG(accepted_at - assigned_at)', ['service_assignments'], 'DIARIO'),
  kpi('S03', E, 'Tiempo de inicio', 'AVG(started_at - accepted_at)', ['service_assignments'], 'DIARIO', true),
  kpi('S04', E, 'Duracion del servicio', 'AVG(finished_at - started_at)', ['service_assignments'], 'DIARIO'),
  kpi('S05', E, 'Tasa de aceptacion', 'ACCEPTED / ASSIGNED (%)', ['service_assignments'], 'SEMANAL'),
  kpi('S06', E, 'Tasa de rechazo / cancelacion', 'CANCELLED / ASSIGNED (%)', ['service_assignments'], 'SEMANAL'),
  kpi('S07', E, 'Productividad', 'Servicios completados / horas trabajadas', ['service_assignments'], 'SEMANAL'),
  kpi('S08', E, 'Carga actual', 'COUNT(ASSIGNED, ACCEPTED, IN_PROGRESS) por empleado', ['service_assignments'], 'REALTIME', true),
  kpi('S09', E, 'Ingreso generado por empleado', 'SUM(order_items.subtotal) de sus asignaciones', ['service_assignments', 'order_items'], 'MENSUAL'),
  kpi('S10', E, 'Calificacion promedio', 'AVG(ratings.score) GROUP BY staff_id', ['ratings'], 'MENSUAL'),
  kpi('S11', E, 'Danos por empleado', 'Reclamos asociados / servicios completados', ['damage_claims'], 'MENSUAL', true),
  kpi('S12', E, 'Tiempo de asignacion', 'AVG(assigned_at - order_items.created_at)', ['service_assignments', 'order_items'], 'DIARIO', true),
  kpi('S13', E, 'Ranking de empleados', 'Score compuesto: velocidad, calificacion, volumen', ['service_assignments', 'ratings'], 'MENSUAL'),
];

/* -------------------------- F. Clientes y vehiculos ----------------------- */

export const CUSTOMER_KPIS: readonly KpiDefinition[] = [
  kpi('C01', F, 'Clientes nuevos', 'COUNT(users CLIENT) con created_at en el periodo', ['users'], 'DIARIO', true),
  kpi('C02', F, 'Clientes activos', 'Clientes con al menos 1 orden en 30 dias', ['orders'], 'MENSUAL'),
  kpi('C03', F, 'Clientes recurrentes', 'Clientes con 2 o mas ordenes / clientes con alguna orden (%)', ['orders'], 'MENSUAL'),
  kpi('C04', F, 'Frecuencia de uso', 'Ordenes por cliente activo', ['orders'], 'MENSUAL'),
  kpi('C05', F, 'Retencion 30/60/90 dias', 'Clientes de una cohorte que vuelven en el periodo', ['orders', 'users'], 'MENSUAL'),
  kpi('C06', F, 'Churn', 'Clientes activos en el periodo anterior y sin ordenes en este', ['orders'], 'MENSUAL'),
  kpi('C07', F, 'Valor de vida (LTV)', 'SUM(total) historico por cliente; promedio y mediana', ['orders'], 'MENSUAL'),
  kpi('C08', F, 'Tiempo entre visitas', 'AVG(dias entre ordenes consecutivas)', ['orders'], 'MENSUAL'),
  kpi('C09', F, 'Top clientes', 'Clientes con mayor gasto (Pareto 80/20)', ['orders'], 'MENSUAL'),
  kpi('C10', F, 'Vehiculos por cliente', 'COUNT(vehicles) / clientes', ['vehicles'], 'MENSUAL'),
  kpi('C11', F, 'Distribucion por tipo de vehiculo', 'COUNT GROUP BY vehicle_type', ['vehicles'], 'MENSUAL'),
  kpi('C12', F, 'Marcas y modelos frecuentes', 'COUNT GROUP BY brand, model', ['vehicles'], 'MENSUAL'),
  kpi('C13', F, 'Clientes sin ordenes', 'Registrados sin ninguna orden (%)', ['users', 'orders'], 'MENSUAL'),
  kpi('C14', F, 'Clientes por segmento', 'Nuevo / ocasional / frecuente / VIP segun gasto y frecuencia', ['orders'], 'MENSUAL'),
  kpi('C15', F, 'Antiguedad de la flota', 'AVG(year actual - vehicles.year)', ['vehicles'], 'TRIMESTRAL'),
];

/* ------------------------ G. Inspecciones y danos ------------------------ */

export const INSPECTION_KPIS: readonly KpiDefinition[] = [
  kpi('I01', G, 'Cobertura de inspecciones', 'Ordenes con inspeccion ENTRY y EXIT / ordenes completadas (%)', ['vehicle_inspections'], 'DIARIO', true),
  kpi('I02', G, 'Inspecciones con fotos completas', 'Inspecciones con 6 o mas photo_type distintos / total (%)', ['vehicle_inspection_photos'], 'DIARIO'),
  kpi('I03', G, 'Fotos por inspeccion', 'COUNT(photos) / COUNT(inspections)', ['vehicle_inspection_photos'], 'SEMANAL'),
  kpi('I04', G, 'Tasa de danos detectados', 'Inspecciones con has_damage / total (%)', ['vehicle_inspections'], 'SEMANAL'),
  kpi('I05', G, 'Danos nuevos en la entrega', 'Ordenes con EXIT.has_damage y ENTRY sin dano / ordenes', ['vehicle_inspections'], 'SEMANAL', true),
  kpi('I06', G, 'Reclamos por 1.000 ordenes', 'COUNT(damage_claims) / ordenes * 1000', ['damage_claims'], 'MENSUAL', true),
  kpi('I07', G, 'Costo de siniestralidad', 'SUM(paid_cost) y % sobre ingresos', ['damage_claims'], 'MENSUAL', true),
  kpi('I08', G, 'Tiempo de resolucion de reclamos', 'AVG(resolved_at - opened_at)', ['damage_claims'], 'MENSUAL', true),
  kpi('I09', G, 'Diferencia de combustible', 'ENTRY.fuel_level - EXIT.fuel_level (alerta si > umbral)', ['vehicle_inspections'], 'DIARIO', true),
  kpi('I10', G, 'Diferencia de kilometraje', 'EXIT.mileage - ENTRY.mileage (alerta si > umbral)', ['vehicle_inspections'], 'DIARIO'),
  kpi('I11', G, 'Firma del cliente', 'Inspecciones firmadas / total (%)', ['vehicle_inspections'], 'SEMANAL'),
  kpi('I12', G, 'Inspecciones por empleado', 'COUNT GROUP BY inspected_by', ['vehicle_inspections'], 'SEMANAL', true),
];

/* ---------------------------- H. Satisfaccion ----------------------------- */

export const SATISFACTION_KPIS: readonly KpiDefinition[] = [
  kpi('Q01', H, 'CSAT', 'AVG(score) o % de calificaciones 4 y 5', ['ratings'], 'SEMANAL', true),
  kpi('Q02', H, 'NPS', '% promotores (9-10) - % detractores (0-6)', ['ratings'], 'MENSUAL', true),
  kpi('Q03', H, 'Tasa de respuesta', 'Ordenes con calificacion / ordenes completadas (%)', ['ratings', 'orders'], 'MENSUAL', true),
  kpi('Q04', H, 'Calificacion por servicio', 'AVG(score) GROUP BY service', ['ratings', 'order_items'], 'MENSUAL', true),
  kpi('Q05', H, 'Calificacion por sede', 'AVG(score) GROUP BY branch', ['ratings', 'orders'], 'MENSUAL', true),
];

/* --------------------- I. Calidad de datos y control --------------------- */

export const DATA_QUALITY_KPIS: readonly KpiDefinition[] = [
  kpi('D01', I, 'Ordenes completadas sin pago', "COUNT(COMPLETED sin pago APPROVED)", ['orders', 'payments'], 'DIARIO'),
  kpi('D02', I, 'Pagos aprobados sin orden completada', 'COUNT inconsistentes', ['payments', 'orders'], 'DIARIO'),
  kpi('D03', I, 'Ordenes completadas sin inspeccion de salida', 'COUNT', ['orders', 'vehicle_inspections'], 'DIARIO'),
  kpi('D04', I, 'Espacios con estado inconsistente', 'OCCUPIED sin operacion activa, o operacion activa con espacio AVAILABLE', ['parking_spaces', 'parking_operations'], 'DIARIO'),
  kpi('D05', I, 'Total de la orden mal calculado', 'Ordenes donde total != subtotal - discount + tax', ['orders'], 'DIARIO'),
  kpi('D06', I, 'Placas duplicadas o invalidas', 'Placas fuera de formato o con conflicto', ['vehicles'], 'SEMANAL'),
  kpi('D07', I, 'Usuarios con datos incompletos', 'Sin documento, email o telefono (%)', ['users'], 'SEMANAL'),
  kpi('D08', I, 'Asignaciones atascadas', 'IN_PROGRESS por mas de N horas sin finished_at', ['service_assignments'], 'REALTIME'),
];

export const KPI_CATALOG: readonly KpiDefinition[] = [
  ...FINANCIAL_KPIS,
  ...ORDER_KPIS,
  ...OCCUPANCY_KPIS,
  ...VALET_KPIS,
  ...STAFF_KPIS,
  ...CUSTOMER_KPIS,
  ...INSPECTION_KPIS,
  ...SATISFACTION_KPIS,
  ...DATA_QUALITY_KPIS,
];

export const KPI_BY_ID: ReadonlyMap<string, KpiDefinition> = new Map(
  KPI_CATALOG.map((k) => [k.id, k]),
);

export function getKpi(id: string): KpiDefinition | undefined {
  return KPI_BY_ID.get(id.toUpperCase());
}

export function kpisByCategory(code: KpiCategoryCode): KpiDefinition[] {
  return KPI_CATALOG.filter((k) => k.category === code);
}

/** KPIs habilitados en la entrega actual (fase 3: los sin asterisco). */
export const IMPLEMENTED_KPIS: readonly KpiDefinition[] = KPI_CATALOG.filter((k) => k.implemented);

/** Totales por categoria, para validar contra el documento. */
export const KPI_TOTALS_BY_CATEGORY = KPI_CATEGORIES.map((c) => {
  const all = kpisByCategory(c.code);
  return {
    category: c,
    total: all.length,
    implementedToday: all.filter((k) => k.implemented).length,
    requiresChanges: all.filter((k) => k.requiresNewFields).length,
  };
});
