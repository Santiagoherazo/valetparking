<script setup lang="ts">
/**
 * Registro de clientes (modo live).
 *
 * El rol CLIENT y el perfil en `public.users` los asigna un trigger de la base
 * a partir de `options.data`; aqui solo se recogen esos campos.
 */

import { reactive, ref } from 'vue';
import { RouterLink, useRouter } from 'vue-router';
import { useAuthStore } from '@/stores/auth';

const auth = useAuthStore();
const router = useRouter();

const DOCUMENT_TYPES = ['CC', 'CE', 'NIT', 'PASSPORT', 'OTHER'] as const;

const form = reactive({
  name: '',
  lastName: '',
  documentType: 'CC',
  documentNumber: '',
  phone: '',
  email: '',
  password: '',
});

const needsConfirmation = ref(false);

async function submit(): Promise<void> {
  const result = await auth.signUp({
    email: form.email.trim(),
    password: form.password,
    name: form.name.trim(),
    lastName: form.lastName.trim(),
    documentType: form.documentType,
    documentNumber: form.documentNumber.trim(),
    phone: form.phone.trim(),
  });
  if (result.needsConfirmation) {
    needsConfirmation.value = true;
    return;
  }
  if (!auth.error) await router.push('/');
}
</script>

<template>
  <div class="auth">
    <form class="auth__card" @submit.prevent="submit">
      <div class="auth__brand">
        <span class="auth__mark">V</span>
        <div>
          <p class="auth__name">Crear cuenta</p>
          <p class="auth__sub">Registro de clientes</p>
        </div>
      </div>

      <template v-if="needsConfirmation">
        <p class="auth__notice">
          Revisa tu correo para confirmar la cuenta y luego inicia sesion.
        </p>
        <RouterLink class="auth__submit auth__submit--link" to="/login">Ir a iniciar sesion</RouterLink>
      </template>

      <template v-else>
        <div class="row">
          <label class="field">
            <span class="field__label">Nombre</span>
            <input v-model="form.name" class="field__input" required />
          </label>
          <label class="field">
            <span class="field__label">Apellido</span>
            <input v-model="form.lastName" class="field__input" />
          </label>
        </div>

        <div class="row">
          <label class="field">
            <span class="field__label">Tipo doc.</span>
            <select v-model="form.documentType" class="field__input">
              <option v-for="doc in DOCUMENT_TYPES" :key="doc" :value="doc">{{ doc }}</option>
            </select>
          </label>
          <label class="field">
            <span class="field__label">Documento</span>
            <input v-model="form.documentNumber" class="field__input" />
          </label>
        </div>

        <label class="field">
          <span class="field__label">Telefono</span>
          <input v-model="form.phone" class="field__input" autocomplete="tel" />
        </label>

        <label class="field">
          <span class="field__label">Correo</span>
          <input v-model="form.email" type="email" class="field__input" required autocomplete="email" />
        </label>

        <label class="field">
          <span class="field__label">Contrasena</span>
          <input
            v-model="form.password"
            type="password"
            class="field__input"
            required
            minlength="6"
            autocomplete="new-password"
          />
        </label>

        <p v-if="auth.error" class="auth__error">{{ auth.error }}</p>

        <button type="submit" class="auth__submit" :disabled="auth.loading">
          {{ auth.loading ? 'Creando...' : 'Crear cuenta' }}
        </button>

        <p class="auth__alt">
          Ya tienes cuenta? <RouterLink to="/login">Inicia sesion</RouterLink>
        </p>
      </template>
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
  max-width: 400px;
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
  background: var(--accent);
  color: #0b0d12;
  font-weight: 700;
  display: grid;
  place-items: center;
}

.auth__name {
  font-weight: 600;
}

.auth__sub {
  font-size: 0.72rem;
  color: var(--muted);
}

.row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.7rem;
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
  width: 100%;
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

.auth__notice {
  font-size: 0.8rem;
  color: var(--good);
  background: var(--good-soft);
  border: 1px solid var(--good-line);
  border-radius: 6px;
  padding: 0.6rem;
}

.auth__submit {
  background: var(--accent);
  color: #0b0d12;
  border: 0;
  border-radius: 6px;
  padding: 0.55rem;
  font-weight: 600;
  font-size: 0.85rem;
  cursor: pointer;
  text-align: center;
}

.auth__submit--link {
  text-decoration: none;
}

.auth__submit--link:hover {
  text-decoration: none;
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
