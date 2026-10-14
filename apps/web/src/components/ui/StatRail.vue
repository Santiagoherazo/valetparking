<script setup lang="ts">
/**
 * Fila de metricas (StatTile). En el movil es una rejilla de 2 columnas (la
 * primera, ink, a todo el ancho): todo visible sin scroll lateral.
 */
</script>

<template>
  <div class="rail"><slot /></div>
</template>

<style scoped>
.rail {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.6rem;
}

/* La metrica principal (ink) ocupa todo el ancho; el resto, de a dos. Nada
   queda oculto tras un scroll lateral. */
.rail > :deep(.stat--ink) {
  grid-column: 1 / -1;
}

/* Un solo elemento impar al final ocupa la fila completa. */
.rail > :deep(.stat--ink:first-child ~ .stat:last-child:nth-child(even)) {
  grid-column: 1 / -1;
}

.rail > :deep(.stat:first-child:not(.stat--ink) ~ .stat:last-child:nth-child(odd)) {
  grid-column: 1 / -1;
}

.rail :deep(.stat__hint) {
  display: none;
}

.rail :deep(.stat__value) {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: clamp(0.85rem, 3.9vw, 1.1rem);
}

.rail :deep(.stat__label) {
  white-space: normal;
  line-height: 1.2;
}

@media (min-width: 761px) {
  .rail {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
    overflow: visible;
    margin: 0;
    padding: 0;
  }

  .rail > :deep(.stat),
  .rail > :deep(.stat--ink) {
    flex: initial;
  }

  .rail :deep(.stat__hint) {
    display: block;
  }
}
</style>
