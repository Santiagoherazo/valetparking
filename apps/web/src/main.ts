import { createApp } from 'vue';
import { createPinia } from 'pinia';
import { registerSW } from 'virtual:pwa-register';
import App from './App.vue';
import { router } from './router';
import { useAuthStore } from './stores/auth';
import { useDataStore } from './stores/data';
import { isNativePlatform } from './lib/updates';
import './styles/main.css';

const pinia = createPinia();
const app = createApp(App).use(pinia).use(router);

// Service worker (PWA + Web Push) solo en el navegador. Dentro de la app nativa
// el push va por Capacitor y no queremos que el SW cachee la pagina remota.
if (!isNativePlatform() && 'serviceWorker' in navigator) {
  registerSW({ immediate: true });
}

async function bootstrap(): Promise<void> {
  const auth = useAuthStore();
  await auth.init();
  const data = useDataStore();
  await data.init();
  app.mount('#app');
}

void bootstrap();
