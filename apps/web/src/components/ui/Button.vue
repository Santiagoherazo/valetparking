<script setup lang="ts">
import { cn } from '@/lib/utils';
import Icon from '@/components/Icon.vue';
import type { IconName } from '@/components/Icon.vue';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'outline';
export type ButtonSize = 'xs' | 'sm' | 'md' | 'lg';

const props = defineProps<{
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  fullWidth?: boolean;
  icon?: IconName;
  iconPosition?: 'left' | 'right';
  class?: string;
}>();

defineEmits<{
  (e: 'click', event: MouseEvent): void;
}>();

const variants = {
  primary: 'bg-accent text-on-accent hover:bg-accent/90 active:scale-[0.985] border border-accent shadow-soft',
  secondary: 'bg-surface-2 text-text border border-border hover:bg-surface/80 active:scale-[0.985] shadow-soft',
  outline: 'bg-transparent text-text border border-border hover:bg-surface-2 active:scale-[0.985]',
  ghost: 'bg-transparent text-text hover:bg-surface-2 active:scale-[0.985] border border-transparent',
  danger: 'bg-bad text-on-accent hover:bg-bad/90 active:scale-[0.985] border border-bad/80 shadow-soft',
} as const;

const sizes = {
  xs: 'h-6 px-2 text-xs gap-1 rounded-lg',
  sm: 'h-8 px-3 text-sm gap-1.5 rounded-xl',
  md: 'h-9 px-4 text-sm gap-2 rounded-xl',
  lg: 'h-11 px-5 text-base gap-2.5 rounded-2xl',
} as const;
</script>

<template>
  <button
    :class="cn(
      'inline-flex items-center justify-center font-medium transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 focus-visible:ring-offset-1 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100',
      variants[props.variant || 'primary'],
      sizes[props.size || 'md'],
      props.fullWidth && 'w-full',
      props.class
    )"
    :disabled="props.loading || ($attrs.disabled as boolean)"
    @click="$emit('click', $event)"
  >
    <span
      v-if="props.loading"
      class="inline-block h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent"
      aria-hidden="true"
    />
    <Icon
      v-else-if="props.icon && props.iconPosition !== 'right'"
      :name="props.icon"
      :size="16"
    />
    <slot />
    <Icon
      v-if="props.icon && props.iconPosition === 'right' && !props.loading"
      :name="props.icon"
      :size="16"
    />
  </button>
</template>
