<script setup lang="ts">
/**
 * Placa colombiana: franja amarilla con texto en mono y borde negro suave.
 * Es la identidad visual de la app: se usa en listas, tarjetas y modales para
 * que la placa se localice de un vistazo.
 */
withDefaults(defineProps<{ plate: string; size?: 'sm' | 'md' | 'lg' }>(), { size: 'md' });
</script>

<template>
  <span class="plate" :class="`plate--${size}`" :aria-label="`Placa ${plate}`">{{ plate }}</span>
</template>

<style scoped>
.plate {
  display: inline-block;
  background: var(--plate-bg);
  color: var(--plate-ink);
  font-family: var(--mono);
  font-weight: 800;
  letter-spacing: 0.08em;
  line-height: 1;
  border-radius: 8px;
  border: 2px solid var(--plate-ink);
  white-space: nowrap;
  text-transform: uppercase;
}

.plate--sm {
  font-size: 0.78rem;
  padding: 0.22rem 0.5rem;
  border-width: 1.5px;
  border-radius: 6px;
}

.plate--md {
  font-size: 1rem;
  padding: 0.3rem 0.7rem;
}

.plate--lg {
  font-size: clamp(1.2rem, 6vw, 1.7rem);
  padding: 0.4rem clamp(0.55rem, 2.8vw, 1rem);
  border-radius: 12px;
  border-width: 3px;
}
</style>
