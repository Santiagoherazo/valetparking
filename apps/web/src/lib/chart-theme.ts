/**
 * Estilo comun de las graficas.
 *
 * ECharts no lee variables CSS, asi que la paleta se duplica aqui como
 * constantes. Debe coincidir con `styles/main.css`.
 */

import type { EChartsOption } from 'echarts';

export const CHART = {
  text: '#b3bac7',
  muted: '#79839a',
  grid: '#2b313d',
  surface: '#14171d',
  accent: '#e1251b',
  good: '#35c98c',
  warn: '#f2b134',
  bad: '#ff5d6c',
  info: '#4f8dff',
  series: ['#e1251b', '#4f8dff', '#35c98c', '#f2b134', '#a06bff', '#22c1c3', '#ff8fb1', '#8ab4ff'],
} as const;

const TOOLTIP = {
  backgroundColor: CHART.surface,
  borderColor: CHART.grid,
  borderWidth: 1,
  padding: [8, 11] as [number, number],
  textStyle: { color: CHART.text, fontSize: 12 },
  extraCssText: 'box-shadow: 0 6px 20px rgba(0,0,0,0.45); border-radius: 8px;',
};

const AXIS_LABEL = { color: CHART.muted, fontSize: 11 };

const CATEGORY_AXIS = {
  type: 'category' as const,
  axisLine: { lineStyle: { color: CHART.grid } },
  axisTick: { show: false },
  axisLabel: AXIS_LABEL,
};

const VALUE_AXIS = {
  type: 'value' as const,
  splitLine: { lineStyle: { color: CHART.grid, type: 'dashed' as const } },
  axisLabel: AXIS_LABEL,
};

/** Opciones base: sin titulo, ejes listos, tooltip oscuro. */
export function baseOption(): EChartsOption {
  return {
    color: [...CHART.series],
    backgroundColor: 'transparent',
    textStyle: { fontFamily: 'Inter, Segoe UI, system-ui, sans-serif' },
    tooltip: TOOLTIP,
    grid: { left: 8, right: 12, top: 26, bottom: 4, containLabel: true },
  };
}

export { TOOLTIP, AXIS_LABEL, CATEGORY_AXIS, VALUE_AXIS };

/** Serie de barras simple con eje de categorias. */
export function barOption(
  labels: readonly string[],
  series: readonly { name: string; data: number[] }[],
  formatValue: (value: number) => string = (v) => String(v),
): EChartsOption {
  return {
    ...baseOption(),
    legend:
      series.length > 1
        ? { textStyle: { color: CHART.text, fontSize: 11 }, top: 0, itemHeight: 8, itemWidth: 12 }
        : { show: false },
    xAxis: { ...CATEGORY_AXIS, data: [...labels] },
    yAxis: {
      ...VALUE_AXIS,
      axisLabel: { ...AXIS_LABEL, formatter: (value: number) => formatValue(value) },
    },
    series: series.map((s, i) => ({
      name: s.name,
      type: 'bar' as const,
      data: s.data,
      barMaxWidth: 26,
      itemStyle: {
        color: series.length === 1 ? CHART.accent : CHART.series[i % CHART.series.length],
        borderRadius: [3, 3, 0, 0],
      },
    })),
  };
}

/** Serie de lineas con area suave, para tendencias. */
export function lineOption(
  labels: readonly string[],
  series: readonly { name: string; data: (number | null)[] }[],
  formatValue: (value: number) => string = (v) => String(v),
): EChartsOption {
  return {
    ...baseOption(),
    legend:
      series.length > 1
        ? { textStyle: { color: CHART.text, fontSize: 11 }, top: 0, itemHeight: 8, itemWidth: 12 }
        : { show: false },
    xAxis: { ...CATEGORY_AXIS, data: [...labels], boundaryGap: false },
    yAxis: {
      ...VALUE_AXIS,
      axisLabel: { ...AXIS_LABEL, formatter: (value: number) => formatValue(value) },
    },
    series: series.map((s, i) => ({
      name: s.name,
      type: 'line' as const,
      data: [...s.data],
      smooth: true,
      symbol: 'circle',
      symbolSize: 5,
      showSymbol: false,
      lineStyle: { width: 2, color: CHART.series[i % CHART.series.length] },
      itemStyle: { color: CHART.series[i % CHART.series.length] },
      areaStyle:
        series.length === 1
          ? {
              color: {
                type: 'linear',
                x: 0,
                y: 0,
                x2: 0,
                y2: 1,
                colorStops: [
                  { offset: 0, color: `${CHART.series[i % CHART.series.length]}38` },
                  { offset: 1, color: `${CHART.series[i % CHART.series.length]}00` },
                ],
              },
            }
          : undefined,
    })),
  };
}

/** Dona con leyenda lateral, para distribuciones por categoria. */
export function pieOption(
  pairs: readonly { name: string; value: number }[],
  unit = '',
): EChartsOption {
  return {
    ...baseOption(),
    grid: undefined,
    tooltip: {
      ...TOOLTIP,
      formatter: (params: unknown) => {
        const p = params as { name: string; value: number; percent: number };
        return `${p.name}<br/><b>${p.value.toLocaleString('es-CO')}${unit}</b> · ${p.percent}%`;
      },
    },
    legend: {
      orient: 'vertical' as const,
      right: 4,
      top: 'middle',
      textStyle: { color: CHART.text, fontSize: 11 },
      itemHeight: 8,
      itemWidth: 10,
      formatter: (name: string) => (name.length > 16 ? `${name.slice(0, 15)}…` : name),
    },
    series: [
      {
        type: 'pie' as const,
        radius: ['52%', '78%'],
        center: ['34%', '50%'],
        avoidLabelOverlap: true,
        itemStyle: { borderColor: CHART.surface, borderWidth: 2 },
        label: { show: false },
        labelLine: { show: false },
        data: pairs.map((p) => ({ name: p.name, value: p.value })),
      },
    ],
  };
}