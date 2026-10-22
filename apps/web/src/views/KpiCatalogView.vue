<script setup lang="ts">
/**
 * Catalogo de los 112 KPIs.
 *
 * Cada indicador se calcula en el navegador contra el dataset de la demo, asi
 * que el valor refleja los filtros de sede y periodo activos en la barra
 * superior.
 */

import { computed, ref } from 'vue';
import { storeToRefs } from 'pinia';
import type { EChartsOption } from 'echarts';
import { VISIBLE_KPIS, KPI_CATEGORIES, FREQUENCY_LABELS } from '@valetparking/shared';
import EChart from '@/components/EChart.vue';
import KpiCard from '@/components/KpiCard.vue';
import Card from '@/components/ui/Card.vue';
import UiButton from '@/components/ui/Button.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import { useDataStore } from '@/stores/data';
import { barOption } from '@/lib/chart-theme';
import { count } from '@/lib/format';

const store = useDataStore();
const { kpis, rangeLabel } = storeToRefs(store);

const search = ref('');
const category = ref<string>('all');
const layout = ref<'grid' | 'table'>('grid');

/**
 * Indicadores donde subir es malo.
 *
 * El catalogo no lo declara, asi que se documenta aqui de forma explicita: sin
 * esta lista el tablero marcaria en verde el aumento de cancelaciones o de
 * siniestros.
 */
const LOWER_IS_BETTER = new Set([
  'O04', 'O05', 'I04', 'I05', 'I06', 'I07', 'I08', 'I11', 'D01', 'D02', 'D03', 'D04', 'D05',
  'D06', 'D07', 'D08', 'P06', 'P15', 'S06', 'V06', 'F13', 'F15', 'C06', 'C13',
]);

const filtered = computed(() => {
  const term = search.value.trim().toLowerCase();
  return VISIBLE_KPIS.filter((definition) => {
    if (category.value !== 'all' && definition.category !== category.value) return false;
    if (!term) return true;
    return (
      definition.id.toLowerCase().includes(term) ||
      definition.name.toLowerCase().includes(term) ||
      definition.formula.toLowerCase().includes(term) ||
      definition.sources.some((s) => s.toLowerCase().includes(term))
    );
  });
});

const rows = computed(() =>
  filtered.value.map((definition) => {
    const computed_ = kpis.value[definition.id];
    return {
      definition,
      value: computed_?.value ?? null,
      unit: computed_?.unit ?? 'COUNT',
      previous: computed_?.previous ?? null,
      deltaPct: computed_?.deltaPct ?? null,
      breakdown: computed_?.breakdown ?? null,
    };
  }),
);

const byCategory = computed(() => {
  const groups = new Map<string, typeof rows.value>();
  for (const row of rows.value) {
    const code = row.definition.category;
    const list = groups.get(code);
    if (list) list.push(row);
    else groups.set(code, [row]);
  }
  return groups;
});

const withValue = computed(() => rows.value.filter((r) => r.value !== null).length);

/** Fila enriquecida con su serie de desglose, cuando la tiene. */
type Row = (typeof rows.value)[number];

/** Separa las filas de una categoría en escalares y desgloses. */
function splitCategory(list: Row[] | undefined): { scalars: Row[]; breakdowns: Row[] } {
  const scalars: Row[] = [];
  const breakdowns: Row[] = [];
  for (const row of list ?? []) {
    if (row.breakdown && row.breakdown.length > 0) breakdowns.push(row);
    else scalars.push(row);
  }
  return { scalars, breakdowns };
}

/** Categorías no vacías con sus filas ya separadas. */
const categories = computed(() =>
  KPI_CATEGORIES.filter((c) => byCategory.value.has(c.code)).map((c) => ({
    ...c,
    ...splitCategory(byCategory.value.get(c.code)),
    count: byCategory.value.get(c.code)!.length,
  })),
);

/** Opción de barras para un KPI de desglose, con su unidad propia. */
function breakdownOption(entries: { label: string; value: number; unit: string }[]): EChartsOption {
  const unit = entries[0]?.unit ?? 'COUNT';
  const fmt =
    unit === 'CURRENCY'
      ? (v: number) => `$${count(Math.round(v))}`
      : (v: number) => String(v);
  return barOption(
    entries.map((e) => e.label),
    [{ name: 'Valor', data: entries.map((e) => e.value) }],
    fmt,
  );
}

