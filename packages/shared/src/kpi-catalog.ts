/**
 * Catalogo de KPIs: 112 indicadores en 9 categorías.
 *
 * Fuente: "Parking_Modelo_Datos_y_KPIs" v1.0, sección 4.
 *
 * Cada KPI declara:
 *  - `fórmula`   : la definición tal como aparece en el documento.
 *  - `sources`   : tablas de donde sale (columna "Fuente").
 *  - `frequency` : frecuencia recomendada de consulta (columna "Frec.").
 *  - `requiresNewFields` : el asterisco (*) del documento. Indica que el KPI
 *    necesita tablas o campos que no existian en el modelo original.
 *  - `phase`     : fase del plan de implementación (sección 8) en la que
 *    el documento lo habilita. Fase 3 = sin asterisco, Fase 4 = con asterisco.
 *  - `view`      : nombre de la vista SQL que lo materializa.
 *
 * Nota sobre `requiresNewFields`: el documento es internamente inconsistente.
 * El detalle de la sección 4 marca 37 KPIs con asterisco, pero el resumen de la
 * página 3 declara 34 (78 "calculables hoy"). La diferencia son tres KPIs cuyo
 * asterisco es un artefacto de maquetación de la tabla: O01, P14 y D01 son
 * trivialmente calculables con el modelo original. Se resolvieron a favor del
 * resumen, que además es el único conjunto internamente consistente
 * (78 + 34 = 112). Ver README, sección "Discrepancias del documento fuente".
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
  { code: 'B', label: 'Órdenes', description: 'Volumen, cancelación y tiempos de ciclo.' },
  { code: 'C', label: 'Ocupación y parqueo', description: 'Uso, rotación y permanencia de espacios.' },
  { code: 'D', label: 'Valet y entrega', description: 'Tiempos de recepción, preparación y entrega.' },
  { code: 'E', label: 'Personal', description: 'Carga, productividad y calidad del equipo.' },
  { code: 'F', label: 'Clientes y vehículos', description: 'Captación, retención, churn y flota.' },
  { code: 'G', label: 'Inspecciones y daños', description: 'Cobertura de inspección y siniestralidad.' },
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
  /**
   * `true` para los indicadores "GROUP BY" (F03, F11, O10, P04...). Su formula
   * devuelve una serie por dimensión, no un escalar, así que el motor los
   * expone como desglose y el catálogo los pinta como gráfico de barras.
   */
  readonly breakdown: boolean;
  /**
   * `true` para KPIs que quedan fuera de la UI por ser duplicados exactos de
   * otro indicador (F01 = F02 sin reembolsos, P05 = 100 − P01...). No se borran
   * del catálogo: se ocultan para no perder la trazabilidad con el documento.
   */
  readonly archived: boolean;
  /** Id del KPI del que este es un duplicado, cuando `archived` es `true`. */
  readonly duplicateOf: string | null;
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

interface KpiOptions {
  /** El KPI agrupa por una dimensión y el motor lo expone como serie. */
  breakdown?: boolean;
  /** El KPI es duplicado de otro y queda oculto en la UI. */
  duplicateOf?: string;
}

const kpi = (
  id: string,
  category: KpiCategoryCode,
  name: string,
  formula: string,
  sources: string[],
  frequency: KpiFrequency,
  requiresNewFields = false,
  options: KpiOptions = {},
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
  breakdown: options.breakdown ?? false,
  archived: options.duplicateOf !== undefined,
  duplicateOf: options.duplicateOf ?? null,
});

/* ----------------------------- A. Financieros ---------------------------- */

