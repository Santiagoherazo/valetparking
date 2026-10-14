<script setup lang="ts">
/**
 * Boton base del producto.
 *
 * Los estilos viven en CSS scoped con los tokens de `styles/tokens.css` (el
 * proyecto no usa Tailwind), de modo que el boton hereda la misma paleta que
 * tablas, banners y tarjetas sin duplicar valores.
 */
import { computed } from 'vue';
import Icon from '@/components/Icon.vue';
import type { IconName } from '@/components/Icon.vue';
import { cn } from '@/lib/utils';

export type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger' | 'dark';
export type ButtonSize = 'xs' | 'sm' | 'md' | 'lg';

const props = withDefaults(
  defineProps<{
    variant?: ButtonVariant;
    size?: ButtonSize;
    loading?: boolean;
    disabled?: boolean;
    fullWidth?: boolean;
    icon?: IconName;
    iconPosition?: 'left' | 'right';
    type?: 'button' | 'submit' | 'reset';
    class?: string;
  }>(),
  {
    variant: 'secondary',
    size: 'md',
    loading: false,
    disabled: false,
    fullWidth: false,
    icon: undefined,
    iconPosition: 'left',
    type: 'button',
    class: undefined,
  },
);

defineEmits<{ (e: 'click', event: MouseEvent): void }>();

const iconSize = computed(() => ({ xs: 13, sm: 14, md: 16, lg: 18 })[props.size]);
</script>

<template>
  <button
    :type="props.type"
    :class="cn('btn-base', `btn-base--${props.variant}`, `btn-base--${props.size}`, props.fullWidth && 'btn-base--block', props.class)"
    :disabled="props.disabled || props.loading"
    :aria-busy="props.loading || undefined"
    @click="$emit('click', $event)"
  >
    <span v-if="props.loading" class="btn-base__spinner" aria-hidden="true" />
    <Icon
      v-else-if="props.icon && props.iconPosition === 'left'"
      :name="props.icon"
      :size="iconSize"
    />
    <span class="btn-base__label"><slot /></span>
    <Icon
      v-if="props.icon && props.iconPosition === 'right' && !props.loading"
      :name="props.icon"
      :size="iconSize"
    />
  </button>
</template>

<style scoped>
.btn-base {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.4rem;
  border-radius: var(--radius-pill);
  border: 1px solid transparent;
  font-family: inherit;
  font-weight: 700;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color 0.15s ease,
    border-color 0.15s ease,
    color 0.15s ease,
    transform 0.1s ease;
}

.btn-base:active:not(:disabled) {
  transform: scale(0.985);
}

.btn-base:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.btn-base:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

/* ------------------------------- Variantes ------------------------------- */

.btn-base--primary {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--on-accent);
}

.btn-base--primary {
  box-shadow: 0 8px 18px -8px color-mix(in srgb, var(--accent) 70%, transparent);
}

.btn-base--primary:hover:not(:disabled) {
  filter: brightness(1.08);
}

.btn-base--dark {
  background: var(--ink);
  border-color: var(--ink);
  color: var(--on-ink);
}

.btn-base--dark:hover:not(:disabled) {
  background: var(--ink-2);
}

.btn-base--secondary {
  background: var(--surface-2);
  border-color: var(--border);
  color: var(--text);
}

.btn-base--secondary:hover:not(:disabled) {
  background: var(--surface-3);
}

.btn-base--outline {
  background: transparent;
  border-color: var(--border);
  color: var(--text-2);
}

.btn-base--outline:hover:not(:disabled) {
  background: var(--surface-2);
  color: var(--text);
}

.btn-base--ghost {
  background: transparent;
  border-color: transparent;
  color: var(--text-2);
}

.btn-base--ghost:hover:not(:disabled) {
  background: var(--surface-2);
  color: var(--text);
}

.btn-base--danger {
  background: var(--bad-soft);
  border-color: var(--bad-line);
  color: var(--bad);
}

.btn-base--danger:hover:not(:disabled) {
  background: var(--bad);
  border-color: var(--bad);
  color: var(--on-bad);
}

/* --------------------------------- Tamaños --------------------------------- */

.btn-base--xs {
  height: 1.7rem;
  padding: 0 0.7rem;
  font-size: 0.72rem;
}

.btn-base--sm {
  height: 2.1rem;
  padding: 0 0.9rem;
  font-size: 0.78rem;
}

.btn-base--md {
  height: 2.5rem;
  padding: 0 1.15rem;
  font-size: 0.85rem;
}

.btn-base--lg {
  height: 3.2rem;
  padding: 0 1.5rem;
  font-size: 0.98rem;
}

/* Tactil: minimo 44px en todo (xs/sm incluidos), md y lg mas altos. */
@media (pointer: coarse) {
  .btn-base--xs {
    height: var(--tap);
  }

  .btn-base--sm {
    height: var(--tap);
  }

  .btn-base--md {
    height: 3rem;
  }

  .btn-base--lg {
    height: var(--control-h);
  }
}

.btn-base--block {
  width: 100%;
}

/* --------------------------------- Carga --------------------------------- */

.btn-base__spinner {
  width: 0.85em;
  height: 0.85em;
  border: 2px solid currentColor;
  border-top-color: transparent;
  border-radius: 50%;
  animation: btn-base-spin 0.7s linear infinite;
}

@keyframes btn-base-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .btn-base__spinner {
    animation-duration: 1.6s;
  }
}
</style>