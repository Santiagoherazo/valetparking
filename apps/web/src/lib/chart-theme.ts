/**
 * Estilo comun de las graficas.
 *
 * ECharts no lee variables CSS, asi que la paleta vive aqui, una por tema, y
 * debe coincidir con `styles/tokens.css`. Cada funcion lee `currentTheme()`
 * (un ref): al llamarlas dentro de un `computed` la grafica se redibuja sola
 * cuando el usuario cambia de tema.
 */

import type { EChartsOption } from 'echarts';
import { currentTheme } from '@/lib/theme';

interface Palette {
  text: string;
  muted: string;
  grid: string;
  surface: string;
  accent: string;
  good: string;
  warn: string;
  bad: string;
  info: string;
  shadow: string;
  series: string[];
}

const LIGHT: Palette = {
  text: '#424a5a',
  muted: '#5d6677',
  grid: '#e6e8ed',
  surface: '#ffffff',
  accent: '#d91e18',
  good: '#0b7a54',
  warn: '#b8700a',
  bad: '#c42030',
  info: '#1f5fcc',
  shadow: 'rgba(21,26,35,0.18)',
  series: ['#d91e18', '#1f5fcc', '#0b9468', '#d9830a', '#7a4fd6', '#0e8f93', '#d6457a', '#5b7fbf'],
};

const DARK: Palette = {
  text: '#cfd5e0',
  muted: '#9aa3b4',
  grid: '#2a303b',
  surface: '#1f242c',
  accent: '#ff6459',
  good: '#4fdca6',
  warn: '#f6c453',
  bad: '#ff8590',
  info: '#7aaeff',
  shadow: 'rgba(0,0,0,0.5)',
  series: ['#ff6459', '#7aaeff', '#4fdca6', '#f6c453', '#b794ff', '#4fd6d8', '#ff9ec0', '#a9c4ff'],
};

/** Paleta del tema activo. */
export function chartPalette(): Palette {
  return currentTheme() === 'dark' ? DARK : LIGHT;
}

function tooltip() {
  const c = chartPalette();
  return {
    backgroundColor: c.surface,
    borderColor: c.grid,
    borderWidth: 1,
    padding: [8, 11] as [number, number],
    textStyle: { color: c.text, fontSize: 12 },
    extraCssText: `box-shadow: 0 6px 20px ${c.shadow}; border-radius: 10px;`,
  };
}

function axisLabel() {
  return { color: chartPalette().muted, fontSize: 12 };
}

function categoryAxis() {
  const c = chartPalette();
  return {
    type: 'category' as const,
    axisLine: { lineStyle: { color: c.grid } },
    axisTick: { show: false },
    axisLabel: axisLabel(),
  };
}

function valueAxis() {
  const c = chartPalette();
  return {
    type: 'value' as const,
    splitLine: { lineStyle: { color: c.grid, type: 'dashed' as const } },
    axisLabel: axisLabel(),
  };
}

function legendText() {
  return { color: chartPalette().text, fontSize: 12 };
}

