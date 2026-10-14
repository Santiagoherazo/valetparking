<script setup lang="ts">
/**
 * Auto visto desde arriba (ilustracion propia, generica): se usa en el mapa de
 * espacios y en el login. `color` pinta la carroceria.
 */
withDefaults(defineProps<{ color?: string }>(), { color: 'var(--accent)' });
</script>

<template>
  <svg class="cartop" viewBox="0 0 44 84" aria-hidden="true" focusable="false">
    <rect x="1" y="14" width="5" height="14" rx="2" fill="#14181f" />
    <rect x="38" y="14" width="5" height="14" rx="2" fill="#14181f" />
    <rect x="1" y="56" width="5" height="14" rx="2" fill="#14181f" />
    <rect x="38" y="56" width="5" height="14" rx="2" fill="#14181f" />
    <rect x="4" y="2" width="36" height="80" rx="15" :fill="color" />
    <rect x="4" y="2" width="36" height="80" rx="15" fill="none" stroke="#14181f" stroke-opacity=".18" />
    <path d="M10 26c0-3 2-5 5-6h14c3 1 5 3 5 6l-2 8H12z" fill="#14181f" fill-opacity=".82" />
    <rect x="11" y="36" width="22" height="20" rx="5" fill="#ffffff" fill-opacity=".22" />
    <path d="M12 60h20l2 8c0 2-2 4-4 4H14c-2 0-4-2-4-4z" fill="#14181f" fill-opacity=".82" />
    <rect x="9" y="5" width="6" height="3" rx="1.5" fill="#fff" fill-opacity=".85" />
    <rect x="29" y="5" width="6" height="3" rx="1.5" fill="#fff" fill-opacity=".85" />
  </svg>
</template>

<style scoped>
.cartop {
  display: block;
  width: 100%;
  height: 100%;
  filter: drop-shadow(0 3px 4px rgba(20, 24, 31, 0.28));
}
</style>
