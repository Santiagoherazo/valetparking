<script setup lang="ts">
/**
 * Inicio de sesion (modo live).
 */

import { ref } from 'vue';
import { useRouter } from 'vue-router';
import { useAuthStore } from '@/stores/auth';
import logo from '@/assets/logo-cars-parking.png';

const auth = useAuthStore();
const router = useRouter();

const identifier = ref('');
const password = ref('');

async function submit(): Promise<void> {
  const ok = await auth.signIn(identifier.value, password.value);
  if (ok) await router.push('/');
}
</script>

<template>
  <div class="auth">
    <form class="auth__card" @submit.prevent="submit">
      <div class="auth__brand">
        <img class="auth__mark" :src="logo" alt="Cars Parking" />
        <div>
          <p class="auth__name">ValetParking</p>
          <p class="auth__sub">Inicia sesion para operar</p>
        </div>
      </div>

      <label class="field">
        <span class="field__label">Documento o correo</span>
        <input
          v-model="identifier"
          type="text"
          class="field__input"
          required
          autocomplete="username"
          placeholder="Ej. 222"
        />
      </label>

      <label class="field">
        <span class="field__label">Contrasena</span>
        <input
          v-model="password"
          type="password"
          class="field__input"
          required
          autocomplete="current-password"
        />
      </label>

      <p v-if="auth.error" class="auth__error">{{ auth.error }}</p>

      <button type="submit" class="auth__submit" :disabled="auth.loading">
        {{ auth.loading ? 'Entrando...' : 'Entrar' }}
      </button>

      <p class="auth__alt">
        Las cuentas son creadas por el administrador. Si no tienes acceso, solicitalo.
      </p>
    </form>
  </div>
</template>

<style scoped>
.auth {
  min-height: 100vh;
  display: grid;
  place-items: center;
  padding: 1.5rem;
  background: var(--bg);
}

.auth__card {
  width: 100%;
  max-width: 360px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 1.5rem;
  display: flex;
  flex-direction: column;
  gap: 0.9rem;
}

.auth__brand {
  display: flex;
  align-items: center;
  gap: 0.65rem;
  margin-bottom: 0.4rem;
}

.auth__mark {
  width: 34px;
  height: 34px;
  border-radius: 8px;
  background: #f4f5f7;
  padding: 3px;
  object-fit: contain;
  flex: none;
}

.auth__name {
  font-weight: 600;
}

.auth__sub {
  font-size: 0.72rem;
  color: var(--muted);
}

.field {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}

.field__label {
  font-size: 0.66rem;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--muted);
}

.field__input {
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: 6px;
  color: var(--text);
  font-size: 0.85rem;
  padding: 0.5rem 0.6rem;
  font-family: inherit;
}

.field__input:focus {
  outline: none;
  border-color: var(--accent);
}

.auth__error {
  font-size: 0.76rem;
  color: var(--bad);
  background: var(--bad-soft);
  border: 1px solid var(--bad-line);
  border-radius: 6px;
  padding: 0.45rem 0.6rem;
}

.auth__submit {
  background: var(--accent);
  color: var(--on-accent);
  border: 0;
  border-radius: 6px;
  padding: 0.55rem;
  font-weight: 600;
  font-size: 0.85rem;
  cursor: pointer;
}

.auth__submit:disabled {
  opacity: 0.6;
  cursor: default;
}

.auth__alt {
  font-size: 0.76rem;
  color: var(--muted);
  text-align: center;
}
</style>
