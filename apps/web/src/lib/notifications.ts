/**
 * Notificaciones push de la app nativa (Android/iOS) via Capacitor + Firebase.
 *
 * Fuera de la app (navegador) no hay push: `notificationsSupported()` devuelve
 * `false` y el resto es no-op. La app Android necesita
 * `android/app/google-services.json` para que Firebase Cloud Messaging funcione.
 */

import { isNativePlatform } from '@/lib/updates';
import { requireSupabase } from '@/lib/supabase';
import { registerPushToken } from '@/core/operations';

export type PushPermission = 'unsupported' | 'default' | 'granted' | 'denied';

const TOKEN_KEY = 'cp-push-token';

export function notificationsSupported(): boolean {
  return isNativePlatform();
}

/** En la app nativa el push esta disponible (FCM via google-services.json). */
export function isPushConfigured(): boolean {
  return isNativePlatform();
}

export function storedPushToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function storePushToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* almacenamiento no disponible */
  }
}

function platform(): string {
  const cap = (window as unknown as { Capacitor?: { getPlatform?: () => string } }).Capacitor;
  return cap?.getPlatform?.() ?? 'android';
}

type PushPlugin = typeof import('@capacitor/push-notifications')['PushNotifications'];

async function plugin(): Promise<PushPlugin> {
  const mod = await import('@capacitor/push-notifications');
  return mod.PushNotifications;
}

let listenersReady = false;
let pendingResolve: ((token: string | null) => void) | null = null;
let pendingTimer: ReturnType<typeof setTimeout> | null = null;

function settle(token: string | null): void {
  if (pendingTimer) {
    clearTimeout(pendingTimer);
    pendingTimer = null;
  }
  const resolve = pendingResolve;
  pendingResolve = null;
  resolve?.(token);
}

async function ensureListeners(userId: string): Promise<void> {
  if (listenersReady) return;
  listenersReady = true;
  const push = await plugin();
  await push.addListener('registration', (token) => {
    storePushToken(token.value);
    void registerPushToken(userId, token.value, platform(), null).catch(() => undefined);
    settle(token.value);
  });
  await push.addListener('registrationError', (error) => {
    console.warn('[push] error de registro', error);
    settle(null);
  });
}

export async function pushPermission(): Promise<PushPermission> {
  if (!notificationsSupported()) return 'unsupported';
  try {
    const push = await plugin();
    const status = await push.checkPermissions();
    return status.receive === 'granted'
      ? 'granted'
      : status.receive === 'denied'
        ? 'denied'
        : 'default';
  } catch {
    return 'unsupported';
  }
}

/**
 * Pide permiso (si hace falta), registra el dispositivo en FCM y guarda el
 * token. Devuelve el token si se obtuvo; `null` en caso contrario.
 */
export async function enablePushNotifications(userId: string): Promise<string | null> {
  if (!notificationsSupported()) return null;
  const push = await plugin();

  let status = await push.checkPermissions();
  if (status.receive === 'prompt' || status.receive === 'prompt-with-rationale') {
    status = await push.requestPermissions();
  }
  if (status.receive !== 'granted') return null;

  await ensureListeners(userId);

  const token = new Promise<string | null>((resolve) => {
    pendingResolve = resolve;
    pendingTimer = setTimeout(() => settle(null), 8000);
  });
  await push.register();
  return token;
}

/** Desregistra el dispositivo y devuelve el token que estaba guardado. */
export async function releasePushToken(): Promise<string | null> {
  const previous = storedPushToken();
  storePushToken(null);
  settle(null);
  if (notificationsSupported()) {
    try {
      const push = await plugin();
      await push.unregister();
      await push.removeAllListeners();
    } catch {
      /* sin listeners que quitar */
    }
  }
  listenersReady = false;
  return previous;
}

export interface PushNotice {
  userIds: string[];
  title: string;
  body: string;
  url?: string;
  data?: Record<string, string>;
}

/**
 * Pide a la Edge Function `push-send` que notifique a los usuarios indicados.
 * Best-effort: una falla no debe romper el flujo que la invoca.
 */
export async function notifyPush(notice: PushNotice): Promise<void> {
  if (notice.userIds.length === 0) return;
  try {
    await requireSupabase().functions.invoke('push-send', { body: notice });
  } catch {
    /* silencioso */
  }
}
