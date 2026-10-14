<script setup lang="ts">
/**
 * Tarjeta base del producto.
 *
 * Unifica encabezado (titulo + hint + acciones), cuerpo y pie para que todas
 * las vistas compartan el mismo ritmo vertical y los mismos radios/bordes.
 */
import Icon from '@/components/Icon.vue';
import type { IconName } from '@/components/Icon.vue';

const props = withDefaults(
  defineProps<{
    title?: string;
    hint?: string;
    icon?: IconName;
    /** Nivel del encabezado para jerarquia: 1 para vista, 2 para seccion. */
    level?: 1 | 2 | '1' | '2';
    /** Sin padding interno: util cuando el cuerpo es una tabla a sangre. */
    flush?: boolean;
    /** `ink`: tarjeta oscura de enfasis (dato principal de la pantalla). */
    tone?: 'default' | 'ink';
    class?: string;
  }>(),
  { title: undefined, hint: undefined, icon: undefined, level: 2, flush: false, tone: 'default', class: undefined },
);
</script>

<template>
  <section class="card" :class="[props.class, { 'card--flush': props.flush, 'card--ink': props.tone === 'ink' }]">
    <header v-if="props.title || $slots.actions" class="card__head">
      <div class="card__heading">
        <span v-if="props.icon" class="card__icon">
          <Icon :name="props.icon" :size="16" />
        </span>
        <div class="card__titles">
          <component :is="props.level === 1 ? 'h1' : 'h2'" class="card__title">
            {{ props.title }}
            <slot name="title" />
          </component>
          <p v-if="props.hint" class="card__hint">{{ props.hint }}</p>
        </div>
      </div>
      <div v-if="$slots.actions" class="card__actions">
        <slot name="actions" />
      </div>
    </header>
    <div class="card__body">
      <slot />
    </div>
    <footer v-if="$slots.footer" class="card__foot">
      <slot name="footer" />
    </footer>
  </section>
</template>

<style scoped>
.card {
  background: var(--surface);
  border: 1px solid transparent;
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-soft);
  padding: 1.15rem 1.2rem;
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
  min-width: 0;
}

.card--flush {
  padding: 0;
  gap: 0;
}

.card--flush .card__head {
  padding: 0.9rem 1.05rem 0;
  margin-bottom: 0;
}

.card--flush .card__foot {
  padding: 0.8rem 1.05rem;
  border-top: 1px solid var(--border);
}

.card__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.9rem;
  flex-wrap: wrap;
}

.card__heading {
  display: flex;
  align-items: flex-start;
  gap: 0.55rem;
  min-width: 0;
}

.card__icon {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  flex: none;
  border-radius: var(--radius-pill);
  background: var(--accent-soft);
  color: var(--accent-text);
}

:global(:root[data-theme='dark']) .card {
  border-color: var(--border);
}

.card--ink {
  background: var(--ink);
  border-color: transparent;
  color: var(--on-ink);
}

.card--ink .card__title {
  color: var(--on-ink);
}

.card--ink .card__hint {
  color: var(--on-ink-muted);
}

.card--ink :deep(.btn-base--outline),
.card--ink :deep(.btn-base--ghost),
.card--ink :deep(.btn-base--secondary) {
  color: var(--on-ink);
  border-color: color-mix(in srgb, var(--on-ink) 28%, transparent);
  background: transparent;
}

.card--ink :deep(.btn-base--outline:hover:not(:disabled)),
.card--ink :deep(.btn-base--ghost:hover:not(:disabled)),
.card--ink :deep(.btn-base--secondary:hover:not(:disabled)) {
  background: color-mix(in srgb, var(--on-ink) 12%, transparent);
  color: var(--on-ink);
}

.card--ink .card__icon {
  background: var(--accent);
  color: var(--on-accent);
}

.card__titles {
  min-width: 0;
}

.card__title {
  font-size: 1rem;
  font-weight: 700;
  line-height: 1.3;
}

.card__hint {
  margin-top: 0.15rem;
  font-size: 0.72rem;
  color: var(--muted);
}

.card__actions {
  min-width: 0;
  max-width: 100%;
  display: flex;
  align-items: center;
  gap: 0.4rem;
  flex-wrap: wrap;
}

.card__body {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.card__body:empty {
  display: none;
}

.card__foot {
  border-top: 1px solid var(--border);
  padding-top: 0.85rem;
  display: flex;
  align-items: center;
  gap: 0.6rem;
  flex-wrap: wrap;
}
</style>