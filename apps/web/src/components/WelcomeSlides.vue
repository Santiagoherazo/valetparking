<script setup lang="ts">
/** Onboarding de primer uso: 3 diapositivas, se muestra una sola vez por instalacion. */
import { computed, ref } from 'vue';
import CarTop from '@/components/CarTop.vue';

const KEY = 'vp-welcome-seen';

function alreadySeen(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

const open = ref(!alreadySeen());
const index = ref(0);

const slides = [
  {
    title: 'Gestiona tu valet',
    text: 'Órdenes, asignaciones e inspecciones en un solo lugar.',
  },
  {
    title: 'Escanea placas',
    text: 'Identifica cada vehículo al instante con la cámara.',
  },
  {
    title: 'Avisos en tiempo real',
    text: 'Recibe notificaciones en cuanto algo cambia en tu operación.',
  },
];

const cars = ['var(--accent)', 'var(--info)', 'var(--good)', 'var(--warn)'];

const last = computed(() => index.value === slides.length - 1);
const slide = computed(() => slides[index.value]!);

function close(): void {
  try {
    localStorage.setItem(KEY, '1');
  } catch {
    /* sin almacenamiento: se mostrara de nuevo */
  }
  open.value = false;
}

function next(): void {
  if (last.value) close();
  else index.value += 1;
}
</script>

<template>
  <div v-if="open" class="welcome" role="dialog" aria-modal="true" aria-label="Bienvenida">
    <div class="welcome__art" aria-hidden="true">
      <div
        v-for="(c, n) in cars"
        :key="n"
        class="welcome__car"
        :class="{ 'welcome__car--on': n % slides.length === index }"
        :style="{ '--lift': `${(n % 2) * 18}px` }"
      >
        <CarTop :color="c" />
      </div>
    </div>

    <div class="welcome__panel">
      <h2 class="welcome__title">{{ slide.title }}</h2>
      <p class="welcome__text">{{ slide.text }}</p>

      <div class="welcome__dashes" aria-hidden="true">
        <span
          v-for="(s, n) in slides"
          :key="s.title"
          class="welcome__dash"
          :class="{ 'welcome__dash--on': n === index }"
        />
      </div>

      <div class="welcome__actions">
        <button type="button" class="welcome__skip" @click="close">Omitir</button>
        <button type="button" class="welcome__next" @click="next">
          {{ last ? 'Comenzar' : 'Siguiente' }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.welcome {
  position: fixed;
  inset: 0;
  z-index: 200;
  display: flex;
  flex-direction: column;
  background: var(--bg);
}

.welcome__art {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 1rem;
  padding: calc(1.5rem + env(safe-area-inset-top, 0px)) 1rem 1.5rem;
  min-height: 0;
}

.welcome__car {
  width: 52px;
  height: 100px;
  flex: none;
  margin-top: var(--lift);
  opacity: 0.55;
  transform: scale(0.9);
  transition:
    opacity 0.25s ease,
    transform 0.25s ease;
}

.welcome__car--on {
  opacity: 1;
  transform: scale(1.1);
}

.welcome__panel {
  display: flex;
  flex-direction: column;
  gap: 0.8rem;
  padding: 1.8rem 1.4rem calc(1.4rem + var(--safe-bottom, 0px));
  border-radius: var(--radius-xl) var(--radius-xl) 0 0;
  background: var(--ink);
  color: var(--on-ink);
}

.welcome__title {
  margin: 0;
  font-size: 1.7rem;
  font-weight: 800;
  letter-spacing: -0.02em;
}

.welcome__text {
  margin: 0;
  font-size: 0.95rem;
  color: var(--on-ink-muted);
}

.welcome__dashes {
  display: flex;
  gap: 0.4rem;
  margin: 0.4rem 0;
}

.welcome__dash {
  width: 22px;
  height: 4px;
  border-radius: 2px;
  background: var(--on-ink-muted);
  opacity: 0.4;
  transition: all 0.25s ease;
}

.welcome__dash--on {
  width: 36px;
  background: var(--accent);
  opacity: 1;
}

.welcome__actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
}

.welcome__skip {
  min-height: var(--tap);
  padding: 0 1rem;
  border: 0;
  background: transparent;
  color: var(--on-ink-muted);
  font: inherit;
  font-weight: 700;
  cursor: pointer;
}

.welcome__next {
  min-height: 52px;
  padding: 0 2rem;
  border: 0;
  border-radius: var(--radius-pill);
  background: var(--accent);
  color: var(--on-accent);
  font: inherit;
  font-weight: 800;
  font-size: 1rem;
  cursor: pointer;
}

.welcome__skip:focus-visible,
.welcome__next:focus-visible {
  outline: 2px solid var(--on-ink);
  outline-offset: 2px;
}

@media (min-width: 700px) {
  .welcome__panel {
    width: min(520px, 100%);
    align-self: center;
    border-radius: var(--radius-xl);
    margin-bottom: 2rem;
  }
}
</style>
