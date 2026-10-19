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

/**
 * Canal de Android (8+) para los avisos operativos. Sin un canal propio FCM usa
 * uno generico de importancia baja ("Miscelaneos"): la notificacion llega sin
 * sonido ni aviso emergente. El mismo id viaja en `push-send` (channel_id) y en
 * el AndroidManifest (default_notification_channel_id).
 */
export const NATIVE_CHANNEL_ID = 'valet_alerts';

/** Eventos de ventana que la UI escucha (la capa de push no conoce el router). */
export const PUSH_RECEIVED_EVENT = 'vp:push-received';
export const PUSH_OPEN_EVENT = 'vp:push-open';

export interface PushEventDetail {
  title: string;
  body: string;
  url: string;
}

function platform(): string {
  const cap = (window as unknown as { Capacitor?: { getPlatform?: () => string } }).Capacitor;
  return cap?.getPlatform?.() ?? 'android';
}

type PushPlugin = typeof import('@capacitor/push-notifications')['PushNotifications'];

/**
 * Capacitor expone cada plugin como un Proxy que responde a CUALQUIER
 * propiedad, incluida `then`. Devolver ese Proxy desde una funcion `async`
 * hace que el motor de promesas lo trate como "thenable" e intente invocar el
 * metodo nativo `then` (que no existe): "PushNotifications.then() is not
 * implemented on android". Envolviendolo en un objeto plano evitamos ese
 * chequeo.
 */
async function nativePlugin(): Promise<{ plugin: PushPlugin }> {
  const mod = await import('@capacitor/push-notifications');
  return { plugin: mod.PushNotifications };
}

let listenersPromise: Promise<void> | null = null;
let listenerUserId: string | null = null;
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

function detailOf(notification: {
  title?: string;
  body?: string;
  data?: Record<string, unknown>;
}): PushEventDetail {
  const url = notification.data?.url;
  return {
    title: notification.title ?? (notification.data?.title as string | undefined) ?? 'ValetParking',
    body: notification.body ?? (notification.data?.body as string | undefined) ?? '',
    // Solo rutas internas: `startsWith('/')` dejaba pasar `//evil.com` (host externo).
    url: typeof url === 'string' && /^\/(?![/\\])/.test(url) ? url : '/',
  };
}

/**
 * Registra los listeners una sola vez. El `userId` va en una variable de modulo
 * (no capturado en el cierre): si entra otro usuario en el mismo telefono el
 * token se asocia al usuario actual, no al de la primera sesion.
 *
 * Si la preparacion falla (plugin ausente, etc.) se descarta la promesa para que
 * el siguiente intento vuelva a probar en vez de quedar bloqueado para siempre.
 */
async function ensureListeners(userId: string): Promise<void> {
  listenerUserId = userId;
  if (!listenersPromise) {
    listenersPromise = (async () => {
      const { plugin: push } = await nativePlugin();
      await push.addListener('registration', (token) => {
        storePushToken(token.value);
        if (listenerUserId) {
          void registerPushToken(listenerUserId, token.value, platform(), null).catch((cause) =>
            console.warn('[push] no se pudo guardar el token', cause),
          );
        }
        settle(token.value);
      });
      await push.addListener('registrationError', (error) => {
        console.warn('[push] error de registro', error);
        nativeError = error?.error ?? 'error desconocido';
        settle(null);
      });
      // Con la app abierta Android NO muestra la notificacion del sistema: la UI
      // la pinta como aviso interno.
      await push.addListener('pushNotificationReceived', (notification) => {
        window.dispatchEvent(new CustomEvent(PUSH_RECEIVED_EVENT, { detail: detailOf(notification) }));
      });
      // Tocar la notificacion del sistema abre la app en la pantalla indicada.
      await push.addListener('pushNotificationActionPerformed', (action) => {
        window.dispatchEvent(
          new CustomEvent(PUSH_OPEN_EVENT, { detail: detailOf(action.notification) }),
        );
      });
    })().catch((cause) => {
      listenersPromise = null;
      throw cause;
    });
  }
  await listenersPromise;
}

async function ensureNativeChannel(push: PushPlugin): Promise<void> {
  if (platform() !== 'android') return;
  try {
    await push.createChannel({
      id: NATIVE_CHANNEL_ID,
      name: 'Avisos de operación',
      description: 'Retiros, entregas y novedades en tiempo real',
      importance: 5, // alta: sonido y aviso emergente
      visibility: 1,
      vibration: true,
    });
  } catch (cause) {
    console.warn('[push] no se pudo crear el canal', cause);
  }
}