export const FINANCIAL_KPIS: readonly KpiDefinition[] = [
  kpi('F01', A, 'Ingresos brutos', "SUM(payments.amount) WHERE status = 'APPROVED'", ['payments'], 'DIARIO', true, { duplicateOf: 'F02' }),
  kpi('F02', A, 'Ingresos netos', 'Ingresos brutos - reembolsos (SUM refunded_amount)', ['payments'], 'DIARIO'),
  kpi('F03', A, 'Ingresos por servicio', 'SUM(order_items.subtotal) GROUP BY service', ['order_items', 'services'], 'DIARIO', false, { breakdown: true }),
  kpi('F04', A, 'Mix de ingresos', 'Ingreso de cada servicio / ingreso total (%)', ['order_items'], 'MENSUAL', false, { breakdown: true }),
  kpi('F05', A, 'Ticket promedio (AOV)', "SUM(orders.total) / COUNT(orders COMPLETED)", ['orders'], 'DIARIO'),
  kpi('F06', A, 'Ingresos por hora / día / mes', 'SUM(payments.amount) agrupado por franja de paid_at', ['payments'], 'DIARIO', false, { breakdown: true }),
  kpi('F07', A, 'Crecimiento MoM', '(Ingreso mes - ingreso mes anterior) / ingreso mes anterior', ['payments'], 'MENSUAL'),
  kpi('F08', A, 'Total descontado', 'SUM(orders.discount)', ['orders'], 'MENSUAL'),
  kpi('F09', A, 'Tasa de descuento', 'SUM(discount) / SUM(subtotal) (%)', ['orders'], 'MENSUAL'),
  kpi('F10', A, 'Efectividad de cupones', 'Órdenes con cupon / órdenes totales; ingreso incremental', ['orders', 'coupons'], 'MENSUAL'),
  kpi('F11', A, 'Ingresos por método de pago', 'SUM(amount) GROUP BY method', ['payments'], 'SEMANAL', true, { breakdown: true }),
  kpi('F12', A, 'Tasa de aprobación de pagos', 'Pagos APPROVED / total de intentos (%)', ['payments'], 'DIARIO'),
  kpi('F13', A, 'Tasa de rechazo de pagos', "Pagos REJECTED / total de intentos (%)", ['payments'], 'DIARIO'),
  kpi('F14', A, 'Monto y tasa de reembolsos', 'SUM(refunded_amount); reembolsos / ingresos brutos', ['payments'], 'SEMANAL'),
  kpi('F15', A, 'Cartera pendiente', 'SUM(total) de órdenes COMPLETED sin pago APPROVED', ['orders', 'payments'], 'DIARIO', true),
  kpi('F16', A, 'Tiempo hasta el pago', 'AVG(paid_at - orders.completed_at)', ['orders', 'payments'], 'SEMANAL'),
  kpi('F17', A, 'Ingreso por espacio (RevPAS)', 'Ingresos de parqueo / número de espacios (por día)', ['order_items', 'parking_spaces'], 'DIARIO', true),
  kpi('F18', A, 'Ingreso por cliente (ARPU)', 'Ingresos / clientes activos del período', ['payments', 'users'], 'MENSUAL', false, { duplicateOf: 'F05' }),
  kpi('F19', A, 'Ingreso por sede', 'SUM(amount) GROUP BY branch', ['payments', 'orders', 'branches'], 'DIARIO', false, { breakdown: true }),
  kpi('F20', A, 'Ingreso por tipo de vehículo', 'SUM(subtotal) GROUP BY vehicle_type', ['order_items', 'vehicles'], 'MENSUAL', true, { breakdown: true }),
  kpi('F21', A, 'Impuestos recaudados', 'SUM(orders.tax)', ['orders'], 'MENSUAL'),
];

/* ------------------------------- B. Órdenes ------------------------------- */

