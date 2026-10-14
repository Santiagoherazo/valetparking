<script setup lang="ts">
/**
 * Punto de entrada por rol.
 */

import { computed, defineAsyncComponent } from 'vue';
import { useAuthStore } from '@/stores/auth';
import Card from '@/components/ui/Card.vue';
import Icon from '@/components/Icon.vue';
import type { IconName } from '@/components/Icon.vue';

/**
 * Los espacios de trabajo se cargan bajo demanda.
 *
 * Con imports estaticos, entrar a `/` descargaba los cuatro: un usuario KEY
 * (el rol de campo, en el movil) se bajaba `BancoWorkView` (1624 lineas) y
 * `ValetWorkView` para nada, ademas de arrastrar `echarts` (~500 KB) que solo
 * usa el tablero del ADMIN.
 */
const DashboardView = defineAsyncComponent(() => import('@/views/DashboardView.vue'));
const ValetWorkView = defineAsyncComponent(() => import('@/views/roles/ValetWorkView.vue'));
const BancoWorkView = defineAsyncComponent(() => import('@/views/roles/BancoWorkView.vue'));
const KeyWorkView = defineAsyncComponent(() => import('@/views/roles/KeyWorkView.vue'));
const AccessDeniedView = defineAsyncComponent(
  () => import('@/views/roles/AccessDeniedView.vue'),
);

interface RoleCard {
  label: string;
  icon: IconName;
  description: string;
}

interface ActionCard {
  label: string;
  icon: IconName;
  to: string;
  hint: string;
}

const auth = useAuthStore();

const workspace = computed(() => {
  switch (auth.role) {
    case 'ADMIN':
    case 'DEVELOPER':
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

const roleInfo = computed<RoleCard | null>(() => {
  switch (auth.role) {
    case 'ADMIN':
      return { label: 'Administrador', icon: 'dashboard', description: 'Panel completo del sistema' };
    case 'DEVELOPER':
      return { label: 'Desarrollador', icon: 'wrench', description: 'Superusuario de desarrollo' };
    case 'VALET':
      return { label: 'Valet', icon: 'car', description: 'Traslados y entregas' };
    case 'BANCO':
      return { label: 'Banco', icon: 'landmark', description: 'Caja y facturacion' };
    case 'KEY':
      return { label: 'Key', icon: 'key', description: 'Control de llaves y parqueadero' };
    default:
      return null;
  }
});

const actions = computed<ActionCard[]>(() => {
  switch (auth.role) {
    case 'VALET':
      return [
        { label: 'Traslados y entregas', icon: 'arrow-right-left', to: '/', hint: 'Recibir llaves y gestionar entregas' },
      ];
    case 'BANCO':
      return [
        { label: 'Estacion de trabajo', icon: 'credit-card', to: '/', hint: 'Cobros, cierres y delegaciones' },
      ];
    case 'KEY':
      return [
        { label: 'Control de parqueadero', icon: 'parking', to: '/', hint: 'Lugares, asignaciones y seguimiento' },
      ];
    default:
      return [];
  }
});
</script>

<template>
  <component :is="workspace" v-if="workspace !== AccessDeniedView" />
  <section v-else class="home">
    <div class="home__header">
      <div class="home__identity">
        <div class="home__avatar" aria-hidden="true">
          <Icon :name="roleInfo?.icon ?? 'user'" :size="22" />
        </div>
        <div>
          <p class="home__eyebrow">Punto de entrada</p>
          <h1 class="home__title">{{ auth.displayName || 'Usuario' }}</h1>
          <p class="home__sub">{{ roleInfo?.description ?? 'Sin rol operativo' }}</p>
        </div>
      </div>
      <div class="home__meta">
        <span class="home__pill">Rol: {{ roleInfo?.label ?? 'sin rol' }}</span>
      </div>
    </div>

    <Card v-if="actions.length" level="2" title="Acciones disponibles">
      <div class="home__grid">
        <RouterLink v-for="action in actions" :key="action.label" :to="action.to" class="home__card">
          <div class="home__card-icon">
            <Icon :name="action.icon" :size="20" />
          </div>
          <div class="home__card-body">
            <p class="home__card-title">{{ action.label }}</p>
            <p class="home__card-hint">{{ action.hint }}</p>
          </div>
          <Icon class="home__card-arrow" name="chevron-right" :size="16" />
        </RouterLink>
      </div>
    </Card>

    <AccessDeniedView />
  </section>
</template>

<style scoped>
.home {
  display: flex;
  flex-direction: column;
  gap: 1rem;
  padding: 1rem 0;
}

.home__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
  flex-wrap: wrap;
  background: var(--ink);
  color: var(--on-ink);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-soft);
  padding: 1.25rem;
}

.home__identity {
  display: flex;
  align-items: center;
  gap: 0.9rem;
}

.home__avatar {
  display: grid;
  place-items: center;
  width: 52px;
  height: 52px;
  border-radius: var(--radius-pill);
  background: var(--accent);
  color: var(--on-accent);
  flex: none;
}

.home__eyebrow {
  font-size: 0.72rem;
  text-transform: uppercase;
  letter-spacing: 0.12em;
  color: var(--on-ink-muted);
}

.home__title {
  font-size: 1.4rem;
  font-weight: 800;
  margin: 0.15rem 0;
  color: var(--on-ink);
}

.home__sub {
  font-size: 0.88rem;
  color: var(--on-ink-muted);
}

.home__meta {
  display: flex;
  align-items: center;
  gap: 0.4rem;
}

.home__pill {
  display: inline-flex;
  align-items: center;
  min-height: 2rem;
  padding: 0 0.9rem;
  border-radius: var(--radius-pill);
  background: var(--ink-2);
  font-size: 0.78rem;
  font-weight: 700;
  color: var(--on-ink);
}

.home__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 0.7rem;
}

.home__card {
  display: flex;
  align-items: center;
  gap: 0.8rem;
  min-height: var(--control-h);
  padding: 0.9rem 1rem;
  border-radius: var(--radius-lg);
  background: var(--surface-2);
  color: inherit;
  text-decoration: none;
  transition: background-color 0.15s ease, transform 0.1s ease;
}

.home__card:hover {
  background: var(--surface-3);
}

.home__card:active {
  transform: scale(0.985);
}

.home__card:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.home__card-icon {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  border-radius: var(--radius-pill);
  background: var(--accent-soft);
  color: var(--accent-text);
  flex: none;
}

.home__card-body {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  min-width: 0;
}

.home__card-title {
  font-size: 0.95rem;
  font-weight: 700;
}

.home__card-hint {
  font-size: 0.78rem;
  color: var(--muted);
}

.home__card-arrow {
  margin-left: auto;
  color: var(--muted);
}

:root[data-theme='dark'] .home__header {
  border: 1px solid var(--border);
}

@media (max-width: 640px) {
  .home__header {
    flex-direction: column;
    align-items: flex-start;
  }

  .home__meta {
    align-self: flex-start;
  }
}
</style>
