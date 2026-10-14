<script setup lang="ts">
/**
 * Fila de metricas (StatTile). En el movil es una tira que se desliza con el
 * dedo (la primera, ink, es la mas ancha) para que el trabajo quede a la vista
 * en vez de quedar bajo cinco tarjetas; en pantallas grandes es una rejilla.
 */
</script>

<template>
  <div class="rail"><slot /></div>
</template>

<style scoped>
.rail {
  display: flex;
  gap: 0.6rem;
  overflow-x: auto;
  scroll-snap-type: x proximity;
  margin: 0 -1.2rem;
  padding: 0.15rem 1.2rem 0.5rem;
  scroll-padding-left: 1.2rem;
  scrollbar-width: none;
}

.rail::-webkit-scrollbar {
  display: none;
}

.rail > :deep(.stat) {
  flex: 0 0 9.4rem;
  scroll-snap-align: start;
  align-items: center;
}

.rail > :deep(.stat--ink) {
  flex-basis: 11.5rem;
}

.rail :deep(.stat__hint) {
  display: none;
}

.rail :deep(.stat__value) {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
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
