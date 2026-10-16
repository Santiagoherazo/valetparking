<script setup lang="ts">
/**
 * Seguimiento vertical al estilo de un envio: linea que se va llenando, hito
 * actual con pulso y los pendientes en gris. Sustituye a la "bitacora" en
 * pestana: se ve de un vistazo por donde va el vehiculo.
 */
import Icon from '@/components/Icon.vue';
import { dateTime } from '@/lib/format';

export interface TrackingStep {
  key: string;
  label: string;
  hint: string;
  at: string | null;
  done: boolean;
  now: boolean;
}

defineProps<{ steps: TrackingStep[] }>();
</script>

<template>
  <ol class="track">
    <li
      v-for="(s, i) in steps"
      :key="s.key"
      class="track__step"
      :class="{
        'track__step--done': s.done,
        'track__step--now': s.now,
        'track__step--last': i === steps.length - 1,
      }"
    >
      <span class="track__rail" aria-hidden="true">
        <span class="track__dot">
          <Icon v-if="s.done" name="check" :size="13" />
        </span>
        <span v-if="i < steps.length - 1" class="track__line" />
      </span>
      <div class="track__body">
        <p class="track__label">{{ s.label }}</p>
        <p class="track__hint">{{ s.hint }}</p>
      </div>
      <time v-if="s.at" class="track__when" :datetime="s.at">{{ dateTime(s.at) }}</time>
      <span v-else-if="s.now" class="track__when track__when--now">En curso</span>
      <span v-else class="track__when track__when--wait">Pendiente</span>
    </li>
  </ol>
</template>

<style scoped>
.track {
  list-style: none;
  margin: 0;
  padding: 0;
}

.track__step {
  display: grid;
  grid-template-columns: 1.6rem minmax(0, 1fr) auto;
  gap: 0 0.8rem;
  align-items: start;
}

.track__rail {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  align-self: stretch;
}

.track__dot {
  flex: none;
  width: 1.5rem;
  height: 1.5rem;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background: var(--surface-3);
  color: var(--on-accent);
  border: 2px solid var(--surface-3);
  z-index: 1;
}

.track__line {
  flex: 1;
  width: 3px;
  min-height: 1.6rem;
  margin: 2px 0;
  border-radius: 3px;
  background: var(--surface-3);
}

.track__step--done .track__dot {
  background: var(--good);
  border-color: var(--good);
}

:root[data-theme='dark'] .track__step--done .track__dot {
  color: #06281c;
}

.track__step--done .track__line {
  background: var(--good);
}

.track__step--now .track__dot {
  background: var(--surface);
  border: 3px solid var(--good);
  animation: track-pulse 1.8s ease-out infinite;
}

.track__body {
  padding-bottom: 1.1rem;
  min-width: 0;
}

.track__label {
  margin: 0;
  font-size: 0.95rem;
  font-weight: 700;
  color: var(--muted);
}

.track__step--done .track__label,
.track__step--now .track__label {
  color: var(--text);
}

.track__step--now .track__label {
  font-weight: 800;
}

.track__hint {
  margin: 0.1rem 0 0;
  font-size: 0.8rem;
  color: var(--muted);
}

.track__when {
  padding-top: 0.15rem;
  font-size: 0.74rem;
  font-weight: 600;
  color: var(--text-2);
  text-align: right;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.track__when--now {
  color: var(--good);
  font-weight: 800;
}

.track__when--wait {
  color: var(--muted);
  font-weight: 500;
}

@keyframes track-pulse {
  0% {
    box-shadow: 0 0 0 0 var(--good-line);
  }
  70% {
    box-shadow: 0 0 0 9px transparent;
  }
  100% {
    box-shadow: 0 0 0 0 transparent;
  }
}

@media (prefers-reduced-motion: reduce) {
  .track__step--now .track__dot {
    animation: none;
  }
}
</style>
