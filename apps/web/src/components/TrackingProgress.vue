<script setup lang="ts">
/** Barra de avance compacta: un tramo por hito, llena hasta el ultimo cumplido. */
import { computed } from 'vue';

const props = defineProps<{ steps: { key: string; done: boolean; now: boolean; label: string }[] }>();

const doneCount = computed(() => props.steps.filter((s) => s.done).length);
const current = computed(() => props.steps.find((s) => s.now) ?? props.steps[props.steps.length - 1]);
</script>

<template>
  <div
    class="prog"
    role="progressbar"
    aria-valuemin="0"
    :aria-valuemax="steps.length"
    :aria-valuenow="doneCount"
    :aria-label="`Avance: ${doneCount} de ${steps.length} pasos`"
  >
    <div class="prog__bar">
      <span
        v-for="s in steps"
        :key="s.key"
        class="prog__seg"
        :class="{ 'prog__seg--done': s.done, 'prog__seg--now': s.now }"
      />
    </div>
    <p class="prog__txt">
      <strong>{{ current?.label }}</strong>
      <span>{{ doneCount }}/{{ steps.length }}</span>
    </p>
  </div>
</template>

<style scoped>
.prog__bar {
  display: flex;
  gap: 4px;
}

.prog__seg {
  flex: 1;
  height: 6px;
  border-radius: 6px;
  background: var(--surface-3);
}

.prog__seg--done {
  background: var(--good);
}

.prog__seg--now {
  background: var(--good-line);
}

.prog__txt {
  margin: 0.4rem 0 0;
  display: flex;
  justify-content: space-between;
  gap: 0.6rem;
  font-size: 0.78rem;
  color: var(--muted);
}

.prog__txt strong {
  color: var(--text);
  font-weight: 700;
}
</style>
