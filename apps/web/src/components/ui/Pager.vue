<script setup lang="ts">
/** Control de paginacion: pagina anterior / siguiente y "Pagina X de Y". */
import Icon from '@/components/Icon.vue';

defineProps<{ page: number; pageCount: number }>();
const emit = defineEmits<{ prev: []; next: [] }>();
</script>

<template>
  <nav v-if="pageCount > 1" class="pager" aria-label="Paginación">
    <button
      type="button"
      class="pager__btn"
      :disabled="page <= 1"
      aria-label="Página anterior"
      @click="emit('prev')"
    >
      <Icon name="chevron-left" :size="18" />
    </button>
    <span class="pager__label">Página {{ page }} de {{ pageCount }}</span>
    <button
      type="button"
      class="pager__btn"
      :disabled="page >= pageCount"
      aria-label="Página siguiente"
      @click="emit('next')"
    >
      <Icon name="chevron-right" :size="18" />
    </button>
  </nav>
</template>

<style scoped>
.pager {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  margin-top: 0.65rem;
}

.pager__btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--tap);
  height: var(--tap);
  border: 1px solid var(--border);
  border-radius: var(--radius-pill);
  background: var(--surface);
  color: var(--text-2);
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease;
}

.pager__btn:hover:not(:disabled) {
  background: var(--surface-3);
  color: var(--text);
}

.pager__btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.pager__label {
  font-size: 0.8rem;
  font-weight: 700;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}
</style>
