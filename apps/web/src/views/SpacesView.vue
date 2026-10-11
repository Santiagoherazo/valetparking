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
import Icon from '@/components/Icon.vue';
import StatusBadge from '@/components/StatusBadge.vue';
import UiButton from '@/components/ui/Button.vue';
import Card from '@/components/ui/Card.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import StatTile from '@/components/ui/StatTile.vue';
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

// Los tipos del selector salen de la sede activa (no de todo el dataset), para
// no ofrecer un tipo que esa sede no tiene. Se ignora `typeFilter` para que las
// opciones no desaparezcan al elegir una.
const spaceTypes = computed(() => [
  ...new Set(
    dataset.value.spaces
      .filter((s) => !branchId.value || s.branchId === branchId.value)
      .map((s) => s.spaceType),
  ),
].sort());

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
    <Card
      :level="1"
      title="Espacios"
      icon="parking"
      :hint="`${count(spaces.length)} espacios · ${store.activeBranch?.name ?? 'Ambas sedes'}`"
    >
      <div class="stat-tiles">
        <StatTile
          label="Disponibles"
          :value="count(spaces.filter((s) => s.status === 'AVAILABLE').length)"
          icon="circle-check"
          tone="good"
        />
        <StatTile
          label="Ocupados"
          :value="count(spaces.filter((s) => s.status === 'OCCUPIED').length)"
          icon="car"
          tone="warn"
        />
        <StatTile
          label="Reservados"
          :value="count(spaces.filter((s) => s.status === 'RESERVED').length)"
          icon="clock"
        />
        <StatTile
          label="Mantenimiento"
          :value="count(spaces.filter((s) => s.status === 'MAINTENANCE').length)"
          icon="wrench"
          tone="bad"
        />
      </div>

      <template #actions>
        <div class="legend" aria-label="Leyenda de estados">
          <span v-for="[status, total] in summary" :key="status" class="legend__item">
            <span class="legend__dot" :class="`legend__dot--${status.toLowerCase()}`" />
            <StatusBadge :status="status" />
            <b class="mono">{{ total }}</b>
          </span>
        </div>
      </template>
    </Card>

    <Card :level="2" icon="filter" title="Filtro por tipo" hint="La sede se cambia en la barra superior">
      <div class="filters">
        <label class="field filters__field" for="type">
          <span class="field__label">Tipo</span>
          <select id="type" v-model="typeFilter" class="input filters__select">
            <option value="all">Todos</option>
            <option v-for="t in spaceTypes" :key="t" :value="t">{{ t.toLowerCase() }}</option>
          </select>
        </label>
        <UiButton
          v-if="typeFilter !== 'all'"
          icon="refresh"
          size="sm"
          variant="outline"
          @click="typeFilter = 'all'"
        >
          Ver todos los tipos
        </UiButton>
      </div>
    </Card>

    <Card
      v-if="selectedSpace"
      :level="2"
      icon="pin"
      :title="`Espacio ${selectedSpace.code}`"
      :hint="`Zona ${selectedSpace.zone} · planta ${selectedSpace.floor}`"
    >
      <template #actions>
        <UiButton icon="x" size="sm" variant="ghost" aria-label="Cerrar el detalle del espacio" @click="selected = null">
          Cerrar
        </UiButton>
      </template>

      <dl class="detail">
        <div class="detail__pair">
          <dt>Zona</dt>
          <dd>{{ selectedSpace.zone }} · planta {{ selectedSpace.floor }}</dd>
        </div>
        <div class="detail__pair">
          <dt>Tipo</dt>
          <dd>{{ selectedSpace.spaceType.toLowerCase() }}</dd>
        </div>
        <div class="detail__pair">
          <dt>Estado</dt>
          <dd><StatusBadge :status="selectedSpace.status" /></dd>
        </div>
        <div v-if="selectedOccupant" class="detail__pair">
          <dt>Placa</dt>
          <dd class="mono">{{ selectedOccupant.vehicle?.plate }}</dd>
        </div>
        <div v-if="selectedOccupant" class="detail__pair">
          <dt>Ticket</dt>
          <dd class="mono">{{ selectedOccupant.op.ticketCode }}</dd>
        </div>
      </dl>

      <EmptyState
        v-if="!selectedOccupant"
        compact
        icon="parking"
        title="Sin vehículo estacionado"
        hint="El espacio esta libre: se puede asignar en la consola de parqueo."
      />
    </Card>

    <template v-if="spaces.length > 0">
      <Card
        v-for="[zone, list] in zones"
        :key="zone"
        :level="2"
        icon="boxes"
        :title="`Zona ${zone}`"
        :hint="`${list.length} espacios`"
      >
        <div class="cells">
          <button
            v-for="space in list"
            :key="space.id"
            type="button"
            class="cell"
            :class="[`cell--${space.status.toLowerCase()}`, { 'cell--selected': space.id === selected }]"
            :title="`${space.code} · ${space.spaceType.toLowerCase()} · ${space.status.toLowerCase()}`"
            :aria-label="`Espacio ${space.code}, tipo ${space.spaceType.toLowerCase()}, estado ${space.status.toLowerCase()}`"
            :aria-pressed="space.id === selected"
            @click="selected = space.id === selected ? null : space.id"
          >
            <span class="cell__code">{{ space.code }}</span>
            <span v-if="occupantOf(space.id)" class="cell__plate mono">
              {{ occupantOf(space.id)?.vehicle?.plate }}
            </span>
            <span v-else class="cell__type">{{ space.spaceType.toLowerCase().slice(0, 4) }}</span>
            <span class="cell__mark" aria-hidden="true">
              <Icon v-if="space.status === 'AVAILABLE'" name="circle-check" :size="12" />
              <Icon v-else-if="space.status === 'OCCUPIED'" name="car" :size="12" />
              <Icon v-else-if="space.status === 'RESERVED'" name="clock" :size="12" />
              <Icon v-else name="wrench" :size="12" />
            </span>
          </button>
        </div>
      </Card>
    </template>

    <EmptyState
      v-else
      title="Ningún espacio coincide con el filtro"
      hint="Cambia el tipo de espacio o selecciona otra sede en la barra superior."
      icon="parking"
      tone="warn"
    >
      <UiButton icon="refresh" size="sm" variant="primary" @click="typeFilter = 'all'">
        Ver todos los tipos
      </UiButton>
    </EmptyState>
  </section>
