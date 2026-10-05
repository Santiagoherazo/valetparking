<script setup lang="ts">
/**
 * Esqueleto de carga inicial.
 *
 * Sustituye al `<p>Cargando datos...` que habia en el shell: con 17 tablas en
 * paralelo la primera carga tarda varios segundos y un texto suelto deja la
 * pantalla en blanco sin pistas de que esta pasando algo.
 *
 * Es puramente decorativo y no depende del store: el shell decide cuando
 * mostrarlo.
 */

withDefaults(defineProps<{ rows?: number }>(), { rows: 5 });
</script>

<template>
  <div class="skeleton" aria-hidden="true">
    <div v-for="row in rows" :key="row" class="skeleton__row" :style="{ '--row': row }">
      <span class="skeleton__cell skeleton__cell--title" />
      <span class="skeleton__cell" />
      <span class="skeleton__cell" />
      <span class="skeleton__cell skeleton__cell--short" />
    </div>
  </div>
</template>

<style scoped>
.skeleton {
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
  padding: 1rem 0;
}

.skeleton__row {
  display: grid;
  grid-template-columns: 2fr 1fr 1fr 0.6fr;
  gap: 0.75rem;
  align-items: center;
  /* Retardo escalonado: la carga se lee como progreso, no como parpadeo. */
  animation: skeleton-pulse 1.4s ease-in-out infinite;
  animation-delay: calc(var(--row) * 90ms);
}

.skeleton__cell {
  height: 0.85rem;
  border-radius: 4px;
  background: var(--surface-2);
}

.skeleton__cell--title {
  height: 1rem;
}

.skeleton__cell--short {
  width: 60%;
}

@keyframes skeleton-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.45;
  }
}

/* Sin animacion donde no aporta y si molesta. */
@media (prefers-reduced-motion: reduce) {
  .skeleton__row {
    animation: none;
  }
}
</style>
