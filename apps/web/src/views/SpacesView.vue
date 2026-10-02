<script setup lang="ts">
/**
 * Mapa de espacios.
 *
 * Rejilla coloreada por estado: es la forma mas rapida de ver de un vistazo si
 * hay un bloque entero de espacios libres o si la zona de mantenimiento se ha
 * comido mas de lo previsto.
 */

import { computed, ref } from 'vue';
import { storeToRefs } from 'pinia';
import StatusBadge from '@/components/StatusBadge.vue';
import { useDataStore } from '@/stores/data';
import { count } from '@/lib/format';

const store = useDataStore();
const { dataset, branchId } = storeToRefs(store);

const typeFilter = ref<string>('all');
const selected = ref<string | null>(null);

const spaces = computed(() =>
  dataset.value.spaces
    .filter((s) => !branchId.value || s.branchId === branchId.value)
    .filter((s) => typeFilter.value === 'all' || s.spaceType === typeFilter.value),
);

const spaceTypes = computed(() => [...new Set(dataset.value.spaces.map((s) => s.spaceType))].sort());

/** Agrupa por zona para que el plano refleje la organizacion fisica. */
const zones = computed(() => {
  const groups = new Map<string, typeof spaces.value>();
  for (const space of spaces.value) {
    const list = groups.get(space.zone);
    if (list) list.push(space);
    else groups.set(space.zone, [space]);
  }
  return [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]));
});

