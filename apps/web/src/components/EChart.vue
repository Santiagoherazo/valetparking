<script setup lang="ts">
/**
 * Envoltura de ECharts.
 *
 * Se importan solo las piezas que se usan en vez del bundle completo: la demo
 * baja ~1,1 MB menos sin perder ningun grafico.
 *
 * El componente se ocupa de.resize, del ciclo de vida y de liberar la
 * instancia al desmontar, que es donde estos wrappers suelen filtrar memoria.
 */

import { onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import * as echarts from 'echarts/core';
import { BarChart, LineChart, PieChart } from 'echarts/charts';
import {
  DatasetComponent,
  GridComponent,
  LegendComponent,
  TitleComponent,
  TooltipComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import type { EChartsOption } from 'echarts';

echarts.use([
  BarChart,
  LineChart,
  PieChart,
  DatasetComponent,
  GridComponent,
  LegendComponent,
  TitleComponent,
  TooltipComponent,
  CanvasRenderer,
]);

const props = withDefaults(
  defineProps<{
    option: EChartsOption;
    height?: string;
  }>(),
  { height: '280px' },
);

const emit = defineEmits<{ ready: [] }>();

const host = ref<HTMLDivElement | null>(null);
const chart = shallowRef<echarts.ECharts | null>(null);
let observer: ResizeObserver | null = null;

function render(): void {
  if (!chart.value) return;
  // notMerge: cambiar de sede cambia el numero de series; sin esto ECharts
  // conserva las series del render anterior y las dibuja superpuestas.
  chart.value.setOption(props.option, { notMerge: true });
}

onMounted(() => {
  if (!host.value) return;
  chart.value = echarts.init(host.value, undefined, { renderer: 'canvas' });
  render();

  // Los tableros cambian de tamano con el sidebar; sin observer la grafica se
  // queda con el ancho del primer render.
  observer = new ResizeObserver(() => chart.value?.resize());
  observer.observe(host.value);
  emit('ready');
});

onBeforeUnmount(() => {
  observer?.disconnect();
  observer = null;
  chart.value?.dispose();
  chart.value = null;
});

watch(() => props.option, render, { deep: true });
</script>

<template>
  <div ref="host" class="chart" :style="{ height }" />
</template>

<style scoped>
.chart {
  width: 100%;
  min-height: 120px;
}
</style>