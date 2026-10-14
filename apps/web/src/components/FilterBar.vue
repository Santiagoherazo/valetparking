<script setup lang="ts">
/**
 * Barra de filtros global: sede y rango temporal.
 *
 * Vive en el shell y no en las vistas porque el estado es compartido: cambiar
 * la sede desde el catalogo de KPIs y cambiarlo desde el tablero en vivo deben
 * afectar a ambos.
 */

import { computed } from 'vue';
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

@media (max-width: 600px) {
  .filters {
    padding: 0;
    background: transparent;
    box-shadow: none;
    border-color: transparent;
    gap: 0.6rem;
  }

  .filters__label {
    display: none;
  }

  .filters__segment--active {
    background: var(--accent);
    color: var(--on-accent);
  }

  .filters__segmented {
    background: var(--surface);
    box-shadow: var(--shadow-soft);
  }

  .filters__control {
    background: var(--surface);
    box-shadow: var(--shadow-soft);
    border-color: transparent;
  }

  .filters__group {
    flex: 1 1 100%;
  }

  .filters__control {
    width: 100%;
  }

  .filters__segmented {
    scrollbar-width: none;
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
  display: flex;
  background: var(--surface-3);
  border-radius: var(--radius-pill);
  padding: 3px;
  gap: 2px;
  max-width: 100%;
  overflow-x: auto;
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