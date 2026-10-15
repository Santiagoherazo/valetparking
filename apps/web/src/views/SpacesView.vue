<script setup lang="ts">
/**
 * Mapa de espacios.
 *
 * Rejilla coloreada por estado: es la forma mas rapida de ver de un vistazo si
 * hay un bloque entero de espacios libres o si la zona de mantenimiento se ha
 * comido mas de lo previsto.
 */

import { computed, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import Icon from '@/components/Icon.vue';
import PlateTag from '@/components/PlateTag.vue';
import CarTop from '@/components/CarTop.vue';
import StatusBadge from '@/components/StatusBadge.vue';
import UiButton from '@/components/ui/Button.vue';
import Card from '@/components/ui/Card.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import StatTile from '@/components/ui/StatTile.vue';
import StatRail from '@/components/ui/StatRail.vue';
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

/** Pestana de zona/planta activa ('all' = todas). */
// Por defecto se muestra la primera zona (no las 128 plazas a la vez); "Todas" sigue disponible.
const zoneTab = ref<string>('');
watch(
  zones,
  (list) => {
    const known = zoneTab.value === 'all' || list.some(([zone]) => zone === zoneTab.value);
    if (!known) zoneTab.value = list[0]?.[0] ?? 'all';
  },
  { immediate: true },
);
const visibleZones = computed(() =>
  zoneTab.value === 'all' ? zones.value : zones.value.filter(([zone]) => zone === zoneTab.value),
);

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

/** Color estable por placa para que cada auto se distinga en el plano. */
const CAR_COLORS = ['#2f6df6', '#e2342b', '#f2a900', '#16a37a', '#7a4fd6', '#ee6c2e', '#3c4552', '#d8dde6'];
function carColor(plate: string): string {
  let h = 0;
  for (const ch of plate) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return CAR_COLORS[h % CAR_COLORS.length] as string;
}

const selectedSpace = computed(() =>
  selected.value ? dataset.value.spaces.find((s) => s.id === selected.value) ?? null : null,
);
const selectedOccupant = computed(() => (selected.value ? occupantOf(selected.value) : null));
</script>

<template>
  <section class="stack">
    <Card
      :level="1"
      tone="ink"
      title="Espacios"
      icon="parking"
      :hint="`${count(spaces.length)} espacios · ${store.activeBranch?.name ?? 'Ambas sedes'}`"
    >
      <StatRail>
        <StatTile
          label="Disponibles"
          :value="count(spaces.filter((s) => s.status === 'AVAILABLE').length)"
          icon="circle-check"
          tone="ink"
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
      </StatRail>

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
          <dd><PlateTag :plate="selectedOccupant.vehicle?.plate ?? ''" size="sm" /></dd>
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

    <div v-if="zones.length > 1" class="tabs" role="tablist" aria-label="Zona o planta">
      <button
        type="button"
        role="tab"
        class="tab"
        :class="{ 'tab--on': zoneTab === 'all' }"
        :aria-selected="zoneTab === 'all'"
        @click="zoneTab = 'all'"
      >
        Todas
      </button>
      <button
        v-for="[zone, list] in zones"
        :key="zone"
        type="button"
        role="tab"
        class="tab"
        :class="{ 'tab--on': zoneTab === zone }"
        :aria-selected="zoneTab === zone"
        @click="zoneTab = zone"
      >
        Zona {{ zone }}
        <span class="tab__count">{{ list.length }}</span>
      </button>
    </div>

    <template v-if="spaces.length > 0">
      <Card
        v-for="[zone, list] in visibleZones"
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
            <span v-if="occupantOf(space.id)" class="cell__car">
              <CarTop :color="carColor(occupantOf(space.id)?.vehicle?.plate ?? space.id)" />
            </span>
            <span v-else class="cell__free" aria-hidden="true">
              <Icon v-if="space.status === 'MAINTENANCE'" name="wrench" :size="20" />
              <Icon v-else-if="space.status === 'RESERVED'" name="clock" :size="20" />
              <template v-else>P</template>
            </span>
            <span v-if="occupantOf(space.id)" class="cell__plate">
              <PlateTag :plate="occupantOf(space.id)?.vehicle?.plate ?? ''" size="sm" />
            </span>
            <span v-else class="cell__type">{{ space.spaceType.toLowerCase().slice(0, 4) }}</span>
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
  gap: 1rem;
  min-width: 0;
}

/* Tiles: 2 columnas siempre; el primero (ink) ocupa las 2. */
.stat-tiles {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.65rem;
}

.stat-tiles > :first-child {
  grid-column: span 2;
}

.stat-tiles > :first-child :deep(.stat__value) {
  font-size: 2rem;
}

@media (min-width: 760px) {
  .stat-tiles {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }

  .stat-tiles > :first-child {
    grid-column: span 1;
  }
}

/* -------------------------------- Leyenda -------------------------------- */

.legend {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.45rem;
}