/** Opciones base: sin titulo, ejes listos, tooltip oscuro. */
export function baseOption(): EChartsOption {
  return {
    color: [...chartPalette().series],
    backgroundColor: 'transparent',
    textStyle: { fontFamily: "'Plus Jakarta Sans Variable', Inter, system-ui, sans-serif" },
    tooltip: tooltip(),
    grid: { left: 8, right: 12, top: 26, bottom: 4, containLabel: true },
  };
}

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
        ? { textStyle: legendText(), top: 0, itemHeight: 8, itemWidth: 12 }
        : { show: false },
    xAxis: { ...categoryAxis(), data: [...labels] },
    yAxis: {
      ...valueAxis(),
      axisLabel: { ...axisLabel(), formatter: (value: number) => formatValue(value) },
    },
    series: series.map((s, i) => ({
      name: s.name,
      type: 'bar' as const,
      data: s.data,
      barMaxWidth: 20,
      itemStyle: {
        color: series.length === 1 ? chartPalette().accent : chartPalette().series[i % chartPalette().series.length],
        borderRadius: [8, 8, 0, 0],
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
        ? { textStyle: legendText(), top: 0, itemHeight: 8, itemWidth: 12 }
        : { show: false },
    xAxis: { ...categoryAxis(), data: [...labels], boundaryGap: false },
    yAxis: {
      ...valueAxis(),
      axisLabel: { ...axisLabel(), formatter: (value: number) => formatValue(value) },
    },
    series: series.map((s, i) => ({
      name: s.name,
      type: 'line' as const,
      data: [...s.data],
      smooth: true,
      symbol: 'circle',
      symbolSize: 5,
      showSymbol: false,
      lineStyle: { width: 2, color: chartPalette().series[i % chartPalette().series.length] },
      itemStyle: { color: chartPalette().series[i % chartPalette().series.length] },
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
                  { offset: 0, color: `${chartPalette().series[i % chartPalette().series.length]}38` },
                  { offset: 1, color: `${chartPalette().series[i % chartPalette().series.length]}00` },
                ],
              },
            }
          : undefined,
    })),
  };
}

/** Color por estado conocido: completado = verde, cancelado = rojo, etc. */
function statusColor(name: string): string | undefined {
  const c = chartPalette();
  const key = name.toLowerCase().replace(/[\s-]+/g, '_');
  const map: Record<string, string> = {
    completed: c.good,
    delivered: c.good,
    approved: c.good,
    paid: c.good,
    available: c.good,
    cancelled: c.bad,
    rejected: c.bad,
    refunded: c.bad,
    maintenance: c.bad,
    in_progress: c.info,
    parked: c.info,
    received: c.info,
    pending: c.warn,
    occupied: c.warn,
    reserved: c.muted,
  };
  return map[key];
}

/** El tooltip se pinta como HTML: un nombre con `<`/`&` no debe inyectar markup. */
function escapeHtml(value: unknown): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Dona para distribuciones por categoria; en movil la leyenda va debajo. */
export function pieOption(
  pairs: readonly { name: string; value: number }[],
  unit = '',
): EChartsOption {
  const narrow = typeof window !== 'undefined' && window.innerWidth < 640;
  const series = chartPalette().series;
  return {
    ...baseOption(),
    grid: undefined,
    tooltip: {
      ...tooltip(),
      formatter: (params: unknown) => {
        const p = params as { name: string; value: number; percent: number };
        return `${escapeHtml(p.name)}<br/><b>${p.value.toLocaleString('es-CO')}${escapeHtml(unit)}</b> · ${p.percent}%`;
      },
    },
    legend: narrow
      ? {
          type: 'scroll' as const,
          orient: 'horizontal' as const,
          bottom: 0,
          left: 'center',
          textStyle: legendText(),
          itemHeight: 8,
          itemWidth: 10,
          formatter: (name: string) => (name.length > 18 ? `${name.slice(0, 17)}…` : name),
        }
      : {
          orient: 'vertical' as const,
          right: 4,
          top: 'middle',
          textStyle: legendText(),
          itemHeight: 8,
          itemWidth: 10,
          formatter: (name: string) => (name.length > 16 ? `${name.slice(0, 15)}…` : name),
        },
    series: [
      {
        type: 'pie' as const,
        radius: narrow ? ['48%', '70%'] : ['52%', '78%'],
        center: narrow ? ['50%', '40%'] : ['34%', '50%'],
        avoidLabelOverlap: true,
        itemStyle: { borderColor: chartPalette().surface, borderWidth: 3, borderRadius: 6 },
        label: { show: false },
        labelLine: { show: false },
        data: pairs.map((p, i) => ({
          name: p.name,
          value: p.value,
          itemStyle: { color: statusColor(p.name) ?? series[i % series.length] },
        })),
      },
    ],
  };
}
