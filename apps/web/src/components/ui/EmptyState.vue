<script setup lang="ts">
/**
 * Estados vacios y de error.
 *
 * Centraliza el "no hay nada que mostrar" para que ninguna vista lo improvise
 * con un `<p>` suelto: el usuario siempre recibe la misma estructura visual y,
 * sobre todo, la misma accion siguiente.
 */
import Icon from '@/components/Icon.vue';
import type { IconName } from '@/components/Icon.vue';

const props = withDefaults(
  defineProps<{
    title: string;
    hint?: string;
    icon?: IconName;
    tone?: 'neutral' | 'bad' | 'warn' | 'info';
    compact?: boolean;
  }>(),
  { hint: undefined, icon: 'inbox', tone: 'neutral', compact: false },
);
</script>

<template>
  <div class="state" :class="[`state--${props.tone}`, { 'state--compact': props.compact }]">
    <span class="state__icon">
      <Icon :name="props.icon" :size="props.compact ? 16 : 20" />
    </span>
    <div class="state__text">
      <p class="state__title">{{ props.title }}</p>
      <p v-if="props.hint" class="state__hint">{{ props.hint }}</p>
    </div>
    <div v-if="$slots.default" class="state__action">
      <slot />
    </div>
  </div>
</template>

<style scoped>
.state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.5rem;
  text-align: center;
  padding: 2rem 1rem;
  border: 0;
  border-radius: var(--radius-lg);
  background: var(--surface-2);
}

.state--compact {
  padding: 1rem 0.75rem;
  flex-direction: row;
  text-align: left;
}

.state__icon {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  flex: none;
  border-radius: var(--radius-pill);
  background: var(--surface);
  box-shadow: var(--shadow-soft);
  color: var(--muted);
}

.state--compact .state__icon {
  width: 32px;
  height: 32px;
}

:global(:root[data-theme='dark']) .state {
  border: 1px solid var(--border);
}

.state--bad .state__icon {
  background: var(--bad-soft);
  color: var(--bad);
}

.state--warn .state__icon {
  background: var(--warn-soft);
  color: var(--warn);
}

.state--info .state__icon {
  background: var(--info-soft);
  color: var(--info);
}

.state__text {
  min-width: 0;
}

.state--compact .state__text {
  flex: 1;
}

.state__title {
  font-size: 0.9rem;
  font-weight: 700;
}

.state__hint {
  margin-top: 0.15rem;
  font-size: 0.74rem;
  color: var(--muted);
  max-width: 46ch;
}
</style>