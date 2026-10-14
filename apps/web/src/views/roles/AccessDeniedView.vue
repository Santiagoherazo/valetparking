<script setup lang="ts">
/**
 * Fallback para perfiles sin estacion de trabajo (p.ej. sin rol asignado).
 */

import { useAuthStore } from '@/stores/auth';
import Card from '@/components/ui/Card.vue';
import UiButton from '@/components/ui/Button.vue';
import Icon from '@/components/Icon.vue';
import { RouterLink } from 'vue-router';

const auth = useAuthStore();
</script>

<template>
  <section class="denied">
    <Card class="denied__card">
      <div class="denied__content">
        <div class="denied__icon">
          <Icon name="shield" :size="22" />
        </div>
        <h1 class="denied__title">Sin funciones asignadas</h1>
        <p class="denied__text">
          Tu cuenta no tiene un rol operativo configurado. Pide al administrador que te asigne
          uno (VALET, BANCO o KEY).
        </p>
        <p class="denied__who">{{ auth.displayName || 'Sesión' }} · {{ auth.role ?? 'sin rol' }}</p>
        <RouterLink to="/" class="denied__back">
          <UiButton variant="primary" icon="chevron-left">Volver al inicio</UiButton>
        </RouterLink>
      </div>
    </Card>
  </section>
</template>

<style scoped>
.denied {
  display: grid;
  place-items: center;
  padding: 1.5rem 0.85rem;
}

.denied__card {
  width: 100%;
  max-width: 520px;
}

.denied__content {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 0.85rem;
  padding: 0.75rem 0.25rem;
}

.denied__icon {
  display: grid;
  place-items: center;
  width: 64px;
  height: 64px;
  border-radius: var(--radius-pill);
  background: var(--info-soft);
  color: var(--info);
}

.denied__title {
  font-size: 1.25rem;
  font-weight: 800;
}

.denied__text {
  color: var(--muted);
  font-size: 0.9rem;
  max-width: 44ch;
}

.denied__who {
  font-family: var(--mono);
  font-size: 0.76rem;
  color: var(--text-2);
  background: var(--surface-2);
  padding: 0.3rem 0.8rem;
  border-radius: var(--radius-pill);
}

/* El RouterLink envuelve al boton: `UiButton` renderiza un <button> y no
   acepta `to`, asi que sin este enlace el boton no navega. */
.denied__back {
  text-decoration: none;
  margin-top: 0.4rem;
}

.denied__back:hover {
  text-decoration: none;
}

.denied__back :deep(.btn-base) {
  min-height: var(--control-h);
  padding: 0 1.6rem;
}
</style>
