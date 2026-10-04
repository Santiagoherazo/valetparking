<script setup lang="ts">
import type { Component } from 'vue';
import * as icons from 'lucide-vue-next';

export type IconName = keyof typeof icons;

const props = defineProps<{
  name: IconName;
  size?: number | string;
  color?: string;
  strokeWidth?: number;
  class?: string;
}>();

const icon = icons[props.name] as Component;
</script>

<template>
  <component
    :is="icon"
    :size="props.size || 18"
    :color="props.color || 'currentColor'"
    :stroke-width="props.strokeWidth || 2"
    :class="props.class"
    :absolute-stroke-width="false"
  />
</template>
