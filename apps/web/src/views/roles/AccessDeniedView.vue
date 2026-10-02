<script setup lang="ts">
/**
 * Fallback para perfiles sin estacion de trabajo (p.ej. sin rol asignado).
 */

import { useAuthStore } from '@/stores/auth';

const auth = useAuthStore();
</script>

<template>
  <section class="card denied">
    <h1>Sin funciones asignadas</h1>
    <p>
      Tu cuenta no tiene un rol operativo configurado. Pide al administrador que te asigne
      uno (VALET, BANCO o KEY).
    </p>
    <p class="denied__who">{{ auth.displayName || 'Sesion' }} · {{ auth.role ?? 'sin rol' }}</p>
  </section>
</template>

<style scoped>
.denied {
  max-width: 520px;
  margin: 2rem auto;
  text-align: center;
}

.denied h1 {
  font-size: 1.2rem;
  margin-bottom: 0.5rem;
}

.denied p {
  color: var(--muted);
  font-size: 0.86rem;
}

.denied__who {
  margin-top: 0.8rem;
  font-family: var(--mono);
  font-size: 0.76rem;
}
</style>
