<script setup lang="ts">
/** Etiqueta de estado con color por semantica, no por enumeracion. */

import { computed } from 'vue';

const props = defineProps<{ status: string; label?: string }>();

const TONES: Record<string, 'good' | 'warn' | 'bad' | 'info' | 'neutral'> = {
  COMPLETED: 'good',
  APPROVED: 'good',
  DELIVERED: 'good',
  ACCEPTED: 'good',
  OCCUPIED: 'warn',
  IN_PROGRESS: 'info',
  PARKED: 'info',
  READY_FOR_DELIVERY: 'info',
  RECEIVED: 'info',
  PENDING: 'neutral',
  RESERVED: 'neutral',
  ASSIGNED: 'neutral',
  AVAILABLE: 'good',
  EXIT_REQUESTED: 'warn',
  PENDING_REVIEW: 'warn',
  OPEN: 'warn',
  REJECTED: 'bad',
  CANCELLED: 'bad',
  MAINTENANCE: 'bad',
  REFUNDED: 'bad',
  COMPLETED_WITH_DAMAGE: 'bad',
  CONFIRMED: 'good',
  PAID: 'good',
};

const tone = computed(() => TONES[props.status] ?? 'neutral');

const text = computed(() => {
  if (props.label) return props.label;
  return props.status.replace(/_/g, ' ').toLowerCase();
});
</script>

<template>
  <span class="badge" :class="`badge--${tone}`">{{ text }}</span>
</template>

<style scoped>
.badge {
  display: inline-block;
  padding: 0.12rem 0.45rem;
  border-radius: 999px;
  font-size: 0.68rem;
  font-weight: 600;
  text-transform: capitalize;
  white-space: nowrap;
  border: 1px solid transparent;
}

.badge--good {
  color: var(--good);
  background: var(--good-soft);
  border-color: var(--good-line);
}

.badge--warn {
  color: var(--warn);
  background: var(--warn-soft);
  border-color: var(--warn-line);
}

.badge--bad {
  color: var(--bad);
  background: var(--bad-soft);
  border-color: var(--bad-line);
}

.badge--info {
  color: var(--info);
  background: var(--info-soft);
  border-color: var(--info-line);
}

.badge--neutral {
  color: var(--text-2);
  background: var(--surface-3);
  border-color: var(--border);
}
</style>