function formatted(value: number | null, unit: string): string {
  if (value === null) return 'n/d';
  if (unit === 'CURRENCY') return `$${count(value)}`;
  if (unit === 'PERCENT') return `${value}%`;
  if (unit === 'MINUTES') return `${count(value)} min`;
  if (unit === 'HOURS') return `${value} h`;
  if (unit === 'SCORE') return `${value} / 5`;
  return String(value);
}

/** Título de un grupo de desglose, o `null` si la serie está vacía. */
function breakdownTitle(entries: { label: string; value: number; unit: string }[]): string | null {
  if (entries.length === 0) return null;
  const unit = entries[0]?.unit;
  if (unit === 'CURRENCY') return 'Ingreso por grupo';
  if (unit === 'PERCENT') return 'Porcentaje por grupo';
  if (unit === 'SCORE') return 'Promedio por grupo';
  return 'Cantidad por grupo';
}

</script>

<template>
  <section class="stack">
    <Card :level="1" tone="ink" title="Catalogo de KPIs" icon="file" hint="Explora los indicadores disponibles">
      <div class="catalog-header">
        <div class="catalog-stats">
          <span class="stat">{{ rows.length }} de {{ VISIBLE_KPIS.length }} indicadores</span>
          <span class="stat">{{ withValue }} con valor</span>
          <span class="stat">{{ store.activeBranch?.name ?? 'Todas las sedes' }}</span>
          <span class="stat">{{ rangeLabel }}</span>
        </div>
      </div>

      <div class="filters">
        <div class="search">
          <input
            v-model="search"
            class="search__input"
            type="search"
            placeholder="Buscar por nombre, fórmula, tabla o ID"
            aria-label="Buscar indicadores"
          />
        </div>

        <select v-model="category" class="cat-select" aria-label="Categoría">
          <option value="all">Todas las categorías</option>
          <option v-for="c in KPI_CATEGORIES" :key="c.code" :value="c.code">{{ c.label }}</option>
        </select>

        <div class="filter-group filter-group--layout">
          <UiButton
            variant="outline"
            size="sm"
            :class="layout === 'grid' ? 'own-chip--active' : ''"
            @click="layout = 'grid'"
          >Tarjetas</UiButton>
          <UiButton
            variant="outline"
            size="sm"
            :class="layout === 'table' ? 'own-chip--active' : ''"
            @click="layout = 'table'"
          >Tabla</UiButton>
        </div>
      </div>
    </Card>

    <EmptyState
      v-if="rows.length === 0"
      title="Ningún indicador coincide con la búsqueda"
      hint="Ajusta los filtros o el término de búsqueda"
      icon="search"
      tone="neutral"
    />

    <template v-else-if="layout === 'grid'">
      <div v-for="c in categories" :key="c.code" class="group">
        <Card :level="2" :title="c.label" :hint="c.code + ' · ' + c.count + ' indicadores'" icon="boxes">
          <p class="section-note">{{ c.description }}</p>
          <div class="kpi-grid kpi-tiles">
            <KpiCard
              v-for="row in c.scalars"
              :key="row.definition.id"
              :definition="row.definition"
              :value="row.value"
              :unit="row.unit"
              :previous="row.previous"
              :delta-pct="row.deltaPct"
              :higher-is-better="!LOWER_IS_BETTER.has(row.definition.id)"
              compact
            />
          </div>
          <div
            v-for="row in c.breakdowns"
            :key="row.definition.id"
            class="breakdown"
          >
            <p class="breakdown__title">
              <span class="mono breakdown__id">{{ row.definition.id }}</span>
              {{ row.definition.name }} · {{ breakdownTitle(row.breakdown!) }}
            </p>
            <EChart :option="breakdownOption(row.breakdown!)" height="220px" />
          </div>
        </Card>
      </div>
    </template>

    <Card v-else :level="2" title="Tabla de KPIs" icon="clipboard" flush>
      <div class="table-wrap">
        <table class="table--dense">
          <thead>
            <tr>
              <th>Id</th>
              <th>Indicador</th>
              <th>Categoría</th>
              <th>Fórmula</th>
              <th>Fuentes</th>
              <th>Frecuencia</th>
              <th class="num">Valor</th>
              <th class="num">Anterior</th>
              <th class="num">Var.</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in rows" :key="row.definition.id">
              <td class="mono">{{ row.definition.id }}</td>
              <td class="cell-name">{{ row.definition.name }}</td>
              <td>{{ KPI_CATEGORIES.find((c) => c.code === row.definition.category)?.label }}</td>
              <td class="cell-formula mono">{{ row.definition.formula }}</td>
              <td class="mono cell-sources">{{ row.definition.sources.join(', ') }}</td>
              <td>{{ FREQUENCY_LABELS[row.definition.frequency] }}</td>
              <td class="num cell-strong mono">{{ formatted(row.value, row.unit) }}</td>
              <td class="num mono">{{ formatted(row.previous, row.unit) }}</td>
              <td class="num mono">
                <span v-if="row.deltaPct !== null" :class="row.deltaPct >= 0 ? 'pos' : 'neg'">
                  {{ row.deltaPct > 0 ? '+' : '' }}{{ row.deltaPct }}%
                </span>
                <span v-else class="cell-sub">—</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </Card>
  </section>
