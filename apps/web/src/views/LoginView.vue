<script setup lang="ts">
/**
 * Inicio de sesion (modo live).
 */

import { ref } from 'vue';
import { useRouter } from 'vue-router';
import { useAuthStore } from '@/stores/auth';
import logo from '@/assets/logo-cars-parking.png';
import UiButton from '@/components/ui/Button.vue';
import Icon from '@/components/Icon.vue';

const auth = useAuthStore();
const router = useRouter();

const identifier = ref('');
const password = ref('');
const showPassword = ref(false);

async function submit(): Promise<void> {
  const ok = await auth.signIn(identifier.value, password.value);
  if (ok) await router.push('/');
}
</script>

<template>
  <div class="auth">
    <div class="auth__layout">
      <section class="auth__brand-panel">
        <img class="auth__mark" :src="logo" alt="Cars Parking" />
        <h1 class="auth__name">ValetParking</h1>
        <p class="auth__sub">Inicia sesion para operar</p>
      </section>
      <form class="auth__form" @submit.prevent="submit">
        <div class="auth__header">
          <h2 class="auth__title">Acceso</h2>
          <p class="auth__hint">Gestion de valet y parqueadero</p>
        </div>

        <label class="field">
          <span class="field__label">Documento o correo</span>
          <div class="field__control">
            <span class="field__icon" aria-hidden="true">
              <Icon name="id" :size="16" />
            </span>
            <input
              v-model="identifier"
              type="text"
              class="field__input field__input--with-icon"
              required
              autocomplete="username"
              placeholder="Ej. 222"
            />
          </div>
        </label>

        <label class="field">
          <span class="field__label">Contrasena</span>
          <div class="field__control">
            <span class="field__icon" aria-hidden="true">
              <Icon name="lock" :size="16" />
            </span>
            <input
              v-model="password"
              :type="showPassword ? 'text' : 'password'"
              class="field__input field__input--with-icon field__input--with-action"
              required
              autocomplete="current-password"
            />
            <button
              type="button"
              class="field__action"
              :aria-label="showPassword ? 'Ocultar contrasena' : 'Mostrar contrasena'"
              @click="showPassword = !showPassword"
            >
              <Icon :name="showPassword ? 'eye-off' : 'eye'" :size="16" />
            </button>
          </div>
        </label>

        <p v-if="auth.error" class="banner banner--error">{{ auth.error }}</p>

        <UiButton
          type="submit"
          variant="primary"
          size="lg"
          full-width
          :loading="auth.loading"
          :disabled="auth.loading"
        >
          {{ auth.loading ? 'Entrando...' : 'Entrar' }}
        </UiButton>

        <p class="auth__alt">
          Las cuentas son creadas por el administrador. Si no tienes acceso, solicitalo.
        </p>
      </form>
    </div>
  </div>
</template>

<style scoped>
.auth {
  min-height: 100dvh;
  display: grid;
  place-items: center;
  padding: 1.1rem;
  background: radial-gradient(1200px 800px at 50% 0, var(--surface-2), var(--bg));
}

.auth__layout {
  width: 100%;
  max-width: 880px;
  display: grid;
  grid-template-columns: 1.1fr 1fr;
  gap: 1rem;
  align-items: stretch;
}

.auth__brand-panel {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 0.6rem;
  padding: 2rem;
  border-radius: var(--radius-xl);
  background: linear-gradient(180deg, var(--surface) 0%, var(--bg) 100%);
  border: 1px solid var(--border);
}

.auth__mark {
  width: 48px;
  height: 48px;
  object-fit: contain;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--surface-2);
  padding: 0.35rem;
}

.auth__name {
  font-size: 1.8rem;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.auth__sub {
  font-size: 0.88rem;
  color: var(--muted);
}

.auth__form {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 0.95rem;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-xl);
  padding: 1.6rem;
}

.auth__header {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}

.auth__title {
  font-size: 1.15rem;
  font-weight: 600;
}

.auth__hint {
  font-size: 0.8rem;
  color: var(--muted);
}

.field {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}

.field__label {
  font-size: 0.72rem;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--text-2);
}

.field__control {
  position: relative;
  display: flex;
  align-items: center;
}

.field__icon {
  position: absolute;
  left: 0.6rem;
  display: grid;
  place-items: center;
  color: var(--muted);
}

.field__action {
  position: absolute;
  right: 0.4rem;
  display: grid;
  place-items: center;
  width: 2rem;
  height: 2rem;
  border-radius: var(--radius-md);
  border: 1px solid transparent;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}

.field__action:hover {
  color: var(--text);
  background: var(--surface-2);
}

.field__action:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.field__input {
  width: 100%;
  height: 2.4rem;
  padding: 0 0.7rem;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--surface-2);
  color: var(--text);
  font-family: inherit;
  font-size: 0.9rem;
}

.field__input--with-icon {
  padding-left: 2rem;
}

.field__input--with-action {
  padding-right: 2.6rem;
}

.field__input:focus {
  outline: none;
  border-color: var(--accent-line);
  box-shadow: 0 0 0 3px var(--accent-soft);
  background: var(--surface-3);
}

.auth__alt {
  font-size: 0.78rem;
  color: var(--muted);
  text-align: center;
}

@media (max-width: 880px) {
  .auth__layout {
    grid-template-columns: 1fr;
    max-width: 420px;
  }

  .auth__brand-panel {
    padding: 1.4rem;
    text-align: center;
    align-items: center;
  }
}
</style>
