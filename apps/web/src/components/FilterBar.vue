<script setup lang="ts">
/**
 * Barra de filtros global: sede y rango temporal.
 *
 * Vive en el shell y no en las vistas porque el estado es compartido: cambiar
 * la sede desde el catalogo de KPIs y cambiarlo desde el tablero en vivo deben
 * afectar a ambos.
 */

import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import BottomSheet from '@/components/ui/BottomSheet.vue';
import Icon from '@/components/Icon.vue';
import { storeToRefs } from 'pinia';
import { useDataStore, RANGE_PRESETS, type RangePresetId } from '@/stores/data';

const store = useDataStore();
const { branches, branchId, presetId, customFrom, customTo } = storeToRefs(store);

const emit = defineEmits<{ change: [] }>();

const selected = computed({
  get: () => branchId.value ?? 'all',
  set: (value: string) => store.selectBranch(value === 'all' ? null : value),
});

const range = computed({
  get: () => presetId.value,
  set: (value: RangePresetId) => store.selectPreset(value),
});

/* Movil: los filtros se resumen en una sola pildora y se editan en una hoja. */
const mobile = ref(false);
const sheetOpen = ref(false);
let mq: MediaQueryList | null = null;
const syncMobile = (): void => {
  mobile.value = Boolean(mq?.matches);
};
onMounted(() => {
  mq = window.matchMedia('(max-width: 600px)');
  syncMobile();
  mq.addEventListener('change', syncMobile);
});
onBeforeUnmount(() => mq?.removeEventListener('change', syncMobile));

const summary = computed(() => {
  const preset = RANGE_PRESETS.find((p) => p.id === presetId.value)?.label ?? '';
  const range =
    presetId.value === 'custom' && customFrom.value
      ? `${customFrom.value} → ${customTo.value || customFrom.value}`
      : preset;
  const branch = branchId.value
    ? (branches.value.find((b) => b.id === branchId.value)?.name ?? 'Sede')
    : 'Todas las sedes';
  return { range, branch };
});

const usesCustom = computed(() => presetId.value === 'custom');

function onFrom(value: string): void {
  store.setCustomRange(value, customTo.value || value);
}

function onTo(value: string): void {
  store.setCustomRange(customFrom.value || value, value);
}
</script>

<template>
  <div class="filters">
    <button v-if="mobile" type="button" class="filters__summary" @click="sheetOpen = true">
      <Icon name="filter" :size="16" />
      <span class="filters__summary-text">
        <strong>{{ summary.range }}</strong>
        <small>{{ summary.branch }}</small>
      </span>
      <Icon name="chevron-down" :size="16" />
    </button>

    <component
      :is="mobile ? BottomSheet : 'div'"
      v-bind="
        mobile
          ? { modelValue: sheetOpen, 'onUpdate:modelValue': (v: boolean) => (sheetOpen = v), title: 'Filtros' }
          : { class: 'filters__body' }
      "
    >
    <div class="filters__group">
      <label class="filters__label" for="f-branch">Sede</label>
      <select id="f-branch" v-model="selected" class="filters__control">
        <option value="all">Todas las sedes</option>
        <option v-for="branch in branches" :key="branch.id" :value="branch.id">
          {{ branch.name }}
        </option>
      </select>
    </div>

    <div class="filters__group">
      <span class="filters__label">Período</span>
      <div class="filters__segmented">
        <button
          v-for="preset in RANGE_PRESETS"
          :key="preset.id"
          type="button"
          class="filters__segment"
          :class="{ 'filters__segment--active': range === preset.id }"
          @click="range = preset.id"
        >
          {{ preset.label }}
        </button>
      </div>
    </div>

    <div v-if="usesCustom" class="filters__group filters__group--dates">
      <label class="filters__label" for="f-from">Desde</label>
      <input id="f-from" class="filters__control" type="date" :value="customFrom" @change="onFrom(($event.target as HTMLInputElement).value)" />
      <label class="filters__label" for="f-to">Hasta</label>
      <input id="f-to" class="filters__control" type="date" :value="customTo" @change="onTo(($event.target as HTMLInputElement).value)" />
    </div>

    </component>

    <div class="filters__spacer" />
    <slot name="actions" :emit-change="emit" />
  </div>
</template>

<style scoped>
.filters {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 0.85rem 1.1rem;
  padding: 0.9rem 1rem;
  background: var(--surface);
  border: 1px solid transparent;
  box-shadow: var(--shadow-soft);
  border-radius: var(--radius-lg);
}

.filters__group {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  min-width: 0;
  max-width: 100%;
}

.filters__body {
  display: contents;
}

.filters__summary {
  display: flex;
  align-items: center;
  gap: 0.7rem;
  width: 100%;
  min-height: var(--tap);
  padding: 0.55rem 0.95rem;
  border: 0;
  border-radius: var(--radius-pill);
  background: var(--surface);
  box-shadow: var(--shadow-soft);
  color: var(--text);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
}

.filters__summary-text {
  flex: 1;
  display: grid;
  min-width: 0;
}

.filters__summary-text small {
  color: var(--muted);
  font-size: 0.74rem;
}

@media (max-width: 600px) {
  .filters {
    padding: 0;
    background: transparent;
    box-shadow: none;
    border-color: transparent;
    gap: 0.6rem;
  }

  .filters__segment--active {
    background: var(--accent);
    color: var(--on-accent);
  }

  .filters__group {
    flex: 1 1 100%;
    margin-bottom: 1rem;
  }

  .filters__control {
    width: 100%;
    min-height: var(--control-h);
  }

  .filters__segmented {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }

  .filters__segment {
    min-height: var(--tap);
  }
}

.filters__group--dates {
  flex-direction: row;
  align-items: center;
  gap: 0.5rem;
}

.filters__label {
  font-size: 0.64rem;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--muted);
}

.filters__control {
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--radius-pill);
  color: var(--text);
  padding: 0.55rem 0.95rem;
  min-height: var(--tap);
  font-size: 0.85rem;
  font-family: inherit;
}

.filters__control:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.filters__segmented {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(5.2rem, 1fr));
  background: var(--surface-3);
  border-radius: var(--radius-lg);
  padding: 3px;
  gap: 2px;
  max-width: 100%;
  overflow: visible;
}

.filters__segment {
  border: 0;
  background: transparent;
  color: var(--text-2);
  font-family: inherit;
  font-size: 0.8rem;
  font-weight: 600;
  padding: 0.5rem 0.9rem;
  min-height: 38px;
  border-radius: var(--radius-pill);
  cursor: pointer;
  white-space: nowrap;
}

.filters__segment:hover {
  background: var(--surface-3);
  color: var(--text);
}

.filters__segment--active {
  background: var(--ink);
  color: var(--on-ink);
  font-weight: 700;
}

.filters__spacer {
  flex: 1 1 auto;
}
</style>