/**
 * Cliente Supabase y deteccion de modo de datos.
 *
 * La app funciona en dos modos:
 *  - demo: dataset generado en memoria (sin backend), como hasta ahora.
 *  - live: Supabase real (Auth + Postgres con RLS).
 *
 * El modo live se activa solo cuando hay URL y anon key; `VITE_DEMO_MODE=true`
 * fuerza la demo aunque haya credenciales.
 */

import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const url = (import.meta.env.VITE_SUPABASE_URL ?? '').trim();
const anonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY ?? '').trim();
const forcedDemo = (import.meta.env.VITE_DEMO_MODE ?? '').trim().toLowerCase() === 'true';

export const isSupabaseConfigured = url.length > 0 && anonKey.length > 0;

export const isLiveMode = isSupabaseConfigured && !forcedDemo;

/**
 * Corte de seguridad para peticiones REST/Auth que se quedan colgadas.
 *
 * Es mayor que el `statement_timeout` del servidor (20s en `dataset_load`):
 * asi una consulta legitima larga devuelve su propio error de Postgres en vez
 * de morir por timeout del cliente. Las subidas a Storage quedan fuera: un
 * video puede tardar minutos y cortarlo a los 25s romperia la evidencia.
 */
const REQUEST_TIMEOUT_MS = 25_000;

function isAbortSignal(value: unknown): value is AbortSignal {
  return typeof value === 'object' && value !== null && 'aborted' in value;
}

/** Combina la senal del que llama con la del timeout, sin perder ninguna. */
function mergeSignals(a: AbortSignal | null | undefined, b: AbortSignal): AbortSignal {
  if (!a) return b;
  const anyFn = (
    AbortSignal as unknown as { any?: (signals: AbortSignal[]) => AbortSignal }
  ).any;
  if (typeof anyFn === 'function') return anyFn([a, b]);
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  a.addEventListener('abort', onAbort, { once: true });
  b.addEventListener('abort', onAbort, { once: true });
  return controller.signal;
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

/** `fetch` con timeout para REST/Auth; sin corte para las subidas a Storage. */
function timedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  // Storage: videos grandes. La subida ya reintenta ante fallos transitorios.
  if (requestUrl(input).includes('/storage/v1/')) return fetch(input, init);

  const controller = new AbortController();
  const reason = new DOMException('La petición tardó demasiado', 'TimeoutError');
  const timer = setTimeout(() => controller.abort(reason), REQUEST_TIMEOUT_MS);
  const signal = mergeSignals(isAbortSignal(init?.signal) ? init.signal : undefined, controller.signal);
  return fetch(input, { ...init, signal }).finally(() => clearTimeout(timer));
}

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(url, anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
      global: { fetch: timedFetch },
    })
  : null;

export function requireSupabase(): SupabaseClient {
  if (!supabase) {
    throw new Error(
      'Supabase no esta configurado. Define VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY.',
    );
  }
  return supabase;
}

/** Mensajes en español para los codigos habituales de GoTrue (Auth). */
const AUTH_MESSAGES: Record<string, string> = {
  invalid_credentials: 'Documento o contraseña incorrectos.',
  email_not_confirmed: 'Tu correo electronico aun no ha sido verificado.',
  user_not_found: 'No encontramos una cuenta con esos datos.',
  session_not_found: 'Tu sesion expiro. Vuelve a iniciar sesion.',
  refresh_token_not_found: 'Tu sesion expiro. Vuelve a iniciar sesion.',
  over_request_rate_limit:
    'Demasiados intentos. Espera unos minutos y vuelve a intentarlo.',
  over_email_send_rate_limit:
    'Demasiados intentos. Espera unos minutos y vuelve a intentarlo.',
};

/** Mensaje legible para errores de PostgREST / Auth. */
export function describeError(error: unknown): string {
  if (!error) return 'Error desconocido';
  // Los mensajes de Storage llegan como texto plano y tambien van en ingles.
  if (typeof error === 'string') return describePostgresError(undefined, error) ?? error;
  const e = error as {
    message?: string;
    details?: string;
    hint?: string;
    code?: string;
    status?: number;
  };
  const mapped = e.code ? AUTH_MESSAGES[e.code] : undefined;
  if (mapped) return mapped;
  const message = e.message ?? '';
  const name = (error as { name?: string }).name ?? '';
  if (name === 'TimeoutError' || name === 'AbortError' || /aborted|timed out/i.test(message)) {
    return 'La conexión tardó demasiado o se perdió. Revisa tu red e inténtalo de nuevo.';
  }
  if (e.status === 429 || /rate limit/i.test(message)) {
    return 'Demasiados intentos. Espera unos minutos y vuelve a intentarlo.';
  }
  if (/invalid login credentials/i.test(message)) return 'Documento o contraseña incorrectos.';
  // Errores de Postgres/Storage que llegan en ingles: al usuario solo le
  // importa que puede (o no) hacer a continuacion.
  const friendly = describePostgresError(e.code, message);
  if (friendly) return friendly;
  return [message, e.details, e.hint].filter(Boolean).join(' · ') || 'Error desconocido';
}

/** Codigos de Postgres y mensajes de Storage que se traducen antes de pintarlos. */
const POSTGRES_MESSAGES: Record<string, string> = {
  '23505': 'Ese registro ya existe. Recarga la lista e inténtalo de nuevo.',
  '23503': 'La referencia ya no existe: otro usuario la cambió. Recarga la lista.',
  '23514': 'Los datos no cumplen las reglas de negocio.',
  '42501': 'No tienes permiso para realizar esta acción.',
  '53300': 'El servidor está saturado. Espera unos segundos y vuelve a intentarlo.',
  '57014': 'La operación tardó demasiado. Vuelve a intentarlo.',
  '53400': 'La operación tardó demasiado. Vuelve a intentarlo.',
};

function describePostgresError(code: string | undefined, message: string): string | null {
  // Indice unico parcial: un vehiculo ya tiene una orden abierta.
  if (code === '23505' && /orders_one_open_per_vehicle/.test(message)) {
    return 'Ya existe un registro con esta placa.';
  }
  if (code && POSTGRES_MESSAGES[code]) return POSTGRES_MESSAGES[code];
  const mime = /mime type ([^\s]+) is not supported/i.exec(message)?.[1];
  if (mime) {
    return `Formato no admitido (${mime}). Usa MP4, MOV, 3GP o WEBM para video y JPG, PNG o HEIC para foto.`;
  }
  if (/exceeded the maximum allowed size/i.test(message)) {
    return 'El archivo supera el tamaño máximo permitido. Graba un video más corto o baja la calidad de la cámara.';
  }
  if (/row-level security/i.test(message)) {
    return 'No tienes permiso para realizar esta acción.';
  }
  if (/statement timeout|canceling statement/i.test(message)) {
    return 'La operación tardó demasiado. Vuelve a intentarlo.';
  }
  return null;
}