</template>

<style scoped>
.stack {
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
}

.stat-tiles {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(178px, 1fr));
  gap: 0.7rem;
}

/* -------------------------------- Leyenda -------------------------------- */

.legend {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.7rem;
}

.legend__item {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.74rem;
  color: var(--text-2);
}

.legend__item b {
  color: var(--text);
  font-weight: 600;
}

.legend__dot {
  width: 8px;
  height: 8px;
  flex: none;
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

/* -------------------------------- Filtro --------------------------------- */

.filters {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 0.6rem;
}

.filters__field {
  flex: 0 1 220px;
}

.filters__select {
  height: 2.2rem;
}

/* -------------------------------- Detalle -------------------------------- */

.detail {
  display: flex;
  flex-wrap: wrap;
  gap: 1.1rem 1.6rem;
  margin: 0;
}

.detail__pair {
  min-width: 8rem;
}

.detail__pair dt {
  font-size: 0.64rem;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--muted);
}

.detail__pair dd {
  margin: 0.2rem 0 0;
  font-size: 0.82rem;
  color: var(--text);
}

/* ----------------------------- Rejilla de plano --------------------------- */

.cells {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(104px, 1fr));
  gap: 0.4rem;
}

.cell {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  align-items: flex-start;
  min-height: 3.3rem;
  padding: 0.5rem 0.55rem;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--surface);
  cursor: pointer;
  text-align: left;
  transition:
    transform 0.1s ease,
    border-color 0.15s ease;
}

.cell:hover {
  transform: translateY(-1px);
}

.cell:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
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
  opacity: 0.9;
}

.cell__type {
  font-size: 0.62rem;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  opacity: 0.75;
}

/* Glifo por estado: el color solo nunca es la unica senal. */
.cell__mark {
  position: absolute;
  top: 0.4rem;
  right: 0.4rem;
  display: flex;
  opacity: 0.85;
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