<script setup lang="ts">
/**
 * Esqueleto de carga inicial.
 *
 * Sustituye al `<p>Cargando datos...` que habia en el shell: con 17 tablas en
 * paralelo la primera carga tarda varios segundos y un texto suelto deja la
 * pantalla en blanco sin pistas de que esta pasando algo.
 *
 * Dibuja la MISMA estructura de las vistas de trabajo (tarjeta principal con
 * los indicadores y tarjetas con listas) para que la pantalla no se vea vacia
 * mientras la data llega: el usuario reconoce la pagina y ya sabe donde va a
 * estar cada cosa antes de que cargue.
 *
 * Es puramente decorativo y no depende del store: el shell decide cuando
 * mostrarlo.
 */

const TILES = 4;
const CARDS = 2;
const ROWS = 3;
</script>

<template>
  <div class="skeleton" aria-hidden="true">
    <div class="skeleton__hero">
      <span class="skeleton__hero-title" />
      <div class="skeleton__tiles">
        <div v-for="n in TILES" :key="n" class="skeleton__tile" :style="{ '--tile': n }">
          <span class="skeleton__tile-icon" />
          <span class="skeleton__tile-line" />
          <span class="skeleton__tile-line skeleton__tile-line--short" />
        </div>
      </div>
    </div>

    <div v-for="card in CARDS" :key="card" class="skeleton__card">
      <span class="skeleton__card-title" />
      <div v-for="row in ROWS" :key="row" class="skeleton__row" :style="{ '--row': row }">
        <span class="skeleton__cell skeleton__cell--title" />
        <span class="skeleton__cell" />
        <span class="skeleton__cell skeleton__cell--short" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.skeleton {
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
  padding: 1rem 0;
}

.skeleton__hero {
  display: flex;
  flex-direction: column;
  gap: 0.9rem;
  border: 1px solid transparent;
  border-radius: var(--radius-lg);
  padding: 1.1rem 1.25rem;
  background: var(--ink);
  box-shadow: var(--shadow-soft);
}

.skeleton__hero-title {
  width: 40%;
  height: 1.15rem;
  border-radius: var(--radius-pill);
}

.skeleton__tiles {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.65rem;
}

.skeleton__tile {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  border: 0;
  border-radius: var(--radius-md);
  padding: 0.7rem;
  background: var(--ink-2);
  animation: skeleton-pulse 1.4s ease-in-out infinite;
  animation-delay: calc(var(--tile) * 70ms);
}

.skeleton__tile-icon {
  width: 2rem;
  height: 2rem;
  border-radius: var(--radius-pill);
  background: var(--on-ink-muted);
  opacity: 0.35;
}

.skeleton__cell,
.skeleton__card-title {
  background: var(--surface-3);
}

.skeleton__tile-line,
.skeleton__hero-title {
  background: var(--on-ink-muted);
  opacity: 0.35;
}

.skeleton__tile-line {
  height: 0.7rem;
  border-radius: var(--radius-pill);
}

.skeleton__tile-line--short {
  width: 55%;
}

.skeleton__card {
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
  border: 1px solid transparent;
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-soft);
  padding: 0.95rem 1rem;
  background: var(--surface);
}

.skeleton__card-title {
  width: 34%;
  height: 0.95rem;
  margin-bottom: 0.2rem;
  border-radius: var(--radius-pill);
}

.skeleton__row {
  display: grid;
  grid-template-columns: 1.4fr 1fr 0.7fr 24px;
  gap: 0.75rem;
  align-items: center;
  /* Retardo escalonado: la carga se lee como progreso, no como parpadeo. */
  animation: skeleton-pulse 1.4s ease-in-out infinite;
  animation-delay: calc(var(--row) * 90ms);
}

.skeleton__cell {
  height: 0.85rem;
  border-radius: var(--radius-pill);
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
  .skeleton__tile,
  .skeleton__row {
    animation: none;
  }
}
</style>