<script setup lang="ts">
/**
 * Selector con búsqueda: reemplazo de `<select>` para listas largas (clientes,
 * vehículos, órdenes, personal). Se escribe para filtrar, se navega con
 * flechas y se confirma con Enter; el ratón también sirve.
 *
 * Mantiene el contrato de v-model de un select normal (string) y reemite
 * `change` al elegir, para no romper los `@change` que ya existían.
 */
import { computed, ref, watch } from 'vue';
import Icon from '@/components/Icon.vue';

export interface SearchOption {
  value: string;
  label: string;
  hint?: string;
}

const props = withDefaults(
  defineProps<{
    modelValue: string;
    options: SearchOption[];
    placeholder?: string;
    disabled?: boolean;
    ariaLabel?: string;
    /** Etiqueta de la opción vacía («Sin asignar»). Vacío = no ofrecer vacío. */
    emptyLabel?: string;
    noMatchLabel?: string;
  }>(),
  {
    placeholder: 'Buscar…',
    disabled: false,
    ariaLabel: '',
    emptyLabel: '',
    noMatchLabel: 'Sin coincidencias',
  },
);

const emit = defineEmits<{
  'update:modelValue': [value: string];
  change: [value: string];
}>();

const open = ref(false);
const query = ref('');
const active = ref(0);

const allOptions = computed<SearchOption[]>(() =>
  props.emptyLabel ? [{ value: '', label: props.emptyLabel }, ...props.options] : props.options,
);

const selected = computed(() => props.options.find((o) => o.value === props.modelValue) ?? null);

const display = computed(() => {
  if (open.value) return query.value;
  return selected.value?.label ?? (props.modelValue || '');
});

const clearable = computed(() => props.emptyLabel !== '' && props.modelValue !== '');

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase();
  if (!q) return allOptions.value;
  return allOptions.value.filter(
    (o) => o.label.toLowerCase().includes(q) || (o.hint?.toLowerCase().includes(q) ?? false),
  );
});

watch(open, (value) => {
  if (value) {
    query.value = '';
    active.value = 0;
  }
});

function openList(): void {
  if (props.disabled) return;
  open.value = true;
}

function choose(option: SearchOption): void {
  emit('update:modelValue', option.value);
  emit('change', option.value);
  open.value = false;
  query.value = '';
}

function clear(): void {
  choose({ value: '', label: props.emptyLabel });
}

function onInput(event: Event): void {
  query.value = (event.target as HTMLInputElement).value;
  open.value = true;
  active.value = 0;
}

function onKey(event: KeyboardEvent): void {
  if (!open.value) {
    if (event.key === 'ArrowDown' || event.key === 'Enter') {
      openList();
      event.preventDefault();
    }
    return;
  }
  if (event.key === 'ArrowDown') {
    active.value = Math.min(active.value + 1, filtered.value.length - 1);
    event.preventDefault();
  } else if (event.key === 'ArrowUp') {
    active.value = Math.max(active.value - 1, 0);
    event.preventDefault();
  } else if (event.key === 'Enter') {
    const option = filtered.value[active.value];
    if (option) choose(option);
    event.preventDefault();
  } else if (event.key === 'Escape') {
    open.value = false;
    event.preventDefault();
  }
}

/** El blur cierra con un pequeño retardo para que el click de la opción gane. */
function onBlur(): void {
  window.setTimeout(() => {
    open.value = false;
  }, 120);
}
</script>

<template>
  <div class="cs">
    <input
      class="input cs__input"
      type="text"
      role="combobox"
      autocomplete="off"
      :value="display"
      :placeholder="placeholder"
      :disabled="disabled"
      :aria-label="ariaLabel"
      :aria-expanded="open"
      aria-autocomplete="list"
      @input="onInput"
      @focus="openList"
      @keydown="onKey"
      @blur="onBlur"
    />
    <button
      v-if="clearable"
      type="button"
      class="cs__clear"
      tabindex="-1"
      aria-label="Limpiar selección"
      @mousedown.prevent
      @click="clear"
    >
      <Icon name="x" :size="13" />
    </button>
    <Icon class="cs__caret" name="chevron-down" :size="14" />

    <ul v-if="open" class="cs__list" role="listbox">
      <li v-if="!filtered.length" class="cs__empty">{{ noMatchLabel }}</li>
      <li
        v-for="(option, index) in filtered"
        :key="option.value || '__empty__'"
        class="cs__opt"
        :class="{ 'cs__opt--on': index === active, 'cs__opt--picked': option.value === modelValue }"
        role="option"
        :aria-selected="option.value === modelValue"
        @mousedown.prevent="choose(option)"
      >
        <span class="cs__opt-label">{{ option.label }}</span>
        <span v-if="option.hint" class="cs__opt-hint">{{ option.hint }}</span>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.cs {
  position: relative;
  display: block;
}

.cs__input {
  width: 100%;
  min-height: var(--tap);
  padding-right: 2.6rem;
  border-radius: var(--radius-pill);
  text-overflow: ellipsis;
}

.cs__caret {
  position: absolute;
  top: 50%;
  right: 0.9rem;
  transform: translateY(-50%);
  color: var(--muted);
  pointer-events: none;
}

.cs__clear {
  position: absolute;
  top: 50%;
  right: 2.2rem;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.5rem;
  height: 1.5rem;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: var(--surface-3);
  color: var(--text-2);
  cursor: pointer;
}

.cs__clear:hover {
  color: var(--text);
}

.cs__list {
  position: absolute;
  z-index: 40;
  left: 0;
  right: 0;
  top: calc(100% + 6px);
  max-height: min(16rem, 50dvh);
  overflow-y: auto;
  margin: 0;
  padding: 0.35rem;
  list-style: none;
  background: var(--surface);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-pop);
}

.cs__opt {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
  justify-content: center;
  min-height: var(--tap);
  padding: 0.4rem 0.75rem;
  border-radius: var(--radius-md);
  cursor: pointer;
}

.cs__opt--on {
  background: var(--surface-3);
}

.cs__opt--picked .cs__opt-label {
  font-weight: 600;
}

.cs__opt-label {
  font-size: 0.9rem;
  color: var(--text);
}

.cs__opt-hint,
.cs__empty {
  font-size: 0.72rem;
  color: var(--muted);
}

.cs__empty {
  padding: 0.7rem 0.75rem;
}

:root[data-theme='dark'] .cs__list {
  border: 1px solid var(--border);
}
</style>
