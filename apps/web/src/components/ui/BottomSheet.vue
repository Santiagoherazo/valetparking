<script setup lang="ts">
/**
 * Hoja inferior: en movil sube desde abajo (radio xl arriba, hasta 92dvh con
 * scroll interno); desde 700px es un dialogo centrado. Esc o tocar el velo la
 * cierra y el foco vuelve al elemento que la abrio.
 */
import { nextTick, onBeforeUnmount, ref, watch } from 'vue';
import Icon from '@/components/Icon.vue';

const props = defineProps<{ modelValue: boolean; title: string }>();
const emit = defineEmits<{ (e: 'update:modelValue', value: boolean): void }>();

const panel = ref<HTMLElement | null>(null);
let opener: HTMLElement | null = null;
let prevOverflow = '';

function close(): void {
  emit('update:modelValue', false);
}

function onKey(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.stopPropagation();
    close();
  }
}

function lock(on: boolean): void {
  if (typeof document === 'undefined') return;
  if (on) {
    prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  } else {
    document.body.style.overflow = prevOverflow;
  }
}

watch(
  () => props.modelValue,
  async (open) => {
    if (open) {
      opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      lock(true);
      document.addEventListener('keydown', onKey);
      await nextTick();
      panel.value?.focus({ preventScroll: true });
    } else {
      lock(false);
      document.removeEventListener('keydown', onKey);
      opener?.focus?.({ preventScroll: true });
      opener = null;
    }
  },
);

onBeforeUnmount(() => {
  if (props.modelValue) lock(false);
  document.removeEventListener('keydown', onKey);
});
</script>

<template>
  <Teleport to="body">
    <Transition name="sheet">
      <div v-if="props.modelValue" class="sheet-root">
        <div class="sheet-scrim" @click="close" />
        <div
          ref="panel"
          class="sheet"
          role="dialog"
          aria-modal="true"
          :aria-label="props.title"
          tabindex="-1"
        >
          <span class="sheet__grip" aria-hidden="true" />
          <header class="sheet__head">
            <h2 class="sheet__title">{{ props.title }}</h2>
            <button type="button" class="sheet__close" aria-label="Cerrar" @click="close">
              <Icon name="x" :size="18" />
            </button>
          </header>
          <div class="sheet__body"><slot /></div>
          <footer v-if="$slots.footer" class="sheet__foot"><slot name="footer" /></footer>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.sheet-root {
  position: fixed;
  inset: 0;
  z-index: 80;
  display: flex;
  align-items: flex-end;
  justify-content: center;
}

.sheet-scrim {
  position: absolute;
  inset: 0;
  background: var(--overlay);
}

.sheet {
  position: relative;
  width: 100%;
  max-height: 92dvh;
  display: flex;
  flex-direction: column;
  background: var(--surface);
  color: var(--text);
  border-radius: var(--radius-xl) var(--radius-xl) 0 0;
  box-shadow: var(--shadow-pop);
  outline: none;
  overflow: hidden;
}

:global(:root[data-theme='dark']) .sheet {
  border: 1px solid var(--border);
}

.sheet__grip {
  align-self: center;
  width: 40px;
  height: 4px;
  margin-top: 0.6rem;
  border-radius: var(--radius-pill);
  background: var(--border-strong, var(--border));
  flex: none;
}

.sheet__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.7rem 1rem 0.5rem 1.2rem;
  flex: none;
}

.sheet__title {
  font-size: 1.1rem;
  font-weight: 800;
  letter-spacing: -0.01em;
}

.sheet__close {
  display: grid;
  place-items: center;
  width: var(--tap);
  height: var(--tap);
  border: 0;
  border-radius: var(--radius-pill);
  background: var(--surface-2);
  color: var(--text-2);
  cursor: pointer;
}

.sheet__close:focus-visible {
  outline: 2px solid var(--accent);
}

.sheet__body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 0.25rem 1.2rem 1rem;
}

.sheet__foot {
  flex: none;
  padding: 0.75rem 1.2rem calc(0.75rem + var(--safe-bottom));
  background: var(--surface);
  box-shadow: 0 -8px 20px -16px rgba(0, 0, 0, 0.4);
}

.sheet__foot :deep(.btn-base) {
  width: 100%;
  min-height: 52px;
}

.sheet-enter-active,
.sheet-leave-active {
  transition: opacity 0.2s ease;
}

.sheet-enter-active .sheet,
.sheet-leave-active .sheet {
  transition: transform 0.25s cubic-bezier(0.2, 0.8, 0.2, 1);
}

.sheet-enter-from,
.sheet-leave-to {
  opacity: 0;
}

.sheet-enter-from .sheet,
.sheet-leave-to .sheet {
  transform: translateY(100%);
}

@media (min-width: 700px) {
  .sheet-root {
    align-items: center;
  }

  .sheet {
    width: min(560px, calc(100% - 2rem));
    border-radius: var(--radius-xl);
  }

  .sheet__grip {
    display: none;
  }

  .sheet__foot {
    padding-bottom: 0.9rem;
  }

  .sheet-enter-from .sheet,
  .sheet-leave-to .sheet {
    transform: translateY(16px) scale(0.98);
  }
}

@media (prefers-reduced-motion: reduce) {
  .sheet-enter-active .sheet,
  .sheet-leave-active .sheet {
    transition: none;
  }
}
</style>