export const ORDER_KPIS: readonly KpiDefinition[] = [
  kpi('O01', B, 'Órdenes creadas', 'COUNT(orders)', ['orders'], 'DIARIO'),
  kpi('O02', B, 'Órdenes completadas', "COUNT(orders WHERE status = 'COMPLETED')", ['orders'], 'DIARIO'),
  kpi('O03', B, 'Órdenes en curso', "COUNT(status IN PENDING, IN_PROGRESS) en tiempo real", ['orders'], 'REALTIME'),
  kpi('O04', B, 'Tasa de cancelación', "CANCELLED / creadas (%)", ['orders'], 'DIARIO'),
  kpi('O05', B, 'Motivos de cancelación', 'COUNT GROUP BY cancel_reason', ['orders'], 'SEMANAL', false, { breakdown: true }),
  kpi('O06', B, 'Tiempo de ciclo de la orden', 'AVG(completed_at - created_at)', ['orders'], 'DIARIO', true),
  kpi('O07', B, 'Tiempo en PENDING', 'AVG(tiempo hasta pasar a IN_PROGRESS)', ['order_status_history'], 'DIARIO', true),
  kpi('O08', B, 'Items por orden', 'COUNT(order_items) / COUNT(orders)', ['order_items'], 'SEMANAL', true),
  kpi('O09', B, 'Tasa de venta cruzada', 'Órdenes con 2 o más servicios / órdenes totales (%)', ['order_items'], 'MENSUAL'),
  kpi('O10', B, 'Órdenes por franja horaria', 'COUNT GROUP BY hora de created_at', ['orders'], 'SEMANAL', false, { breakdown: true }),
  kpi('O11', B, 'Órdenes por día de la semana', 'COUNT GROUP BY día', ['orders'], 'MENSUAL', false, { breakdown: true }),
  kpi('O12', B, 'Órdenes por canal', 'COUNT GROUP BY source', ['orders'], 'MENSUAL', false, { breakdown: true }),
  kpi('O13', B, 'Servicios más solicitados', 'COUNT(order_items) GROUP BY service (Top N)', ['order_items'], 'SEMANAL', true, { breakdown: true }),
  kpi('O14', B, 'Cancelación por servicio', 'order_items CANCELLED / total por servicio', ['order_items'], 'MENSUAL'),
];

/* -------------------------- C. Ocupación y parqueo ------------------------ */

export const OCCUPANCY_KPIS: readonly KpiDefinition[] = [
  kpi('P01', C_, 'Ocupación actual', "OCCUPIED / total de espacios no en MAINTENANCE (%)", ['parking_spaces'], 'REALTIME', true),
  kpi('P02', C_, 'Ocupación promedio', 'AVG de ocupación muestreada por hora', ['parking_operations', 'parking_spaces'], 'DIARIO'),
  kpi('P03', C_, 'Ocupación pico', 'MAX de vehículos simultaneos y hora en que ocurre', ['parking_operations'], 'DIARIO', false, { duplicateOf: 'V08' }),
  kpi('P04', C_, 'Ocupación por zona y piso', "OCCUPIED / total GROUP BY zone, floor", ['parking_spaces'], 'DIARIO', false, { breakdown: true }),
  kpi('P05', C_, 'Espacios disponibles', "COUNT(status = 'AVAILABLE')", ['parking_spaces'], 'REALTIME', false, { duplicateOf: 'P01' }),
  kpi('P06', C_, 'Espacios en mantenimiento', "COUNT(MAINTENANCE) / total (%)", ['parking_spaces'], 'DIARIO'),
  kpi('P07', C_, 'Espacios reservados', "COUNT(RESERVED) / total (%)", ['parking_spaces'], 'DIARIO'),
  kpi('P08', C_, 'Rotación de espacios', 'Operaciones de parqueo / espacios, por día', ['parking_operations'], 'DIARIO'),
  kpi('P09', C_, 'Estancia promedio', 'AVG(exit_at - entry_at)', ['parking_operations'], 'DIARIO'),
  kpi('P10', C_, 'Estancia mediana y percentil 90', 'P50 y P90 de (exit_at - entry_at)', ['parking_operations'], 'SEMANAL', false, { duplicateOf: 'P09' }),
  kpi('P11', C_, 'Entradas y salidas por hora', 'COUNT entry_at y exit_at por hora', ['parking_operations'], 'DIARIO', false, { breakdown: true }),
  kpi('P12', C_, 'Utilización de espacios VIP', 'Horas ocupadas VIP / horas disponibles VIP', ['parking_operations', 'parking_spaces'], 'SEMANAL'),
  kpi('P13', C_, 'Tiempo ocioso de espacio', 'Horas AVAILABLE por espacio', ['parking_operations'], 'SEMANAL', true),
  kpi('P14', C_, 'Espacios más / menos usados', 'COUNT(operaciones) GROUP BY parking_space', ['parking_operations'], 'MENSUAL', false, { breakdown: true }),
  kpi('P15', C_, 'Operaciones sin salida (overstay)', 'COUNT(exit_at IS NULL AND entry_at < now - N horas)', ['parking_operations'], 'REALTIME'),
  kpi('P16', C_, 'Uso por tipo de espacio', 'Operaciones GROUP BY space_type', ['parking_spaces'], 'MENSUAL', false, { breakdown: true }),
];

