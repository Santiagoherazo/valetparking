/**
 * Validacion de formularios.
 *
 * Antes cada formulario inventaba lo suyo y la mayoria terminaba en un
 * `if (!campo) return;` sin mensaje: el usuario pulsaba Guardar y no pasaba
 * nada. Aqui todas las reglas producen texto, y `validate` lo junta para que
 * la vista pueda decir exactamente que falta.
 *
 * No hay libreria de validacion en el repo a proposito: esto es deliberadamente
 * chico y sin dependencias.
 */

/** Una comprobacion sobre un campo. `key` es la que la vista usa para marcarlo. */
export interface Check {
  /** Clave del campo en la vista (p.ej. `plate`). */
  key: string;
  /** Nombre visible del campo, para escribir el mensaje (p.ej. `Placa`). */
  label: string;
  /** `false` es que no pasa. */
  ok: boolean;
  /** Si es un campo obligatorio, sus fallos se agrupan en un solo mensaje. */
  required: boolean;
  /** Mensaje propio. Solo hace falta en las reglas que no son de presencia. */
  message?: string;
}

export interface ValidationResult {
  ok: boolean;
  /** Claves de los campos que fallaron, en el orden en que se pasaron. */
  keys: string[];
  /** Mensaje listo para el banner, o `null` si todo esta bien. */
  message: string | null;
}

/** `''`, `'   '`, `null` y `undefined` cuentan como ausente. */
function isBlank(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim().length === 0;
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

/** Junta con comas y 'y' al final: `A`, `A y B`, `A, B y C`. */
function list(values: string[]): string {
  if (values.length === 1) return values[0] ?? '';
  const head = values.slice(0, -1).join(', ');
  const tail = values[values.length - 1] ?? '';
  return `${head} y ${tail}`;
}

/**
 * Campo obligatorio.
 *
 * El mensaje es `Falta: X` / `Faltan: X, Y` porque evita elegir entre
 * 'el' y 'la': ni el validador ni quien escribe la regla saben el genero.
 */
export function required(key: string, label: string, value: unknown): Check {
  return { key, label, ok: !isBlank(value), required: true };
}

/** Obligatorio y ademas numerico mayor que cero. */
export function requiredPositive(key: string, label: string, value: unknown): Check {
  const num = typeof value === 'number' ? value : Number(value);
  const ok = !isBlank(value) && Number.isFinite(num) && num > 0;
  return {
    key,
    label,
    ok,
    required: false,
    message: `${label} debe ser mayor a 0.`,
  };
}

/** Longitud minima de texto (solo se aplica si el campo no esta vacio). */
export function minLength(key: string, label: string, value: unknown, min: number): Check {
  if (isBlank(value)) return { key, label, ok: true, required: false };
  const len = typeof value === 'string' ? value.trim().length : String(value).length;
  return {
    key,
    label,
    ok: len >= min,
    required: false,
    message: `${label} necesita al menos ${min} caracteres.`,
  };
}

/** Valor numerico minimo. */
export function minValue(key: string, label: string, value: unknown, min: number): Check {
  if (isBlank(value)) return { key, label, ok: true, required: false };
  const num = typeof value === 'number' ? value : Number(value);
  return {
    key,
    label,
    ok: Number.isFinite(num) && num >= min,
    required: false,
    message: `${label} no puede ser menor que ${min}.`,
  };
}

/** Valor numerico maximo. */
export function maxValue(key: string, label: string, value: unknown, max: number): Check {
  if (isBlank(value)) return { key, label, ok: true, required: false };
  const num = typeof value === 'number' ? value : Number(value);
  return {
    key,
    label,
    ok: Number.isFinite(num) && num <= max,
    required: false,
    message: `${label} no puede ser mayor que ${max}.`,
  };
}

/** Que cumpla una expresion regular. */
export function matches(key: string, label: string, value: unknown, pattern: RegExp): Check {
  if (isBlank(value)) return { key, label, ok: true, required: false };
  return {
    key,
    label,
    ok: pattern.test(String(value).trim()),
    required: false,
    message: `${label} tiene un formato invalido.`,
  };
}

/** Regla propia: la vista decide la condicion y el texto. */
export function rule(key: string, label: string, ok: boolean, message: string): Check {
  return { key, label, ok, required: false, message };
}

/**
 * Corre todas las comprobaciones y arma el mensaje.
 *
 * Los obligatorios se agrupan (`Faltan: Nombre, Celular`); las demas reglas se
 * suman una por una, porque cada una explica un problema distinto.
 */
export function validate(checks: Check[]): ValidationResult {
  const keys: string[] = [];
  const missing: string[] = [];
  const messages: string[] = [];

  for (const check of checks) {
    if (check.ok) continue;
    keys.push(check.key);
    if (check.required) {
      missing.push(check.label);
    } else if (check.message) {
      messages.push(check.message);
    } else {
      messages.push(`Revisa ${check.label}.`);
    }
  }

  if (keys.length === 0) return { ok: true, keys, message: null };

  const parts: string[] = [];
  if (missing.length > 0) {
    parts.push(`${missing.length > 1 ? 'Faltan' : 'Falta'}: ${list(missing)}.`);
  }
  parts.push(...messages);

  return { ok: false, keys, message: parts.join(' ') };
}
