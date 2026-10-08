/**
 * Notificaciones push para las tres plataformas.
 *
 *   * App nativa (Android/iOS, Capacitor): Firebase Cloud Messaging via
 *     `@capacitor/push-notifications`. Requiere `google-services.json` (Android)
 *     o `GoogleService-Info.plist` (iOS).
 *   * Navegador (web/iOS Safari): Web Push via Firebase JS + service worker.
 *
 * Preferencia: si corremos dentro de la app nativa se usa SIEMPRE el modo
 * nativo; el Web Push queda deshabilitado. En el navegador se usa Web Push.
 */

import { isNativePlatform } from '@/lib/updates';
import { requireSupabase } from '@/lib/supabase';
import { registerPushToken } from '@/core/operations';

export type PushPermission = 'unsupported' | 'default' | 'granted' | 'denied';

const TOKEN_KEY = 'cp-push-token';

interface FirebaseWebConfig {
  apiKey: string;
  authDomain?: string;
  projectId: string;
  storageBucket?: string;
  messagingSenderId?: string;
  appId: string;
}

function webConfig(): FirebaseWebConfig | null {
  const apiKey = import.meta.env.VITE_FIREBASE_API_KEY;
  const projectId = import.meta.env.VITE_FIREBASE_PROJECT_ID;
  const appId = import.meta.env.VITE_FIREBASE_APP_ID;
  const vapidKey = import.meta.env.VITE_FIREBASE_VAPID_KEY;
  if (!apiKey || !projectId || !appId || !vapidKey) return null;
  return {
    apiKey,
    projectId,
    appId,
    authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
    storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
    messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  };
}

/** Corre dentro de la app nativa (Capacitor). */
export function isNative(): boolean {
  return isNativePlatform();
}

function webPushSupported(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    'Notification' in window &&
    'serviceWorker' in navigator &&
    typeof (window as unknown as { PushManager?: unknown }).PushManager !== 'undefined'
  );
}

export function notificationsSupported(): boolean {
  return isNative() || webPushSupported();
}

/** Hay algun modo de push disponible/ configurado. */
export function isPushConfigured(): boolean {
  return isNative() || webConfig() !== null;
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

/* ------------------------------- Nativo ---------------------------------- */

function platform(): string {
  const cap = (window as unknown as { Capacitor?: { getPlatform?: () => string } }).Capacitor;
  return cap?.getPlatform?.() ?? 'android';
}

type PushPlugin = typeof import('@capacitor/push-notifications')['PushNotifications'];

async function nativePlugin(): Promise<PushPlugin> {
  const mod = await import('@capacitor/push-notifications');
  return mod.PushNotifications;
}

let listenersReady = false;
let pendingResolve: ((token: string | null) => void) | null = null;
let pendingTimer: ReturnType<typeof setTimeout> | null = null;
let nativeError: string | null = null;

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
  const push = await nativePlugin();
  await push.addListener('registration', (token) => {
    storePushToken(token.value);
    void registerPushToken(userId, token.value, platform(), null).catch(() => undefined);
    settle(token.value);
  });
  await push.addListener('registrationError', (error) => {
    console.warn('[push] error de registro', error);
    nativeError = error?.error ?? null;
    settle(null);
  });
}