/* --------------------------- D. Valet y entrega --------------------------- */

export const VALET_KPIS: readonly KpiDefinition[] = [
  kpi('V01', D, 'Tiempo de recepción a estacionado', 'AVG(parked_at - entry_at)', ['parking_operations'], 'DIARIO', true),
  kpi('V02', D, 'Tiempo de entrega al cliente', 'AVG(delivered - exit_requested_at)', ['parking_operations'], 'DIARIO', true),
  kpi('V03', D, 'Tiempo de preparación del vehículo', 'AVG(ready_at - exit_requested_at)', ['parking_operations'], 'DIARIO', true),
  kpi('V04', D, 'Cumplimiento de SLA de entrega', 'Entregas dentro del tiempo objetivo / total (%)', ['parking_operations'], 'DIARIO', true),
  kpi('V05', D, 'Entregas por hora', "COUNT(DELIVERED) por hora", ['parking_operations'], 'DIARIO', true, { breakdown: true }),
  kpi('V06', D, 'Operaciones canceladas', 'CANCELLED / total (%)', ['parking_operations'], 'DIARIO'),
  kpi('V07', D, 'Distribución de estados', 'COUNT GROUP BY status en tiempo real', ['parking_operations'], 'REALTIME', false, { breakdown: true }),
  kpi('V08', D, 'Pedidos de salida simultaneos', 'MAX(EXIT_REQUESTED a la vez)', ['parking_operations'], 'DIARIO'),
];

/* ------------------------------ E. Personal ------------------------------- */

export const STAFF_KPIS: readonly KpiDefinition[] = [
  kpi('S01', E, 'Servicios por empleado', "COUNT(assignments COMPLETED) GROUP BY staff_id", ['service_assignments'], 'DIARIO', true, { breakdown: true }),
  kpi('S02', E, 'Tiempo de respuesta', 'AVG(accepted_at - assigned_at)', ['service_assignments'], 'DIARIO'),
  kpi('S03', E, 'Tiempo de inicio', 'AVG(started_at - accepted_at)', ['service_assignments'], 'DIARIO', true),
  kpi('S04', E, 'Duración del servicio', 'AVG(finished_at - started_at)', ['service_assignments'], 'DIARIO'),
  kpi('S05', E, 'Tasa de aceptación', 'ACCEPTED / ASSIGNED (%)', ['service_assignments'], 'SEMANAL'),
  kpi('S06', E, 'Tasa de rechazo / cancelación', 'CANCELLED / ASSIGNED (%)', ['service_assignments'], 'SEMANAL'),
  kpi('S07', E, 'Productividad', 'Servicios completados / horas trabajadas', ['service_assignments'], 'SEMANAL'),
  kpi('S08', E, 'Carga actual', 'COUNT(ASSIGNED, ACCEPTED, IN_PROGRESS) por empleado', ['service_assignments'], 'REALTIME', true, { breakdown: true }),
  kpi('S09', E, 'Ingreso generado por empleado', 'SUM(order_items.subtotal) de sus asignaciones', ['service_assignments', 'order_items'], 'MENSUAL', false, { duplicateOf: 'S01' }),
  kpi('S10', E, 'Calificación promedio', 'AVG(ratings.score) GROUP BY staff_id', ['ratings'], 'MENSUAL', false, { duplicateOf: 'Q01' }),
  kpi('S11', E, 'Daños por empleado', 'Reclamos asociados / servicios completados', ['damage_claims'], 'MENSUAL', true),
  kpi('S12', E, 'Tiempo de asignación', 'AVG(assigned_at - order_items.created_at)', ['service_assignments', 'order_items'], 'DIARIO', true),
  kpi('S13', E, 'Ranking de empleados', 'Score compuesto: velocidad, calificación, volumen', ['service_assignments', 'ratings'], 'MENSUAL'),
];

/* -------------------------- F. Clientes y vehículos ----------------------- */

