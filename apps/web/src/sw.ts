/// <reference lib="webworker" />
// @ts-nocheck
/**
 * Service worker de la PWA (solo web; la app nativa no lo registra).
 *
 *   * Precarga el shell (workbox) para que la app abra offline.
 *   * Inicializa Firebase Cloud Messaging (si hay configuracion) para mostrar
 *     notificaciones push en segundo plano.
 */

import { precacheAndRoute } from 'workbox-precaching';
import { initializeApp } from 'firebase/app';
import { getMessaging, onBackgroundMessage } from 'firebase/messaging/sw';

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: unknown };

precacheAndRoute(self.__WB_MANIFEST as never);

/** Solo rutas internas: `//evil.com`, `/\evil.com` y esquemas abren sitios externos. */
function internalUrl(raw: unknown): string {
  return typeof raw === 'string' && /^\/(?![/\\])/.test(raw) ? raw : '/';
}

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    self.clients.claim().then(() => {
      // Avisar a las pestanas abiertas que recarguen: asi un deploy nuevo
      // se ve de inmediato sin esperar a que el usuario cierre y reabra.
      // main.ts escucha este mensaje y recarga una sola vez.
      return self.clients
        .matchAll({ type: 'window' })
        .then((list) => list.forEach((c) => c.postMessage({ type: 'SW_ACTIVATED' })));
    }),
  );
});

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

if (firebaseConfig.apiKey && firebaseConfig.projectId && firebaseConfig.appId) {
  try {
    const app = initializeApp(firebaseConfig);
    const messaging = getMessaging(app);
    onBackgroundMessage(messaging, (payload) => {
      const data = payload.data ?? {};
      const title = payload.notification?.title ?? data.title ?? 'ValetParking';
      const body = payload.notification?.body ?? data.body ?? '';
      self.registration.showNotification(title, {
        body,
        icon: '/icon-192.png',
        badge: '/icon-192.png',
        data: { url: internalUrl(data.url) },
      });
    });
  } catch {
    // Sin Firebase configurado el SW solo precachea.
  }
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = internalUrl(event.notification.data && event.notification.data.url);
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      // Si ya hay una ventana abierta, enfocarla Y navegar al aviso: antes solo
      // se enfocaba y el usuario no llegaba a la pantalla de la notificacion.
      const client = list.find((c) => 'focus' in c);
      if (client) {
        return client.focus().then(() => ('navigate' in client ? client.navigate(url) : undefined));
      }
      return self.clients.openWindow(url);
    }),
  );
});
