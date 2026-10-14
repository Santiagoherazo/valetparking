<script setup lang="ts">
/**
 * Metrica resumida para cabeceras de vista.
 *
 * No es lo mismo que `KpiCard`: aquí no hay fórmula ni comparación contra período,
 * solo el dato actual del turno con su unidad y un ícono de contexto.
 */
import Icon from '@/components/Icon.vue';
import type { IconName } from '@/components/Icon.vue';

const props = withDefaults(
  defineProps<{
    label: string;
    value: string | number;
    icon?: IconName;
    tone?: 'neutral' | 'good' | 'warn' | 'bad' | 'accent' | 'ink';
    hint?: string;
  }>(),
  { icon: undefined, tone: 'neutral', hint: undefined },
);
</script>

<template>
  <div class="stat" :class="`stat--${props.tone}`">
    <span v-if="props.icon" class="stat__icon">
      <Icon :name="props.icon" :size="15" />
    </span>
    <div class="stat__text">
      <p class="stat__label">{{ props.label }}</p>
      <p class="stat__value">{{ props.value }}</p>
      <p v-if="props.hint" class="stat__hint">{{ props.hint }}</p>
    </div>
  </div>
</template>

<style scoped>
.stat {
  display: flex;
  align-items: flex-start;
  gap: 0.65rem;
  padding: 0.85rem 0.95rem;
  border: 1px solid transparent;
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-soft);
  background: var(--surface);
  min-width: 0;
}

:global(:root[data-theme='dark']) .stat {
  border-color: var(--border);
}

.stat--ink {
  background: var(--ink-2);
  border-color: transparent;
}

.stat--ink .stat__label,
.stat--ink .stat__hint {
  color: var(--on-ink-muted);
}

.stat--ink .stat__value {
  color: var(--on-ink);
}

.stat--ink .stat__icon {
  background: var(--accent);
  color: var(--on-accent);
}

.stat__icon {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  flex: none;
  border-radius: var(--radius-pill);
  background: var(--surface-3);
  color: var(--text-2);
}

.stat--accent .stat__icon {
  background: var(--accent-soft);
  color: var(--accent-text);
}

.stat--good .stat__icon {
  background: var(--good-soft);
  color: var(--good);
}

.stat--warn .stat__icon {
  background: var(--warn-soft);
  color: var(--warn);
}

.stat--bad .stat__icon {
  background: var(--bad-soft);
  color: var(--bad);
}

.stat__text {
  min-width: 0;
  flex: 1;
}

.stat__label {
  font-size: 0.68rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.stat__value {
  font-size: clamp(1.05rem, 5.2vw, 1.35rem);
  overflow-wrap: anywhere;
  font-weight: 800;
  letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums;
  line-height: 1.2;
  color: var(--text);
}

.stat__hint {
  font-size: 0.66rem;
  color: var(--muted);
}
</style>