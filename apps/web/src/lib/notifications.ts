/**
 * Notificaciones push (Firebase Cloud Messaging) y permiso del navegador.
 *
 * Todo es opcional: sin variables `VITE_FIREBASE_*` la app funciona igual y
 * `isPushConfigured()` devuelve `false`, de modo que la UI no ofrece activar
 * notificaciones. En la app nativa (Capacitor) el Web Push no aplica; ahi se
 * usaria `@capacitor/push-notifications` en un paso posterior.
 */

import { isNativePlatform } from '@/lib/updates';
import { requireSupabase } from '@/lib/supabase';

export type PushPermission = 'unsupported' | 'default' | 'granted' | 'denied';

interface FirebaseWebConfig {
  apiKey: string;
  authDomain?: string;
  projectId: string;
  storageBucket?: string;
  messagingSenderId?: string;
  appId: string;
}

const TOKEN_KEY = 'cp-push-token';

function firebaseConfig(): FirebaseWebConfig | null {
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

/** Hay configuracion completa de FCM (incluida la clave VAPID). */
export function isPushConfigured(): boolean {
  return firebaseConfig() !== null;
}

export function notificationsSupported(): boolean {
  if (typeof window === 'undefined') return false;
  if (isNativePlatform()) return false;
  return (
    'Notification' in window &&
    'serviceWorker' in navigator &&
    typeof (window as unknown as { PushManager?: unknown }).PushManager !== 'undefined'
  );
}

export function pushPermission(): PushPermission {
  if (!notificationsSupported()) return 'unsupported';
  return Notification.permission as PushPermission;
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

/**
 * Pide permiso al usuario y devuelve el token FCM. `null` si no hay soporte,
 * configuracion o si el usuario rechaza.
 */
export async function obtainPushToken(): Promise<string | null> {
  if (!notificationsSupported()) return null;
  const config = firebaseConfig();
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

  messaging.onMessage(messaging.getMessaging(app), (payload) => {
    const title = payload.notification?.title ?? 'Cars Parking';
    const body = payload.notification?.body ?? '';
    const notice = new Notification(title, { body, icon: '/icon-192.png' });
    notice.onclick = () => {
      window.focus();
      notice.close();
    };
  });

  return token;
}

/** Invalida el token FCM actual y devuelve el que estaba registrado. */
export async function releasePushToken(): Promise<string | null> {
  const previous = storedPushToken();
  const config = firebaseConfig();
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
  if (!isPushConfigured() || notice.userIds.length === 0) return;
  try {
    await requireSupabase().functions.invoke('push-send', { body: notice });
  } catch {
    /* silencioso */
  }
}
