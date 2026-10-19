<script setup lang="ts">
import Card from '@/components/ui/Card.vue';
import UiButton from '@/components/ui/Button.vue';
import Icon from '@/components/Icon.vue';
import { RouterLink } from 'vue-router';
</script>

<template>
  <section class="notfound">
    <Card class="notfound__card">
      <div class="notfound__content">
        <div class="notfound__icon">
          <Icon name="search" :size="22" />
        </div>
        <h1 class="notfound__title">Página no encontrada</h1>
        <p class="notfound__text">
          La ruta que intentaste abrir no existe o fue movida.
        </p>
        <RouterLink to="/" class="notfound__back">
          <UiButton variant="primary" icon="chevron-left">Volver al inicio</UiButton>
        </RouterLink>
      </div>
    </Card>
  </section>
</template>

<style scoped>
.notfound {
  display: grid;
  place-items: center;
  padding: 1.5rem 0.85rem;
}

.notfound__card {
  width: 100%;
  max-width: 520px;
}

.notfound__content {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 0.85rem;
  padding: 0.75rem 0.25rem;
}

.notfound__icon {
  display: grid;
  place-items: center;
  width: 64px;
  height: 64px;
  border-radius: var(--radius-pill);
  background: color-mix(in srgb, var(--vp-brand) 16%, transparent);
  color: var(--vp-brand);
}

.notfound__title {
  margin: 0;
  font-size: 1.25rem;
  font-weight: 700;
}

.notfound__text {
  margin: 0;
  color: var(--vp-muted);
  max-width: 420px;
}
</style>
