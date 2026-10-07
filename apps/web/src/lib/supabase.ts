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
  if (typeof error === 'string') return error;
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
  return [message, e.details, e.hint].filter(Boolean).join(' · ') || 'Error desconocido';
}
