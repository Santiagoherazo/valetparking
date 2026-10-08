import { createApp } from 'vue';
import { createPinia } from 'pinia';
import { registerSW } from 'virtual:pwa-register';
import App from './App.vue';
import { router } from './router';
import { useAuthStore } from './stores/auth';
import { useDataStore } from './stores/data';
import { startAutoRefresh } from './lib/live-refresh';
import { isNativePlatform } from './lib/updates';
import './styles/main.css';

const pinia = createPinia();
const app = createApp(App).use(pinia).use(router);

// Service worker (PWA + Web Push) solo en el navegador. Dentro de la app nativa
// el push va por Capacitor y no queremos que el SW cachee la pagina remota.
if (!isNativePlatform() && 'serviceWorker' in navigator) {
  registerSW({ immediate: true });
}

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
  if (auth.isAuthenticated) void data.init();
})();