function mapNativePermission(receive: string): PushPermission {
  if (receive === 'granted') return 'granted';
  if (receive === 'denied') return 'denied';
  return 'default';
}

async function nativePermission(): Promise<PushPermission> {
  try {
    const { plugin: push } = await nativePlugin();
    const status = await push.checkPermissions();
    return mapNativePermission(status.receive);
  } catch {
    return 'unsupported';
  }
}

/**
 * Muestra el dialogo del sistema (Android 13+/iOS) si el permiso esta sin
 * decidir. No necesita sesion, asi que se puede pedir nada mas abrir la app.
 * Devuelve el estado final.
 */
export async function requestNativeNotificationPermission(): Promise<PushPermission> {
  if (!isNative()) return 'unsupported';
  try {
    const { plugin: push } = await nativePlugin();
    let status = await push.checkPermissions();
    if (status.receive === 'prompt' || status.receive === 'prompt-with-rationale') {
      status = await push.requestPermissions();
    }
    return mapNativePermission(status.receive);
  } catch (cause) {
    console.warn('[push] no se pudo pedir el permiso', cause);
    return 'unsupported';
  }
}

const REGISTER_ATTEMPTS = 2;
const REGISTER_RETRY_DELAY_MS = 1500;
const REGISTER_TIMEOUT_MS = 8000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Errores que reintentar no arregla: la app esta mal configurada. */
function isConfigurationError(raw: string | null): boolean {
  return /firebaseapp|google-services|not initialized|default firebase|invalid_sender|missing_instanceid/i.test(
    raw ?? '',
  );
}

async function awaitNativeToken(push: PushPlugin): Promise<string | null> {
  nativeError = null;
  const token = new Promise<string | null>((resolve) => {
    pendingResolve = resolve;
    pendingTimer = setTimeout(() => settle(null), REGISTER_TIMEOUT_MS);
  });
  try {
    await push.register();
  } catch (cause) {
    // Sin google-services.json el plugin falla al registrar: se corta ya en vez
    // de esperar el tiempo limite completo.
    nativeError = cause instanceof Error ? cause.message : String(cause);
    settle(null);
  }
  return token;
}

function nativeRegistrationMessage(raw: string | null): string {
  if (isConfigurationError(raw)) {
    return 'Las notificaciones no están configuradas en esta versión de la app (falta Firebase). Avisa al administrador.';
  }
  const detail = raw ? ` (${raw})` : '';
  return `No se pudo registrar este teléfono para notificaciones${detail}. Revisa que tenga Google Play Services y conexión a internet, y vuelve a intentarlo.`;
}

/**
 * Pide el permiso (si falta) y registra el dispositivo en FCM. Devuelve el token
 * o `null` si el permiso no esta concedido; lanza con un mensaje legible si el
 * registro falla.
 */
async function enableNative(userId: string): Promise<string | null> {
  const permission = await requestNativeNotificationPermission();
  if (permission !== 'granted') return null;

  const { plugin: push } = await nativePlugin();
  await ensureListeners(userId);
  await ensureNativeChannel(push);

  // El registro de FCM puede fallar de forma transitoria (red, Google
  // momentaneamente inalcanzable): se reintenta, salvo que sea un error de
  // configuracion, que no se arregla esperando.
  let lastError: string | null = null;
  for (let attempt = 0; attempt < REGISTER_ATTEMPTS; attempt++) {
    const token = await awaitNativeToken(push);
    if (token) return token;
    lastError = nativeError;
    if (isConfigurationError(lastError)) break;
    if (attempt < REGISTER_ATTEMPTS - 1) await sleep(REGISTER_RETRY_DELAY_MS);
  }
  throw new Error(nativeRegistrationMessage(lastError));
}

async function releaseNative(): Promise<string | null> {
  const previous = storedPushToken();
  storePushToken(null);
  settle(null);
  listenerUserId = null;
  try {
    const { plugin: push } = await nativePlugin();
    await push.unregister();
    await push.removeAllListeners();
  } catch {
    /* sin listeners que quitar */
  }
  listenersPromise = null;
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
  /** Destinatarios explicitos. */
  userIds?: string[];
  /**
   * Destinatarios por rol (los resuelve la Edge Function en el servidor). Es la
   * via para los roles sin `users.view` (KEY, VALET), que no pueden listar a sus
   * compañeros de sede.
   */
  toRoles?: string[];
  /** Acota `toRoles` a una sede. */
  branchId?: string | null;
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
  if ((notice.userIds?.length ?? 0) === 0 && (notice.toRoles?.length ?? 0) === 0) return;
  try {
    await requireSupabase().functions.invoke('push-send', { body: notice });
  } catch {
    /* silencioso */
  }
}