.legend__item {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  min-height: 32px;
  padding: 0 0.6rem;
  border-radius: var(--radius-pill);
  background: color-mix(in srgb, var(--on-ink) 10%, transparent);
  font-size: 0.74rem;
  color: var(--on-ink);
}

.legend__item b {
  color: var(--on-ink);
  font-weight: 800;
  font-variant-numeric: tabular-nums;
}

.legend__dot {
  width: 9px;
  height: 9px;
  flex: none;
  border-radius: var(--radius-pill);
}

.legend__dot--available {
  background: var(--good);
}

.legend__dot--occupied {
  background: var(--ink);
  box-shadow: 0 0 0 1.5px var(--on-ink-muted);
}

.legend__dot--reserved {
  background: var(--info);
}

.legend__dot--maintenance {
  background: var(--bad);
}

/* ---------------------------- Pestanas en pildora -------------------------- */

.tabs {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(6.4rem, 1fr));
  gap: 0.4rem;
  overflow: visible;
  max-width: 100%;
  padding: 0.1rem 0.1rem 0.2rem;
}

.tabs::-webkit-scrollbar {
  display: none;
}

.tab {
  display: inline-flex;
  align-items: center;
  flex: none;
  gap: 0.4rem;
  min-height: var(--tap);
  padding: 0 1.05rem;
  border: 1px solid transparent;
  border-radius: var(--radius-pill);
  background: var(--surface);
  box-shadow: var(--shadow-soft);
  color: var(--text-2);
  font-family: inherit;
  font-size: 0.82rem;
  font-weight: 700;
  cursor: pointer;
}

:global(:root[data-theme='dark']) .tab {
  border-color: var(--border);
}

.tab:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.tab--on {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--on-accent);
}

.tab__count {
  font-size: 0.7rem;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  padding: 0.05rem 0.45rem;
  border-radius: var(--radius-pill);
  background: var(--surface-3);
  color: var(--text-2);
}

.tab--on .tab__count {
  background: var(--on-accent);
  color: var(--accent-text);
}

/* -------------------------------- Filtro --------------------------------- */

.filters {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 0.6rem;
}

.filters__field {
  flex: 1 1 200px;
}

.filters__select {
  height: var(--tap);
  border-radius: var(--radius-pill);
  padding-left: 1rem;
}

/* -------------------------------- Detalle -------------------------------- */

.detail {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.65rem;
  margin: 0;
}

.detail__pair {
  min-width: 0;
  padding: 0.7rem 0.8rem;
  border-radius: var(--radius-md);
  background: var(--surface-2);
}

.detail__pair dt {
  font-size: 0.64rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--muted);
}

.detail__pair dd {
  margin: 0.25rem 0 0;
  font-size: 0.86rem;
  font-weight: 700;
  color: var(--text);
}

/* ----------------------------- Mapa de plazas ----------------------------- */

.cells {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.55rem;
}

@media (min-width: 560px) {
  .cells {
    grid-template-columns: repeat(auto-fill, minmax(104px, 1fr));
  }
}

/* Plaza de parqueo: lineas discontinuas como en un plano real. */
.cell {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: space-between;
  gap: 0.3rem;
  aspect-ratio: 3 / 4;
  min-height: 7.5rem;
  min-width: 44px;
  padding: 0.5rem 0.4rem 0.55rem;
  border-radius: var(--radius-md);
  border: 2px dashed var(--border-strong);
  background: var(--surface-2);
  color: var(--text);
  cursor: pointer;
  transition: transform 0.1s ease;
}

.cell:hover {
  transform: translateY(-1px);
}

.cell:focus-visible,
.cell--selected {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.cell--selected {
  background: var(--accent-soft);
  border-style: solid;
  border-color: var(--accent);
}

.cell__code {
  align-self: flex-start;
  font-size: 0.74rem;
  font-weight: 800;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}

.cell__car {
  flex: 1;
  min-height: 0;
  width: 52%;
  display: flex;
}

.cell__free {
  flex: 1;
  display: grid;
  place-items: center;
  font-size: 1.5rem;
  font-weight: 800;
  color: var(--good);
  opacity: 0.85;
}

.cell__plate {
  display: flex;
  max-width: 100%;
}

.cell__plate :deep(.plate) {
  font-size: 0.6rem;
  padding: 0.16rem 0.3rem;
  letter-spacing: 0.03em;
  border-width: 1.5px;
}

.cell__type {
  font-size: 0.62rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
}

.cell--available {
  background: var(--surface);
  border-color: var(--good-line);
}

.cell--occupied {
  background: var(--surface);
  border-color: var(--border);
  border-style: solid;
  box-shadow: var(--shadow-soft);
}

.cell--reserved {
  background: var(--info-soft);
  border-color: var(--info-line);
}

.cell--reserved .cell__free {
  color: var(--info);
}

.cell--maintenance {
  background: var(--bad-soft);
  border-color: var(--bad-line);
}

.cell--maintenance .cell__free {
  color: var(--bad);
}
</style>