export const CUSTOMER_KPIS: readonly KpiDefinition[] = [
  kpi('C01', F, 'Clientes nuevos', 'COUNT(customers) con created_at en el período', ['customers'], 'DIARIO', true),
  kpi('C02', F, 'Clientes activos', 'Clientes con al menos 1 orden en 30 días', ['orders'], 'MENSUAL'),
  kpi('C03', F, 'Clientes recurrentes', 'Clientes con 2 o más órdenes / clientes con alguna orden (%)', ['orders'], 'MENSUAL'),
  kpi('C04', F, 'Frecuencia de uso', 'Órdenes por cliente activo', ['orders'], 'MENSUAL'),
  kpi('C05', F, 'Retención 30/60/90 días', 'Clientes de una cohorte que vuelven en el período', ['orders', 'users'], 'MENSUAL'),
  kpi('C06', F, 'Churn', 'Clientes activos en el período anterior y sin órdenes en este', ['orders'], 'MENSUAL'),
  kpi('C07', F, 'Valor de vida (LTV)', 'SUM(total) histórico por cliente; promedio y mediana', ['orders'], 'MENSUAL'),
  kpi('C08', F, 'Tiempo entre visitas', 'AVG(días entre órdenes consecutivas)', ['orders'], 'MENSUAL'),
  kpi('C09', F, 'Top clientes', 'Clientes con mayor gasto (Pareto 80/20)', ['orders'], 'MENSUAL'),
  kpi('C10', F, 'Vehículos por cliente', 'COUNT(vehicles) / clientes', ['vehicles'], 'MENSUAL'),
  kpi('C11', F, 'Distribución por tipo de vehículo', 'COUNT GROUP BY vehicle_type', ['vehicles'], 'MENSUAL', false, { breakdown: true }),
  kpi('C12', F, 'Marcas y modelos frecuentes', 'COUNT GROUP BY brand, model', ['vehicles'], 'MENSUAL', false, { breakdown: true }),
  kpi('C13', F, 'Clientes sin órdenes', 'Registrados sin ninguna orden (%)', ['customers', 'orders'], 'MENSUAL'),
  kpi('C14', F, 'Clientes por segmento', 'Nuevo / ocasional / frecuente / VIP según gasto y frecuencia', ['orders'], 'MENSUAL'),
  kpi('C15', F, 'Antigüedad de la flota', 'AVG(year actual - vehicles.year)', ['vehicles'], 'TRIMESTRAL'),
];

/* ------------------------ G. Inspecciones y daños ------------------------ */

export const INSPECTION_KPIS: readonly KpiDefinition[] = [
  kpi('I01', G, 'Cobertura de inspecciones', 'Órdenes con inspección ENTRY y EXIT / órdenes completadas (%)', ['vehicle_inspections'], 'DIARIO', true),
  kpi('I02', G, 'Inspecciones con fotos completas', 'Inspecciones con 6 o más photo_type distintos / total (%)', ['vehicle_inspection_photos'], 'DIARIO'),
  kpi('I03', G, 'Fotos por inspección', 'COUNT(photos) / COUNT(inspections)', ['vehicle_inspection_photos'], 'SEMANAL'),
  kpi('I04', G, 'Tasa de daños detectados', 'Inspecciones con has_damage / total (%)', ['vehicle_inspections'], 'SEMANAL'),
  kpi('I05', G, 'Daños nuevos en la entrega', 'Órdenes con EXIT.has_damage y ENTRY sin dano / órdenes', ['vehicle_inspections'], 'SEMANAL', true),
  kpi('I06', G, 'Reclamos por 1.000 órdenes', 'COUNT(damage_claims) / órdenes * 1000', ['damage_claims'], 'MENSUAL', true),
  kpi('I07', G, 'Costo de siniestralidad', 'SUM(paid_cost) y % sobre ingresos', ['damage_claims'], 'MENSUAL', true),
  kpi('I08', G, 'Tiempo de resolución de reclamos', 'AVG(resolved_at - opened_at)', ['damage_claims'], 'MENSUAL', true),
  kpi('I09', G, 'Diferencia de combustible', 'ENTRY.fuel_level - EXIT.fuel_level (alerta si > umbral)', ['vehicle_inspections'], 'DIARIO', true),
  kpi('I10', G, 'Diferencia de kilometraje', 'EXIT.mileage - ENTRY.mileage (alerta si > umbral)', ['vehicle_inspections'], 'DIARIO'),
  kpi('I11', G, 'Firma del cliente', 'Inspecciones firmadas / total (%)', ['vehicle_inspections'], 'SEMANAL'),
  kpi('I12', G, 'Inspecciones por empleado', 'COUNT GROUP BY inspected_by', ['vehicle_inspections'], 'SEMANAL', true, { breakdown: true }),
];

