/**
 * Estado global de la demo: filtros activos, dataset y KPIs derivados.
 *
 * Todo lo que las vistas necesitan sale de aqui. Los KPIs se recalculan solo
 * cuando cambian los filtros, porque recorrer el dataset completo por cada
 * interaction cuesta lo suyo.
 */

import { computed, ref, shallowRef, watch } from 'vue';
import { defineStore } from 'pinia';
import { loadDemoDataset, DEMO_SEED } from '@/data/dataset';
import { container } from '@/core/container';
import type { DemoBranch, DemoDataset } from '@/data/types';
import { buildIndex, createContext, type DateRange } from '@/lib/kpi-context';
import { computeKpis, type ComputedKpi } from '@/lib/kpi-engine';
import { describeError, isLiveMode } from '@/lib/supabase';

/** Dataset vacio, usado mientras carga el modo live. */
function emptyDataset(): DemoDataset {
  return {
    roles: [],
    branches: [],
    users: [],
    vehicles: [],
    services: [],
    serviceRates: [],
    coupons: [],
    spaces: [],
    orders: [],
    orderStatusHistory: [],
    payments: [],
    parkingOperations: [],
    assignments: [],
    inspections: [],
    damageClaims: [],
    ratings: [],
    shifts: [],
  };
}

export type RangePresetId = 'today' | '7d' | '30d' | '90d' | 'custom';

export interface RangePreset {
  id: RangePresetId;
  label: string;
  /** Dias hacia atras desde hoy. `null` significa rango manual. */
  days: number | null;
}

export const RANGE_PRESETS: readonly RangePreset[] = [
  { id: 'today', label: 'Hoy', days: 1 },
  { id: '7d', label: '7 dias', days: 7 },
  { id: '30d', label: '30 dias', days: 30 },
  { id: '90d', label: '90 dias', days: 90 },
  { id: 'custom', label: 'Personalizado', days: null },
];

const DAY_MS = 86400000;

function startOfDay(d: Date): Date {
  const copy = new Date(d);
  copy.setHours(0, 0, 0, 0);
  return copy;
}

/** Rango [from, to) con `to` exclusivo, que es como se filtran las marcas. */
function rangeFromPreset(preset: RangePreset): DateRange {
  const now = new Date();
  if (preset.days === null) {
    return { from: startOfDay(now).toISOString(), to: now.toISOString() };
  }
  if (preset.days === 1) {
    return { from: startOfDay(now).toISOString(), to: now.toISOString() };
  }
  const from = startOfDay(now);
  from.setDate(from.getDate() - (preset.days - 1));
  return { from: from.toISOString(), to: now.toISOString() };
}