const summary = computed(() => {
  const counts = new Map<string, number>();
  for (const space of spaces.value) {
    counts.set(space.status, (counts.get(space.status) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
});

/** Vehiculo que ocupa un espacio, si lo hay. */
const occupantOf = (spaceId: string) => {
  const op = dataset.value.parkingOperations.find(
    (o) => o.parkingSpaceId === spaceId && o.exitAt === null,
  );
  if (!op) return null;
  const vehicle = dataset.value.vehicles.find((v) => v.id === op.vehicleId);
  return { op, vehicle };
};

const selectedSpace = computed(() =>
  selected.value ? dataset.value.spaces.find((s) => s.id === selected.value) ?? null : null,
);
const selectedOccupant = computed(() => (selected.value ? occupantOf(selected.value) : null));
</script>

<template>
  <section class="stack">
    <article class="card">
      <header class="card__head">
        <h2>{{ count(spaces.length) }} espacios</h2>
        <span class="card__hint">{{ store.activeBranch?.name ?? 'Ambas sedes' }}</span>
      </header>

      <div class="legend">
        <span v-for="[status, total] in summary" :key="status" class="legend__item">
          <span class="legend__dot" :class="`legend__dot--${status.toLowerCase()}`" />
          <StatusBadge :status="status" />
          <b>{{ total }}</b>
        </span>
      </div>

      <div class="toolbar">
        <label class="toolbar__label" for="type">Tipo</label>
        <select id="type" v-model="typeFilter" class="toolbar__select">
          <option value="all">Todos</option>
          <option v-for="t in spaceTypes" :key="t" :value="t">{{ t.toLowerCase() }}</option>
        </select>
      </div>
    </article>

    <div v-if="selectedSpace" class="card detail">
      <header class="card__head">
        <h2>Espacio {{ selectedSpace.code }}</h2>
        <button type="button" class="detail__close" @click="selected = null">Cerrar</button>
      </header>
      <dl class="detail__list">
        <div><dt>Zona</dt><dd>{{ selectedSpace.zone }} · planta {{ selectedSpace.floor }}</dd></div>
        <div><dt>Tipo</dt><dd>{{ selectedSpace.spaceType.toLowerCase() }}</dd></div>
        <div><dt>Estado</dt><dd><StatusBadge :status="selectedSpace.status" /></dd></div>
        <div v-if="selectedOccupant">
          <dt>Placa</dt>
          <dd class="mono">{{ selectedOccupant.vehicle?.plate }}</dd>
        </div>
        <div v-if="selectedOccupant">
          <dt>Ticket</dt>
          <dd class="mono">{{ selectedOccupant.op.ticketCode }}</dd>
        </div>
      </dl>
    </div>

    <p v-if="spaces.length === 0" class="empty">Ningun espacio coincide con el filtro.</p>

    <div v-for="[zone, list] in zones" v-else :key="zone" class="zone">
      <div class="section-title">
        <h2>Zona {{ zone }}</h2>
        <span>{{ list.length }} espacios</span>
      </div>
      <div class="grid-grid">
        <button
          v-for="space in list"
          :key="space.id"
          type="button"
          class="cell"
          :class="[`cell--${space.status.toLowerCase()}`, { 'cell--selected': space.id === selected }]"
          :title="`${space.code} · ${space.spaceType.toLowerCase()} · ${space.status.toLowerCase()}`"
          @click="selected = space.id === selected ? null : space.id"
        >
          <span class="cell__code">{{ space.code }}</span>
          <span v-if="occupantOf(space.id)" class="cell__plate mono">
            {{ occupantOf(space.id)?.vehicle?.plate }}
          </span>
          <span v-else class="cell__type">{{ space.spaceType.toLowerCase().slice(0, 4) }}</span>
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.stack {
  display: flex;
  flex-direction: column;
  gap: 0.9rem;
}

.legend {
  display: flex;
  flex-wrap: wrap;
  gap: 0.9rem;
  margin-bottom: 0.8rem;
}

.legend__item {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.76rem;
  color: var(--text-2);
}

.legend__dot {
  width: 8px;
  height: 8px;
  border-radius: 2px;
}

.legend__dot--available {
  background: var(--good);
}

.legend__dot--occupied {
  background: var(--warn);
}

.legend__dot--reserved {
  background: var(--info);
}

.legend__dot--maintenance {
  background: var(--bad);
}

.toolbar {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.toolbar__label {
  font-size: 0.66rem;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--muted);
}

.toolbar__select {
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: 6px;
  color: var(--text);
  padding: 0.35rem 0.5rem;
  font-size: 0.8rem;
  font-family: inherit;
}

.detail {
  border-color: var(--accent);
}

.detail__close {
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: 5px;
  color: var(--text-2);
  font-size: 0.72rem;
  padding: 0.25rem 0.5rem;
  cursor: pointer;
}

.detail__list {
  display: flex;
  flex-wrap: wrap;
  gap: 1.4rem;
  margin: 0;
}

.detail__list dt {
  font-size: 0.64rem;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
}

.detail__list dd {
  margin: 0.15rem 0 0;
  font-size: 0.82rem;
  color: var(--text);
}

.zone {
  margin-bottom: 0.4rem;
}

.grid-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
  gap: 0.4rem;
}

.cell {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  align-items: flex-start;
  padding: 0.5rem 0.55rem;
  border-radius: 7px;
  border: 1px solid var(--border);
  background: var(--surface);
  cursor: pointer;
  text-align: left;
  transition: transform 0.1s ease;
}

.cell:hover {
  transform: translateY(-1px);
}

.cell--selected {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.cell__code {
  font-family: var(--mono);
  font-size: 0.82rem;
  font-weight: 600;
}

.cell__plate {
  font-size: 0.66rem;
  opacity: 0.85;
}

.cell__type {
  font-size: 0.62rem;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  opacity: 0.6;
}

.cell--available {
  border-color: var(--good-line);
  background: var(--good-soft);
  color: var(--good);
}

.cell--occupied {
  border-color: var(--warn-line);
  background: var(--warn-soft);
  color: var(--warn);
}

.cell--reserved {
  border-color: var(--info-line);
  background: var(--info-soft);
  color: var(--info);
}

.cell--maintenance {
  border-color: var(--bad-line);
  background: var(--bad-soft);
  color: var(--bad);
}
</style>