async function nativePermission(): Promise<PushPermission> {
  try {
    const push = await nativePlugin();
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

const REGISTER_ATTEMPTS = 3;
const REGISTER_RETRY_DELAY_MS = 1500;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function awaitNativeToken(push: PushPlugin): Promise<string | null> {
  nativeError = null;
  const token = new Promise<string | null>((resolve) => {
    pendingResolve = resolve;
    pendingTimer = setTimeout(() => settle(null), 8000);
  });
  await push.register();
  return token;
}

function nativeRegistrationMessage(raw: string | null): string {
  const reason = (raw ?? '').toLowerCase();
  if (reason) {
    return `No se pudo registrar este teléfono para notificaciones. ${raw} Revisa que el teléfono tenga Google Play Services y conexión a internet, y vuelve a intentarlo.`;
  }
  return 'No se pudo registrar este teléfono para notificaciones. Revisa la conexión e inténtalo de nuevo.';
}

async function enableNative(userId: string): Promise<string | null> {
  const push = await nativePlugin();
  let status = await push.checkPermissions();
  if (status.receive === 'prompt' || status.receive === 'prompt-with-rationale') {
    status = await push.requestPermissions();
  }
  if (status.receive !== 'granted') return null;

  await ensureListeners(userId);
  // El registro de FCM puede fallar de forma transitoria (red, Google
  // momentaneamente inalcanzable): un solo intento dejaba el push "roto" hasta
  // que el usuario pulsara de nuevo. Se reintenta antes de rendirse.
  let lastError: string | null = null;
  for (let attempt = 0; attempt < REGISTER_ATTEMPTS; attempt++) {
    const token = await awaitNativeToken(push);
    if (token) return token;
    lastError = nativeError;
    if (attempt < REGISTER_ATTEMPTS - 1) await sleep(REGISTER_RETRY_DELAY_MS);
  }
  throw new Error(nativeRegistrationMessage(lastError));
}

async function releaseNative(): Promise<string | null> {
  const previous = storedPushToken();
  storePushToken(null);
  settle(null);
  try {
    const push = await nativePlugin();
    await push.unregister();
    await push.removeAllListeners();
  } catch {
    /* sin listeners que quitar */
  }
  listenersReady = false;
  return previous;
}

/* -------------------------------- Web ------------------------------------ */

function notificationFor(payload: {
  notification?: { title?: string; body?: string };
  data?: Record<string, string>;
}): void {
  const title = payload.notification?.title ?? payload.data?.title ?? 'ValetParking';
  const body = payload.notification?.body ?? payload.data?.body ?? '';
  const notice = new Notification(title, { body, icon: '/icon-192.png' });
  notice.onclick = () => {
    window.focus();
    notice.close();
  };
}

async function enableWeb(userId: string): Promise<string | null> {
  if (!webPushSupported()) return null;
  const config = webConfig();
  if (!config) return null;

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return null;

  const [{ initializeApp, getApps }, messaging] = await Promise.all([
    import('firebase/app'),
    import('firebase/messaging'),
  ]);
  if (!(await messaging.isSupported())) return null;

  const app = getApps()[0] ?? initializeApp(config);
  const registration = await navigator.serviceWorker.ready;
  const token = await messaging.getToken(messaging.getMessaging(app), {
    vapidKey: import.meta.env.VITE_FIREBASE_VAPID_KEY,
    serviceWorkerRegistration: registration,
  });
  storePushToken(token);
  void registerPushToken(userId, token, 'web', navigator.userAgent).catch(() => undefined);
  messaging.onMessage(messaging.getMessaging(app), notificationFor);
  return token;
}

async function releaseWeb(): Promise<string | null> {
  const previous = storedPushToken();
  const config = webConfig();
  if (config) {
    try {
      const [{ initializeApp, getApps }, messaging] = await Promise.all([
        import('firebase/app'),
        import('firebase/messaging'),
      ]);
      const app = getApps()[0] ?? initializeApp(config);
      await messaging.deleteToken(messaging.getMessaging(app));
    } catch {
      /* el token local se limpia igual */
    }
  }
  storePushToken(null);
  return previous;
}

/* ------------------------------ API comun -------------------------------- */

export async function pushPermission(): Promise<PushPermission> {
  if (isNative()) return nativePermission();
  if (!webPushSupported()) return 'unsupported';
  return Notification.permission as PushPermission;
}

/** Pide permiso y registra el dispositivo; devuelve el token o null. */
export async function enablePushNotifications(userId: string): Promise<string | null> {
  if (!notificationsSupported()) return null;
  return isNative() ? enableNative(userId) : enableWeb(userId);
}

/** Desregistra el dispositivo y devuelve el token que estaba guardado. */
export async function releasePushToken(): Promise<string | null> {
  return isNative() ? releaseNative() : releaseWeb();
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