export const useDataStore = defineStore('data', () => {
  /* ------------------------------- Datos ------------------------------- */

  // shallowRef: el dataset no se muta, solo se reemplaza.
  const dataset = shallowRef<DemoDataset>(isLiveMode ? emptyDataset() : loadDemoDataset());
  const index = shallowRef(buildIndex(dataset.value));

  /** Origen activo y estado de carga (solo live hace peticiones). */
  const live = isLiveMode;
  const isLoading = ref(isLiveMode);
  const loadError = ref<string | null>(null);

  /* ------------------------------ Filtros ------------------------------ */

  const branchId = ref<string | null>(null);
  const presetId = ref<RangePresetId>('30d');
  const customFrom = ref<string>('');
  const customTo = ref<string>('');

  const branches = computed<DemoBranch[]>(() => dataset.value.branches);
  const activeBranch = computed<DemoBranch | null>(
    () => branches.value.find((b) => b.id === branchId.value) ?? null,
  );

  const range = computed<DateRange>(() => {
    if (presetId.value !== 'custom') {
      const preset = RANGE_PRESETS.find((p) => p.id === presetId.value) ?? RANGE_PRESETS[2]!;
      return rangeFromPreset(preset);
    }
    const to = customTo.value ? new Date(`${customTo.value}T23:59:59`) : new Date();
    const from = customFrom.value
      ? startOfDay(new Date(`${customFrom.value}T00:00:00`))
      : new Date(to.getTime() - 30 * DAY_MS);
    return { from: from.toISOString(), to: to.toISOString() };
  });

  const rangeDays = computed(() => {
    const ms = new Date(range.value.to).getTime() - new Date(range.value.from).getTime();
    return Math.max(1, Math.round(ms / DAY_MS));
  });

  const rangeLabel = computed(() => {
    const preset = RANGE_PRESETS.find((p) => p.id === presetId.value);
    if (preset && preset.id !== 'custom') return preset.label;
    return 'Personalizado';
  });

  /* ------------------------------- KPIs -------------------------------- */

  const kpis = ref<Record<string, ComputedKpi>>({});
  const isComputing = ref(false);

  function recompute(): void {
    const ctx = createContext(dataset.value, index.value, branchId.value, range.value);
    kpis.value = computeKpis(ctx);
  }

  /**
   * Recalcula de forma diferida tras el siguiente tick.
   *
   * Cambiar de sede o de rango dispara varias reactivaciones seguidas; agrupar
   * el trabajo evita calcular el catalogo entero una vez por pulsacion.
   */
  let pending = false;
  function scheduleRecompute(): void {
    if (pending) return;
    pending = true;
    queueMicrotask(() => {
      pending = false;
      isComputing.value = true;
      try {
        recompute();
      } finally {
        isComputing.value = false;
      }
    });
  }

  watch([branchId, presetId, customFrom, customTo], scheduleRecompute, { immediate: true });

  /* ------------------------------ Selectores ---------------------------- */

  function kpi(id: string): ComputedKpi | undefined {
    return kpis.value[id];
  }

  const kpiList = computed(() => Object.values(kpis.value));

  const totals = computed(() => {
    const ctx = createContext(dataset.value, index.value, branchId.value, range.value);
    return {
      orders: ctx.orders.length,
      completed: ctx.orders.filter((o) => o.status === 'COMPLETED').length,
      inProgress: ctx.orders.filter((o) => o.status === 'IN_PROGRESS' || o.status === 'PENDING')
        .length,
      spaces: ctx.spaces.length,
      occupied: ctx.spaces.filter((s) => s.status === 'OCCUPIED').length,
    };
  });

  /* -------------------------------- Acciones ---------------------------- */

  function selectBranch(id: string | null): void {
    branchId.value = id;
  }

  function selectPreset(id: RangePresetId): void {
    presetId.value = id;
    if (id === 'custom') {
      const now = new Date();
      customFrom.value = startOfDay(new Date(now.getTime() - 29 * DAY_MS))
        .toISOString()
        .slice(0, 10);
      customTo.value = now.toISOString().slice(0, 10);
    }
  }

  function setCustomRange(from: string, to: string): void {
    presetId.value = 'custom';
    customFrom.value = from;
    customTo.value = to;
  }

  function regenerate(seed: number = DEMO_SEED): void {
    if (live) return;
    dataset.value = loadDemoDataset(seed);
    index.value = buildIndex(dataset.value);
    recompute();
  }

  /** Recarga el dataset segun el origen activo (Supabase o semilla demo). */
  async function reload(): Promise<void> {
    if (!live) {
      regenerate();
      return;
    }
    isLoading.value = true;
    loadError.value = null;
    try {
      const next = await container.dataset.load();
      dataset.value = next;
      index.value = buildIndex(next);
      recompute();
    } catch (error) {
      loadError.value = describeError(error);
    } finally {
      isLoading.value = false;
    }
  }

  const init = reload;

  /**
   * Devuelve el store a un estado limpio.
   *
   * Se invoca al cerrar sesion para que los datos del usuario anterior (ordenes,
   * pagos, clientes) no queden en memoria ni renderizados mientras se resuelve
   * la navegacion a /login.
   */
  function reset(): void {
    dataset.value = isLiveMode ? emptyDataset() : loadDemoDataset();
    index.value = buildIndex(dataset.value);
    kpis.value = {};
    branchId.value = null;
    presetId.value = '30d';
    customFrom.value = '';
    customTo.value = '';
    isLoading.value = false;
    loadError.value = null;
    scheduleRecompute();
  }

  return {
    dataset,
    index,
    live,
    isLoading,
    loadError,
    branches,
    activeBranch,
    branchId,
    presetId,
    customFrom,
    customTo,
    range,
    rangeDays,
    rangeLabel,
    kpis,
    kpiList,
    isComputing,
    totals,
    kpi,
    selectBranch,
    selectPreset,
    setCustomRange,
    regenerate,
    reload,
    init,
    reset,
  };
});