</template>

<style scoped>
.stack {
  display: flex;
  flex-direction: column;
  gap: 1rem;
  min-width: 0;
}

.catalog-header {
  margin-bottom: 0.75rem;
}

.catalog-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  font-size: 0.75rem;
}

/* Datos del ink: pildoras translucidas sobre la tarjeta oscura. */
.stat {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  padding: 0.3rem 0.75rem;
  background: var(--ink-2);
  border: 0;
  border-radius: var(--radius-pill);
  color: var(--on-ink);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.filters {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 0.6rem;
}

.search {
  width: 100%;
}

.search__input {
  width: 100%;
  min-height: var(--tap);
  background: var(--surface);
  border: 0;
  border-radius: var(--radius-pill);
  color: var(--text);
  padding: 0 1.1rem;
  font-size: 0.86rem;
  font-family: inherit;
}

.search__input:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}

/* Pildoras desplazables en horizontal dentro de su fila. */
.filter-group {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(6.4rem, 1fr));
  gap: 0.4rem;
  overflow: visible;
  max-width: 100%;
}

.filter-group::-webkit-scrollbar {
  display: none;
}

.filter-group > * {
  flex: none;
}

/* La clase llega por el prop `class` de UiButton, de ahi el prefijo own. */
.own-chip--active {
  background: var(--accent);
  color: var(--on-accent);
  border-color: var(--accent-text);
  font-weight: 700;
}

.section-note {
  font-size: 0.76rem;
  color: var(--muted);
  margin-top: 0;
  margin-bottom: 0.25rem;
}

.group {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

/* KPIs: siempre 2 columnas en movil. */
.kpi-tiles {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.65rem;
}

@media (min-width: 760px) {
  .kpi-tiles {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}

/* Tabla: scroll horizontal dentro de .table-wrap. */
.table-wrap {
  margin: 0.2rem 0.85rem 0.9rem;
  border: 0;
  border-radius: var(--radius-md);
  background: var(--surface-2);
  max-width: 100%;
}

.table--dense {
  min-width: 900px;
}

.table--dense thead th {
  background: var(--surface-3);
  border-bottom: 0;
}

.table--dense tbody td {
  border-bottom: 1px solid var(--surface-3);
}

.table--dense tbody tr {
  height: var(--tap);
}

.table--dense td,
.table--dense th {
  padding: 0.4rem 0.65rem;
  font-size: 0.78rem;
}

.table--dense td.num {
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.cell-name {
  color: var(--text);
  font-weight: 600;
  min-width: 180px;
}

.cell-formula {
  font-size: 0.7rem;
  color: var(--muted);
  min-width: 260px;
}

.cell-sources {
  font-size: 0.68rem;
  color: var(--muted);
}

.cell-strong {
  color: var(--text);
}

.cell-sub {
  color: var(--muted);
}

.pos {
  color: var(--good);
  font-weight: 700;
}

.neg {
  color: var(--bad);
  font-weight: 700;
}

.cat-select {
  width: 100%;
  min-height: var(--control-h);
  padding: 0 1rem;
  border: 0;
  border-radius: var(--radius-pill);
  background: var(--surface-2);
  color: var(--text);
  font: inherit;
  font-weight: 600;
}

@media (max-width: 700px) {
  .filter-group--layout {
    display: none;
  }
}
</style>