/* ---------------------------- H. Satisfaccion ----------------------------- */

export const SATISFACTION_KPIS: readonly KpiDefinition[] = [
  kpi('Q01', H, 'CSAT', 'AVG(score) o % de calificaciones 4 y 5', ['ratings'], 'SEMANAL', true),
  kpi('Q02', H, 'NPS', '% promotores (9-10) - % detractores (0-6)', ['ratings'], 'MENSUAL', true),
  kpi('Q03', H, 'Tasa de respuesta', 'Órdenes con calificación / órdenes completadas (%)', ['ratings', 'orders'], 'MENSUAL', true),
  kpi('Q04', H, 'Calificación por servicio', 'AVG(score) GROUP BY service', ['ratings', 'order_items'], 'MENSUAL', true, { breakdown: true }),
  kpi('Q05', H, 'Calificación por sede', 'AVG(score) GROUP BY branch', ['ratings', 'orders'], 'MENSUAL', true, { breakdown: true }),
];

/* --------------------- I. Calidad de datos y control --------------------- */

export const DATA_QUALITY_KPIS: readonly KpiDefinition[] = [
  kpi('D01', I, 'Órdenes completadas sin pago', "COUNT(COMPLETED sin pago APPROVED)", ['orders', 'payments'], 'DIARIO', false, { duplicateOf: 'F15' }),
  kpi('D02', I, 'Pagos aprobados sin orden completada', 'COUNT inconsistentes', ['payments', 'orders'], 'DIARIO'),
  kpi('D03', I, 'Órdenes completadas sin inspección de salida', 'COUNT', ['orders', 'vehicle_inspections'], 'DIARIO'),
  kpi('D04', I, 'Espacios con estado inconsistente', 'OCCUPIED sin operación activa, o operación activa con espacio AVAILABLE', ['parking_spaces', 'parking_operations'], 'DIARIO'),
  kpi('D05', I, 'Total de la orden mal calculado', 'Órdenes donde total != subtotal - discount + tax', ['orders'], 'DIARIO'),
  kpi('D06', I, 'Placas duplicadas o invalidas', 'Placas fuera de formato o con conflicto', ['vehicles'], 'SEMANAL'),
  kpi('D07', I, 'Usuarios con datos incompletos', 'Sin documento, email o teléfono (%)', ['users'], 'SEMANAL'),
  kpi('D08', I, 'Asignaciones atascadas', 'IN_PROGRESS por más de N horas sin finished_at', ['service_assignments'], 'REALTIME'),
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

/**
 * KPIs visibles en la UI: todos menos los archivados por ser duplicados.
 *
 * El catálogo conserva los 112 para mantener la trazabilidad con el documento
 * fuente, pero la interfaz solo ofrece los indicadores que aportan algo propio.
 */
export const VISIBLE_KPIS: readonly KpiDefinition[] = KPI_CATALOG.filter((k) => !k.archived);

/** KPIs marcados como duplicados de otro, con el id del original. */
export const ARCHIVED_KPIS: readonly KpiDefinition[] = KPI_CATALOG.filter((k) => k.archived);

/** KPIs que devuelven una serie agrupada por dimensión. */
export const BREAKDOWN_KPIS: readonly KpiDefinition[] = KPI_CATALOG.filter((k) => k.breakdown);

/** Totales por categoría, para validar contra el documento. */
export const KPI_TOTALS_BY_CATEGORY = KPI_CATEGORIES.map((c) => {
  const all = kpisByCategory(c.code);
  return {
    category: c,
    total: all.length,
    implementedToday: all.filter((k) => k.implemented).length,
    requiresChanges: all.filter((k) => k.requiresNewFields).length,
  };
});
