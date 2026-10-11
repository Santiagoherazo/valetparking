/**
 * Formateo consistente de la demo.
 *
 * La moneda es pesos colombianos (COP), sin decimales en pantalla grande: un
 * ingreso de $109.511.349 se lee mejor asi que $109.511.349,00.
 */

const COP = new Intl.NumberFormat('es-CO', {
  style: 'currency',
  currency: 'COP',
  maximumFractionDigits: 0,
});

const COP_PRECISE = new Intl.NumberFormat('es-CO', {
  style: 'currency',
  currency: 'COP',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const DECIMAL = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 1 });
const INTEGER = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 0 });

/**
 * Predicado de tipo: despues de `if (isNil(v)) return`, TypeScript sabe que `v`
 * es un number y deja de marcar las llamadas a Intl como posiblemente nulas.
 */
export function isNil(value: number | null | undefined): value is null | undefined {
  return value === null || value === undefined;
}

/** `$ 1.234` o `n/d` si no hay dato. */
export function money(value: number | null | undefined): string {
  if (isNil(value)) return 'n/d';
  return COP.format(value);
}

/** `$ 1.234,50`: para tickets y montos unitarios donde el centimo importa. */
export function moneyPrecise(value: number | null | undefined): string {
  if (isNil(value)) return 'n/d';
  return COP_PRECISE.format(value);
}

/**
 * Version compacta para graficas y tarjetas: `$ 109,5 M`.
 * Los ejes de los graficos no admiten 12 caracteres por marca.
 */
export function moneyCompact(value: number | null | undefined): string {
  if (isNil(value)) return 'n/d';
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `$ ${DECIMAL.format(value / 1_000_000_000)} MM`;
  if (abs >= 1_000_000) return `$ ${DECIMAL.format(value / 1_000_000)} M`;
  if (abs >= 1_000) return `$ ${DECIMAL.format(value / 1_000)} K`;
  return `$ ${DECIMAL.format(value)}`;
}

export function count(value: number | null | undefined): string {
  if (isNil(value)) return 'n/d';
  return INTEGER.format(value);
}

export function decimal(value: number | null | undefined, digits = 1): string {
  if (isNil(value)) return 'n/d';
  return new Intl.NumberFormat('es-CO', { maximumFractionDigits: digits }).format(value);
}

/** El valor ya viene en 0-100 desde el motor de KPIs. */
export function percent(value: number | null | undefined, digits = 1): string {
  if (isNil(value)) return 'n/d';
  return `${new Intl.NumberFormat('es-CO', { maximumFractionDigits: digits }).format(value)}%`;
}

/** Variacion relativa: siempre con signo explicito. */
export function delta(value: number | null | undefined): string {
  if (isNil(value)) return '';
  const sign = value > 0 ? '+' : '';
  return `${sign}${DECIMAL.format(value)}%`;
}

/** 95 -> `1 h 35 min`. Los KPI de duracion llegan en minutos. */
export function duration(minutes: number | null | undefined): string {
  if (isNil(minutes)) return 'n/d';
  const total = Math.max(0, Math.round(minutes));
  if (total < 60) return `${total} min`;
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h < 24) return m === 0 ? `${h} h` : `${h} h ${m} min`;
  const d = Math.floor(h / 24);
  return `${d} d ${h % 24} h`;
}

/** Los KPI de permanencia llegan en horas. */
export function hours(value: number | null | undefined): string {
  if (isNil(value)) return 'n/d';
  return duration(value * 60);
}

/** Calificacion 1-5 con una estrella por punto. */
export function stars(value: number | null | undefined): string {
  if (isNil(value)) return 'n/d';
  return `${'★'.repeat(Math.round(value))}${'☆'.repeat(Math.max(0, 5 - Math.round(value)))}`;
}

/**
 * Las horas se pintan siempre en la zona del negocio (America/Bogota), no en la
 * del dispositivo: un operador con el telefono en otra zona veia las horas
 * corridas respecto al resto de la operacion.
 */
const BUSINESS_TIMEZONE = 'America/Bogota';

