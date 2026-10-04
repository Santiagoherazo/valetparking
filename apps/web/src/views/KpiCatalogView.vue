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
import { KPI_CATALOG, KPI_CATEGORIES, FREQUENCY_LABELS } from '@valetparking/shared';
import KpiCard from '@/components/KpiCard.vue';
import Card from '@/components/ui/Card.vue';
import UiButton from '@/components/ui/Button.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import { useDataStore } from '@/stores/data';
import { count } from '@/lib/format';

const store = useDataStore();
const { kpis, rangeLabel, isComputing } = storeToRefs(store);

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
  return KPI_CATALOG.filter((definition) => {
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

function formatted(value: number | null, unit: string): string {
  if (value === null) return 'n/d';
  if (unit === 'CURRENCY') return `$${count(value)}`;
  if (unit === 'PERCENT') return `${value}%`;
  if (unit === 'MINUTES') return `${count(value)} min`;
  if (unit === 'HOURS') return `${value} h`;
  if (unit === 'SCORE') return `${value} / 5`;
  return String(value);
}
</script>

<template>
  <section class="stack">
    <Card :level="1" title="Catalogo de KPIs" icon="file" hint="Explora los indicadores disponibles">
      <div class="catalog-header">
        <div class="catalog-stats">
          <span class="stat">{{ rows.length }} de {{ KPI_CATALOG.length }} indicadores</span>
          <span class="stat">{{ withValue }} con valor</span>
          <span class="stat">{{ store.activeBranch?.name ?? 'Todas las sedes' }}</span>
          <span class="stat">{{ rangeLabel }}</span>
          <span v-if="isComputing" class="stat">calculando...</span>
        </div>
      </div>

      <div class="filters">
        <div class="search">
          <input
            v-model="search"
            class="search__input"
            type="search"
            placeholder="Buscar por nombre, formula, tabla o id"
            aria-label="Buscar indicadores"
          />
        </div>

        <div class="filter-group">
          <UiButton
            variant="outline"
            size="sm"
            :class="category === 'all' ? 'own-chip--active' : ''"
            @click="category = 'all'"
          >Todas</UiButton>
          <UiButton
            v-for="c in KPI_CATEGORIES"
            :key="c.code"
            variant="outline"
            size="sm"
            :class="category === c.code ? 'own-chip--active' : ''"
            :title="c.description"
            @click="category = c.code"
          >{{ c.label.split(' ')[0] }}</UiButton>
        </div>

        <div class="filter-group">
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
      title="Ningun indicador coincide con la busqueda"
      hint="Ajusta los filtros o el termino de busqueda"
      icon="search"
      tone="neutral"
    />

    <template v-else-if="layout === 'grid'">
      <div v-for="c in KPI_CATEGORIES" :key="c.code" class="group">
        <template v-if="byCategory.has(c.code)">
          <Card :level="2" :title="c.label" :hint="c.code + ' · ' + byCategory.get(c.code)!.length + ' indicadores'" icon="boxes">
            <p class="section-note">{{ c.description }}</p>
            <div class="kpi-grid">
              <KpiCard
                v-for="row in byCategory.get(c.code)"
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
          </Card>
        </template>
      </div>
    </template>

    <Card v-else :level="2" title="Tabla de KPIs" icon="clipboard" flush>
      <div class="table-wrap">
        <table class="table--dense">
          <thead>
            <tr>
              <th>Id</th>
              <th>Indicador</th>
              <th>Categoria</th>
              <th>Formula</th>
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
  gap: 0.85rem;
}

.catalog-header {
  margin-bottom: 0.75rem;
}

.catalog-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem 0.85rem;
  font-size: 0.75rem;
  color: var(--text-2);
}

.stat {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  padding: 0.25rem 0.5rem;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
}

.filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.75rem;
}

.search {
  flex: 1 1 320px;
}

.search__input {
  width: 100%;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  color: var(--text);
  padding: 0.5rem 0.75rem;
  font-size: 0.82rem;
  font-family: inherit;
}

.search__input:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.filter-group {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  background: var(--surface);
  padding: 0.25rem;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
}

/* La clase llega por el prop `class` de UiButton, de ahi el prefijo own. */
.own-chip--active {
  background: var(--accent);
  color: var(--on-accent);
  border-color: var(--accent-line);
  font-weight: 600;
}

.section-note {
  font-size: 0.74rem;
  color: var(--muted);
  margin-top: 0;
  margin-bottom: 0.75rem;
}

.group {
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
}

.table--dense tbody tr {
  height: 32px;
}

.table--dense td,
.table--dense th {
  padding: 0.4rem 0.55rem;
  font-size: 0.75rem;
}

.cell-name {
  color: var(--text);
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
}

.neg {
  color: var(--bad);
}
</style>