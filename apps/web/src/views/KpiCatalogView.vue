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
    <article class="card">
      <header class="card__head">
        <h2>{{ rows.length }} de {{ KPI_CATALOG.length }} indicadores</h2>
        <span class="card__hint">
          {{ withValue }} con valor · {{ store.activeBranch?.name ?? 'Todas las sedes' }} · {{ rangeLabel }}
          <span v-if="isComputing"> · calculando…</span>
        </span>
      </header>

      <div class="toolbar">
        <input
          v-model="search"
          class="toolbar__input"
          type="search"
          placeholder="Buscar por nombre, formula, tabla o id"
          aria-label="Buscar indicadores"
        />

        <div class="toolbar__segmented">
          <button
            type="button"
            class="toolbar__segment"
            :class="{ 'toolbar__segment--active': category === 'all' }"
            @click="category = 'all'"
          >
            Todas
          </button>
          <button
            v-for="c in KPI_CATEGORIES"
            :key="c.code"
            type="button"
            class="toolbar__segment"
            :class="{ 'toolbar__segment--active': category === c.code }"
            :title="c.description"
            @click="category = c.code"
          >
            {{ c.label.split(' ')[0] }}
          </button>
        </div>

        <div class="toolbar__segmented">
          <button
            type="button"
            class="toolbar__segment"
            :class="{ 'toolbar__segment--active': layout === 'grid' }"
            @click="layout = 'grid'"
          >
            Tarjetas
          </button>
          <button
            type="button"
            class="toolbar__segment"
            :class="{ 'toolbar__segment--active': layout === 'table' }"
            @click="layout = 'table'"
          >
            Tabla
          </button>
        </div>
      </div>
    </article>

    <p v-if="rows.length === 0" class="empty">Ningun indicador coincide con la busqueda.</p>

    <template v-else-if="layout === 'grid'">
      <div v-for="c in KPI_CATEGORIES" :key="c.code">
        <template v-if="byCategory.has(c.code)">
          <div class="section-title">
            <h2>{{ c.label }}</h2>
            <span>{{ c.code }} · {{ byCategory.get(c.code)!.length }} indicadores</span>
          </div>
          <p class="section-note">{{ c.description }}</p>
          <div class="grid kpi-grid">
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
        </template>
      </div>
    </template>

    <div v-else class="table-wrap">
      <table>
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
            <td class="num cell-strong">{{ formatted(row.value, row.unit) }}</td>
            <td class="num">{{ formatted(row.previous, row.unit) }}</td>
            <td class="num">
              <span v-if="row.deltaPct !== null" :class="row.deltaPct >= 0 ? 'pos' : 'neg'">
                {{ row.deltaPct > 0 ? '+' : '' }}{{ row.deltaPct }}%
              </span>
              <span v-else class="cell-sub">—</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.stack {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.section-note {
  font-size: 0.74rem;
  color: var(--muted);
  margin-top: -0.45rem;
  margin-bottom: 0.7rem;
}

.toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.6rem;
}

.toolbar__input {
  flex: 1 1 260px;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: 6px;
  color: var(--text);
  padding: 0.42rem 0.6rem;
  font-size: 0.82rem;
  font-family: inherit;
}

.toolbar__input:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.toolbar__segmented {
  display: flex;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: 6px;
  overflow: hidden;
}

.toolbar__segment {
  border: 0;
  background: transparent;
  color: var(--text-2);
  font-family: inherit;
  font-size: 0.72rem;
  padding: 0.42rem 0.55rem;
  cursor: pointer;
  border-right: 1px solid var(--border);
  white-space: nowrap;
}

.toolbar__segment:last-child {
  border-right: 0;
}

.toolbar__segment--active {
  background: var(--accent);
  color: var(--on-accent);
  font-weight: 600;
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