const DATE_SHORT = new Intl.DateTimeFormat('es-CO', {
  day: '2-digit',
  month: 'short',
  timeZone: BUSINESS_TIMEZONE,
});
const DATE_LONG = new Intl.DateTimeFormat('es-CO', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  timeZone: BUSINESS_TIMEZONE,
});
const TIME = new Intl.DateTimeFormat('es-CO', {
  hour: '2-digit',
  minute: '2-digit',
  timeZone: BUSINESS_TIMEZONE,
});
const DATETIME = new Intl.DateTimeFormat('es-CO', {
  day: '2-digit',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: BUSINESS_TIMEZONE,
});

export function dateShort(iso: string | null | undefined): string {
  if (!iso) return 'n/d';
  return DATE_SHORT.format(new Date(iso));
}

export function dateLong(iso: string | null | undefined): string {
  if (!iso) return 'n/d';
  return DATE_LONG.format(new Date(iso));
}

export function time(iso: string | null | undefined): string {
  if (!iso) return 'n/d';
  return TIME.format(new Date(iso));
}

export function dateTime(iso: string | null | undefined): string {
  if (!iso) return 'n/d';
  return DATETIME.format(new Date(iso));
}

/** "hace 12 min", "en 3 h". Para el tablero en vivo. */
export function relative(iso: string | null | undefined, now = new Date()): string {
  if (!iso) return 'n/d';
  const diffMs = new Date(iso).getTime() - now.getTime();
  const abs = Math.abs(diffMs);
  const future = diffMs > 0;

  const minutes = Math.round(abs / 60000);
  if (minutes < 1) return 'ahora';
  if (minutes < 60) return future ? `en ${minutes} min` : `hace ${minutes} min`;
  const h = Math.round(minutes / 60);
  if (h < 24) return future ? `en ${h} h` : `hace ${h} h`;
  const d = Math.round(h / 24);
  return future ? `en ${d} d` : `hace ${d} d`;
}

/**
 * Dia en ISO corto para agrupar series por fecha, en la zona del negocio (no la
 * del dispositivo), para que coincida con `dayLabel`/`time` y no se desfase el
 * agrupamiento en un telefono con otra zona horaria.
 */
const DAY_KEY = new Intl.DateTimeFormat('en-CA', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  timeZone: BUSINESS_TIMEZONE,
});

export function dayKey(iso: string): string {
  return DAY_KEY.format(new Date(iso));
}

/** Hora 0-23 en la zona del negocio, para agrupar por hora. */
const HOUR_FMT = new Intl.DateTimeFormat('en-US', {
  hour: 'numeric',
  hour12: false,
  timeZone: BUSINESS_TIMEZONE,
});

export function businessHour(iso: string): number {
  return Number(HOUR_FMT.format(new Date(iso))) % 24;
}

/** Nombres de dia de la semana (en espanol) segun la zona del negocio. */
const WEEKDAY = new Intl.DateTimeFormat('es-CO', {
  weekday: 'long',
  timeZone: BUSINESS_TIMEZONE,
});

/** Indice de dia de la semana 0=domingo en la zona del negocio. */
const WEEKDAY_INDEX: Record<string, number> = {
  domingo: 0,
  lunes: 1,
  martes: 2,
  miércoles: 3,
  jueves: 4,
  viernes: 5,
  sábado: 6,
};

export function businessWeekdayIndex(iso: string): number {
  return WEEKDAY_INDEX[WEEKDAY.format(new Date(iso))] ?? 0;
}

/**
 * Etiqueta corta de eje: "14 oct".
 *
 * El dia viene como `YYYY-MM-DD` (ya en zona del negocio); se ancla al mediodia
 * de Bogota (UTC-5 fijo, sin horario de verano) para que el formateo no lo corra
 * un dia en un dispositivo con otra zona.
 */
export function dayLabel(dayIso: string): string {
  return DATE_SHORT.format(new Date(`${dayIso}T12:00:00-05:00`));
}

/** Nombre del dia de la semana, capitalizado. */
export function weekday(iso: string): string {
  const label = WEEKDAY.format(new Date(iso));
  return label.charAt(0).toUpperCase() + label.slice(1);
}