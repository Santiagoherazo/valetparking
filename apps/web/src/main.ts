import { createApp } from 'vue';
import { createPinia } from 'pinia';
import { registerSW } from 'virtual:pwa-register';
import App from './App.vue';
import { router } from './router';
import { useAuthStore } from './stores/auth';
import { useDataStore } from './stores/data';
import { startAutoRefresh } from './lib/live-refresh';
import { isNativePlatform } from './lib/updates';
import { ensureCork, flushQueue } from './lib/offline';
import { markOffline, markOnline } from './lib/offline/connectivity';
import { hydrateSnapshot } from './lib/offline/cache';
import { listPending } from './lib/offline/queue';
import { initTheme } from './lib/theme';
import { logAuditEvent } from './core/operations';
import '@fontsource-variable/plus-jakarta-sans/wght.css';
import './styles/main.css';

// Tema antes de montar: las vistas y graficas ya nacen con los colores correctos.
initTheme();

const pinia = createPinia();
const app = createApp(App).use(pinia).use(router);

// Global error handler + audit
app.config.errorHandler = (err, _vm, info) => {
  const msg = err instanceof Error ? err.message : String(err);
  void logAuditEvent({
    action: 'app.error',
    kind: 'process',
    status: 'error',
    module: 'system',
    message: msg.slice(0, 500),
    detail: { info, stack: err instanceof Error ? err.stack?.slice(0, 800) : undefined },
    source: 'web',
  }).catch(() => undefined);
  console.error('[app.error]', err, info);
};

window.addEventListener('unhandledrejection', (event) => {
  const err = event.reason;
  const msg = err instanceof Error ? err.message : String(err);
  void logAuditEvent({
    action: 'app.unhandledrejection',
    kind: 'process',
    status: 'error',
    module: 'system',
    message: msg.slice(0, 500),
    detail: { stack: err instanceof Error ? err.stack?.slice(0, 800) : undefined },
    source: 'web',
  }).catch(() => undefined);
  console.error('[unhandledrejection]', err);
});

// Service worker (PWA + Web Push) solo en el navegador. Dentro de la app nativa
// el push va por Capacitor y no queremos que el SW cachee la pagina remota.
if (!isNativePlatform() && 'serviceWorker' in navigator) {
  registerSW({ immediate: true });
}

// El estado offline arranca con lo que reporta el navegador; los fallos reales
// de cada peticion lo corrigen despues (la red puede estar caida sin que el
// navegador lo sepa, y viceversa).
if (!navigator.onLine) markOffline();

// Al volver la conexion: se rellena el cork de numeracion y se vacia el outbox.
// El flush se lanza tambien por intervalo por si el evento `online` no llega
// (red inestable que no corta la interfaz).
window.addEventListener('online', () => {
  markOnline();
  // Solo quien crea órdenes reserva numeración: VALET/KEY no tienen
  // `orders.create` y la RPC les respondería 403.
  if (useAuthStore().canCreateOrders) void ensureCork();
  void flushQueue();
});
window.addEventListener('offline', markOffline);
setInterval(() => {
  void flushQueue();
}, 30_000);

// Se monta antes de tocar la red. `auth.init()` y `data.init()` tardan varios
// segundos contra Supabase (17 tablas) y esperar antes del mount dejaba la
// pantalla completamente en blanco, sin indicador de que faltaba algo. Montar
// primero muestra el shell y el esqueleto de carga enseguida.
//
// El guardia de `router/index.ts` espera a `auth.init()` cuando `auth.ready` es
// falso, asi que la redireccion a /login no depende de este arranque en
// segundo plano: el router se encarga.
app.mount('#app');

void (async () => {
  const auth = useAuthStore();
  const data = useDataStore();
  await auth.init();
  // El refresco se acopla al ciclo de sesion por dentro: arrancar aqui y que
  // el decide cuando hay sesion y cuando se cierra. Un evento de Realtime
  // recarga al momento; el sondeo de fondo solo recarga si la huella cambio.
  startAutoRefresh(
    () => data.checkForChanges(),
    () => void data.reload({ freshAfter: true }),
    () => void data.reload(),
  );
  // Sin sesion esta misma llamada se hace con token anonimo y muere en RLS:
  // la carga arranca al entrar con sesion (la dispara `sync` al cambiar de
  // estado), no antes de saber quien entra.
  if (auth.isAuthenticated) {
    // Arranque en frio sin red: hidratar el snapshot de una vez en lugar de
    // esperar a que la primera peticion falle (evita el esqueleto colgado).
    if (!navigator.onLine) void hydrateSnapshot();
    void data.init();
    // Trabajo heredado de la sesion anterior y cork por si hubo corte: se rellenan
    // apenas hay conexion.
    void listPending();
    if (auth.canCreateOrders) void ensureCork();
    void flushQueue();
  }
})();

