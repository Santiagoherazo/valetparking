<script setup lang="ts">
/**
 * Punto de salida cuando el rol no da estacion de trabajo.
 *
 * Son dos casos distintos y se pintan distinto: la cuenta no tiene funciones
 * asignadas (lo resuelve el administrador) o fallo la carga del perfil (lo
 * resuelve un reintento). Antes los dos decian "Sin funciones asignadas", asi
 * que un corte de red o una lectura fallida se leian como un problema de
 * permisos y el operador cerraba sesion por su cuenta.
 */

import { computed, ref } from 'vue';
import { useAuthStore } from '@/stores/auth';
import Card from '@/components/ui/Card.vue';
import UiButton from '@/components/ui/Button.vue';
import Icon from '@/components/Icon.vue';
import { RouterLink } from 'vue-router';

const auth = useAuthStore();
const retrying = ref(false);

/** Sin perfil, o sin ningun rol, no hay cuenta que juzgar: es una carga fallida. */
const loadFailed = computed(() => !auth.profile || auth.profile.roles.length === 0);

async function retry(): Promise<void> {
  if (retrying.value) return;
  retrying.value = true;
  try {
    await auth.loadProfile();
  } finally {
    retrying.value = false;
  }
}
</script>

<template>
  <section class="denied">
    <Card class="denied__card">
      <div class="denied__content">
        <div class="denied__icon" :class="{ 'denied__icon--alert': loadFailed }">
          <Icon :name="loadFailed ? 'circle-alert' : 'shield'" :size="22" />
        </div>

        <template v-if="loadFailed">
          <h1 class="denied__title">No pudimos cargar tu perfil</h1>
          <p class="denied__text">
            La lectura de tu cuenta falló (red o base de datos). Tu sesión sigue abierta:
            vuelve a intentarlo, no hace falta cerrar sesión.
          </p>
          <p class="denied__who">{{ auth.displayName || 'Sesión' }} · {{ auth.role ?? 'sin rol' }}</p>
          <UiButton
            class="denied__action"
            variant="primary"
            icon="undo"
            :loading="retrying"
            @click="retry"
          >
            Reintentar
          </UiButton>
        </template>

        <template v-else>
          <h1 class="denied__title">Sin funciones asignadas</h1>
          <p class="denied__text">
            Tu cuenta no tiene un rol operativo configurado. Pide al administrador que te asigne
            uno (VALET, BANCO o KEY).
          </p>
          <p class="denied__who">{{ auth.displayName || 'Sesión' }} · {{ auth.role ?? 'sin rol' }}</p>
          <RouterLink to="/" class="denied__back">
            <UiButton variant="primary" icon="chevron-left">Volver al inicio</UiButton>
          </RouterLink>
        </template>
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

/* Fallo de carga: el aviso es rojo, no azul de "informacion". */
.denied__icon--alert {
  background: var(--bad-soft);
  color: var(--bad);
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

.denied__action {
  margin-top: 0.4rem;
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
