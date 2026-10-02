<script setup lang="ts">
/**
 * Microfront por rol: en la raiz se monta solo la estacion de trabajo que
 * corresponde. El ADMIN conserva el panel completo; el resto recibe una vista
 * minima con unicamente sus funciones.
 */

import { computed } from 'vue';
import { useAuthStore } from '@/stores/auth';
import DashboardView from '@/views/DashboardView.vue';
import ValetWorkView from '@/views/roles/ValetWorkView.vue';
import BancoWorkView from '@/views/roles/BancoWorkView.vue';
import KeyWorkView from '@/views/roles/KeyWorkView.vue';
import AccessDeniedView from '@/views/roles/AccessDeniedView.vue';

const auth = useAuthStore();

const workspace = computed(() => {
  switch (auth.role) {
    case 'ADMIN':
      return DashboardView;
    case 'VALET':
      return ValetWorkView;
    case 'BANCO':
      return BancoWorkView;
    case 'KEY':
      return KeyWorkView;
    default:
      return AccessDeniedView;
  }
});
</script>

<template>
  <component :is="workspace" />
</template>
