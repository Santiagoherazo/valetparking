<script setup lang="ts">
/**
 * Banner de estado offline: avisa que la app sigue operando con datos del
 * ultimo momento conocido y que hay cambios pendientes de sincronizar.
 *
 * La regla de oro: durante un corte la app funciona igual (Etapa 1 + Etapa 2);
 * el banner existe para que el operador sepa que lo que guarda aun no llego al
 * servidor ni se ve en los demas dispositivos.
 */

import { computed } from 'vue';
import { useDataStore } from '@/stores/data';
import { blockedCount, pendingCount } from '@/lib/offline/connectivity';
import { time } from '@/lib/format';

const store = useDataStore();

const since = computed<string>(() => {
  if (store.cachedAt <= 0) return '';
  return ` con datos del ${time(new Date(store.cachedAt).toISOString())}`;
});

const message = computed<string>(() => {
  if (blockedCount.value > 0) {
    return `Sin conexión${since.value}. ${blockedCount.value} cambio${blockedCount.value === 1 ? '' : 's'} no se pudo${blockedCount.value === 1 ? '' : 'n'} sincronizar.`;
  }
  if (pendingCount.value > 0) {
    return `Sin conexión${since.value}. ${pendingCount.value} ${pendingCount.value === 1 ? 'cambio espera' : 'cambios esperan'} subirse.`;
  }
  return `Sin conexión${since.value}.`;
});
</script>

<template>
  <div class="offline-banner" role="status">
    <span class="offline-banner__dot" aria-hidden="true" />
    <span class="offline-banner__text">{{ message }}</span>
  </div>
</template>

<style scoped>
.offline-banner {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  background: var(--warn-soft);
  color: var(--warn);
  padding: 0.6rem 1rem;
  font-size: 0.8rem;
  font-weight: 600;
  border-radius: var(--radius-pill);
  border: 1px solid transparent;
}

:root[data-theme='dark'] .offline-banner {
  border-color: var(--warn-line);
}

.offline-banner__dot {
  width: 8px;
  height: 8px;
  flex: none;
  border-radius: 50%;
  background: var(--warn);
  animation: offline-pulse 1.6s ease-in-out infinite;
}

.offline-banner__text {
  line-height: 1.25;
}

@keyframes offline-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.35;
  }
}
</style>
