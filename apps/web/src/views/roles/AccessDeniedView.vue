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
        <p class="denied__who">{{ auth.displayName || 'Sesion' }} · {{ auth.role ?? 'sin rol' }}</p>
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
  padding: 0.5rem 0.25rem;
}

.denied__icon {
  display: grid;
  place-items: center;
  width: 48px;
  height: 48px;
  border-radius: var(--radius-lg);
  background: var(--info-soft);
  border: 1px solid var(--info-line);
  color: var(--info);
}

.denied__title {
  font-size: 1.15rem;
  font-weight: 600;
}

.denied__text {
  color: var(--muted);
  font-size: 0.88rem;
  max-width: 44ch;
}

.denied__who {
  font-family: var(--mono);
  font-size: 0.76rem;
  color: var(--text-2);
}

/* El RouterLink envuelve al boton: `UiButton` renderiza un <button> y no
   acepta `to`, asi que sin este enlace el boton no navega. */
.denied__back {
  text-decoration: none;
}
</style>
