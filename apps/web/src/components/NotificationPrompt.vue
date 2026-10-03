<script setup lang="ts">
/**
 * Invita a activar las notificaciones push dentro de la app nativa.
 *
 * Solo aparece en la app (Capacitor) para personal autenticado. En el navegador
 * no hay push, de modo que `notificationsSupported()` es false y no se muestra.
 * Si el permiso ya estaba concedido, registra el dispositivo en segundo plano.
 */

import { computed, onMounted, ref } from 'vue';
import { useAuthStore } from '@/stores/auth';
import {
  enablePushNotifications,
  isPushConfigured,
  notificationsSupported,
  pushPermission,
  type PushPermission,
} from '@/lib/notifications';

const DISMISS_KEY = 'cp-push-dismissed';

const auth = useAuthStore();
const permission = ref<PushPermission>('unsupported');
const dismissed = ref(false);
const busy = ref(false);
const error = ref<string | null>(null);

const eligible = computed(
  () =>
    auth.requiresAuth &&
    auth.role !== 'CUSTOMER' &&
    isPushConfigured() &&
    notificationsSupported(),
);
const showBanner = computed(
  () => eligible.value && permission.value === 'default' && !dismissed.value,
);

onMounted(async () => {
  try {
    dismissed.value = localStorage.getItem(DISMISS_KEY) === '1';
  } catch {
    /* almacenamiento no disponible */
  }
  if (!eligible.value) return;
  permission.value = await pushPermission();
  const userId = auth.profile?.id;
  if (permission.value === 'granted' && userId) {
    try {
      await enablePushNotifications(userId);
    } catch {
      /* una falla de red no debe interrumpir */
    }
  }
});

async function enable(): Promise<void> {
  const userId = auth.profile?.id;
  if (!userId) return;
  busy.value = true;
  error.value = null;
  try {
    await enablePushNotifications(userId);
    permission.value = await pushPermission();
    if (permission.value === 'granted') dismiss();
    else error.value = 'No se concedio el permiso de notificaciones.';
  } catch (cause) {
    error.value =
      cause instanceof Error ? cause.message : 'No se pudieron activar las notificaciones.';
  } finally {
    busy.value = false;
  }
}

function dismiss(): void {
  dismissed.value = true;
  try {
    localStorage.setItem(DISMISS_KEY, '1');
  } catch {
    /* sin persistencia: se volvera a ofrecer */
  }
}
</script>

<template>
  <div v-if="showBanner" class="push">
    <div class="push__text">
      <strong>Activa las notificaciones</strong>
      <span>Recibe avisos de retiros, entregas y novedades en tiempo real.</span>
      <span v-if="error" class="push__error">{{ error }}</span>
    </div>
    <div class="push__actions">
      <button type="button" class="btn btn--tiny btn--primary" :disabled="busy" @click="enable">
        {{ busy ? 'Activando...' : 'Activar' }}
      </button>
      <button type="button" class="btn btn--tiny" @click="dismiss">Ahora no</button>
    </div>
  </div>
</template>

<style scoped>
.push {
  position: fixed;
  left: 50%;
  bottom: 1rem;
  transform: translateX(-50%);
  z-index: 900;
  display: flex;
  align-items: center;
  gap: 1rem;
  background: var(--surface-3);
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  padding: 0.6rem 0.8rem;
  box-shadow: 0 12px 30px rgba(0, 0, 0, 0.4);
  max-width: min(560px, calc(100% - 2rem));
}

.push__text {
  display: flex;
  flex-direction: column;
  font-size: 0.78rem;
}

.push__text span {
  color: var(--muted);
  font-size: 0.7rem;
}

.push__error {
  color: var(--bad);
}

.push__actions {
  display: flex;
  gap: 0.4rem;
  margin-left: auto;
}
</style>
