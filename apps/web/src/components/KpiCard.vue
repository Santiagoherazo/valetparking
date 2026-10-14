<script setup lang="ts">
/**
 * Tarjeta de un KPI: valor, unidad formateada y variacion contra el periodo
 * anterior.
 *
 * El signo de la variacion no siempre es "bueno": subir la tasa de cancelacion
 * es malo. Cada KPI declara en el catalogo si un aumento es favorable, asi que
 * el color se decide con esa informacion y no al reves.
 */

import { computed } from 'vue';
import type { KpiDefinition } from '@valetparking/shared';
import type { KpiUnit } from '@/lib/kpi-engine';
import { count, decimal, delta, duration, hours, money, percent, stars } from '@/lib/format';

const props = defineProps<{
  definition: KpiDefinition;
  value: number | null;
  unit: KpiUnit;
  previous?: number | null;
  deltaPct?: number | null;
  /** `true` si subir el indicador es una mejora (ingresos, NPS, ocupacion). */
  higherIsBetter?: boolean;
  compact?: boolean;
}>();

const display = computed(() => {
  const { value, unit } = props;
  switch (unit) {
    case 'CURRENCY':
      return money(value);
    case 'PERCENT':
      return percent(value);
    case 'MINUTES':
      return duration(value);
    case 'HOURS':
      return hours(value);
    case 'SCORE':
      return value === null ? 'n/d' : `${decimal(value, 2)} / 5`;
    case 'COUNT':
      return count(value);
    case 'RATIO':
      return decimal(value, 2);
    default:
      return String(value);
  }
});

const tone = computed<'up' | 'down' | 'flat'>(() => {
  const d = props.deltaPct;
  if (d === null || d === undefined || d === 0) return 'flat';
  const improving = props.higherIsBetter === false ? d < 0 : d > 0;
  return improving ? 'up' : 'down';
});

const starsPreview = computed(() => (props.unit === 'SCORE' && props.value !== null ? stars(props.value) : ''));

const tooltip = computed(() => props.definition.formula);
</script>

<template>
  <article class="kpi" :class="{ 'kpi--compact': compact }">
    <header class="kpi__head">
      <span class="kpi__id">{{ definition.id }}</span>
      <span class="kpi__freq">{{ definition.frequency.replace('_', ' ').toLowerCase() }}</span>
    </header>

    <p class="kpi__name" :title="tooltip">{{ definition.name }}</p>

    <p class="kpi__value" :class="{ 'kpi__value--nil': value === null }">{{ display }}</p>

    <p v-if="starsPreview" class="kpi__stars">{{ starsPreview }}</p>

    <footer class="kpi__foot">
      <span v-if="deltaPct !== null && deltaPct !== undefined" class="kpi__delta" :class="`kpi__delta--${tone}`">
        {{ delta(deltaPct) }}
      </span>
      <span v-else class="kpi__delta kpi__delta--flat">sin comparación</span>
    </footer>
  </article>
</template>

<style scoped>
.kpi {
  background: var(--surface);
  border: 1px solid transparent;
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-soft);
  padding: 0.9rem 0.95rem;
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  min-width: 0;
}

:global(:root[data-theme='dark']) .kpi {
  border-color: var(--border);
}

.kpi__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}

.kpi__id {
  font-family: var(--mono);
  font-size: 0.66rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  color: var(--accent-text);
  background: var(--accent-soft);
  padding: 0.12rem 0.5rem;
  border-radius: var(--radius-pill);
}

.kpi__freq {
  font-size: 0.62rem;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
}

.kpi__name {
  font-size: 0.76rem;
  font-weight: 600;
  color: var(--text-2);
  line-height: 1.3;
  min-height: 2rem;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.kpi__value {
  font-size: clamp(1.1rem, 5vw, 1.4rem);
  font-weight: 800;
  letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums;
  color: var(--text);
  line-height: 1.1;
  overflow-wrap: anywhere;
}

.kpi--compact .kpi__value {
  font-size: 1.2rem;
}

.kpi__value--nil {
  color: var(--muted);
}

.kpi__stars {
  font-size: 0.7rem;
  color: var(--warn);
  letter-spacing: 0.06em;
}

.kpi__foot {
  margin-top: auto;
  padding-top: 0.2rem;
}

.kpi__delta {
  display: inline-block;
  font-size: 0.7rem;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  padding: 0.1rem 0.5rem;
  border-radius: var(--radius-pill);
}

.kpi__delta--up {
  color: var(--good);
  background: var(--good-soft);
}

.kpi__delta--down {
  color: var(--bad);
  background: var(--bad-soft);
}

.kpi__delta--flat {
  color: var(--muted);
  background: var(--surface-2);
}
</style>
