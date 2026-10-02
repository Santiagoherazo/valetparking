import { createApp } from 'vue';
import { createPinia } from 'pinia';
import App from './App.vue';
import { router } from './router';
import { useAuthStore } from './stores/auth';
import { useDataStore } from './stores/data';
import './styles/main.css';

const pinia = createPinia();
const app = createApp(App).use(pinia).use(router);

async function bootstrap(): Promise<void> {
  const auth = useAuthStore();
  await auth.init();
  const data = useDataStore();
  await data.init();
  app.mount('#app');
}

void bootstrap();
