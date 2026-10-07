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
    tone?: 'neutral' | 'good' | 'warn' | 'bad' | 'accent';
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
  gap: 0.55rem;
  padding: 0.6rem 0.75rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--surface);
  min-width: 0;
}

.stat__icon {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  flex: none;
  border-radius: var(--radius-sm);
  background: var(--surface-3);
  color: var(--text-2);
}

.stat--accent .stat__icon {
  background: var(--accent-soft);
  color: var(--accent);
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
  font-size: 0.63rem;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.stat__value {
  font-family: var(--mono);
  font-size: 1.05rem;
  font-weight: 600;
  line-height: 1.2;
  color: var(--text);
}

.stat__hint {
  font-size: 0.66rem;
  color: var(--muted);
}
</style>