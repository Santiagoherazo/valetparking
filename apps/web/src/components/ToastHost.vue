<script setup lang="ts">
import Icon from '@/components/Icon.vue';
import { dismissToast, toasts } from '@/lib/toast';
</script>

<template>
  <div class="toasts" aria-live="polite" aria-atomic="false">
    <TransitionGroup name="toast">
      <button
        v-for="t in toasts"
        :key="t.id"
        type="button"
        class="toast"
        :class="`toast--${t.kind}`"
        :role="t.kind === 'error' ? 'alert' : 'status'"
        @click="dismissToast(t.id)"
      >
        <Icon :name="t.kind === 'ok' ? 'circle-check' : t.kind === 'error' ? 'circle-alert' : 'info'" :size="18" />
        <span class="toast__msg">{{ t.message }}</span>
      </button>
    </TransitionGroup>
  </div>
</template>

<style scoped>
.toasts {
  position: fixed;
  left: 0;
  right: 0;
  bottom: calc(var(--bottom-nav-h) + var(--bottom-nav-gap) * 2 + var(--safe-bottom) + 0.4rem);
  z-index: 150;
  display: grid;
  justify-items: center;
  gap: 0.5rem;
  padding: 0 1rem;
  pointer-events: none;
}

.toast {
  pointer-events: auto;
  display: flex;
  align-items: center;
  gap: 0.6rem;
  max-width: min(30rem, 100%);
  min-height: var(--tap);
  padding: 0.6rem 1.1rem;
  border: 0;
  border-radius: var(--radius-pill);
  background: var(--surface);
  color: var(--text);
  font: inherit;
  font-size: 0.9rem;
  font-weight: 600;
  text-align: left;
  box-shadow: var(--shadow-pop);
  cursor: pointer;
}

.toast--ok :deep(svg) {
  color: var(--good);
}

.toast--error {
  background: var(--bad);
  color: var(--on-bad);
}

.toast--info :deep(svg) {
  color: #7aaeff;
}

.toast-enter-active,
.toast-leave-active {
  transition:
    transform 0.22s ease,
    opacity 0.22s ease;
}

.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translateY(12px) scale(0.97);
}

@media (min-width: 901px) {
  .toasts {
    bottom: 1.4rem;
  }
}

@media (prefers-reduced-motion: reduce) {
  .toast-enter-active,
  .toast-leave-active {
    transition: none;
  }
}
</style>
