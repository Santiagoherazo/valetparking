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

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(url, anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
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
