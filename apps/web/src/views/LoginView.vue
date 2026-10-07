<script setup lang="ts">
/**
 * Inicio de sesion (modo live).
 */

import { ref, computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useAuthStore } from '@/stores/auth';
import logo from '@/assets/logo.png';
import UiButton from '@/components/ui/Button.vue';
import Icon from '@/components/Icon.vue';
import { required, validate } from '@/lib/validation';
import {
  isAndroid,
  isNativePlatform,
  fetchLatestRelease,
  type ReleaseInfo,
} from '@/lib/updates';

const auth = useAuthStore();
const route = useRoute();
const router = useRouter();

const identifier = ref('');
const password = ref('');
/** Fallos de los propios campos, aparte de `auth.error` que viene del servidor. */
const formError = ref<string | null>(null);
const invalidKeys = ref<string[]>([]);
const showPassword = ref(false);

const APK_DISMISS_KEY = 'cp-apk-login-dismissed';
const android = isAndroid();
const nativeApp = isNativePlatform();
const showApkInstall = computed(() => android && !nativeApp);
const apkRelease = ref<ReleaseInfo | null>(null);
const apkDismissed = ref(false);

async function loadApk(): Promise<void> {
  if (!showApkInstall.value) return;
  try {
    const release = await fetchLatestRelease('android');
    if (!release?.downloadUrl) return;
    apkRelease.value = release;
    try {
      apkDismissed.value = localStorage.getItem(APK_DISMISS_KEY) === release.version;
    } catch {
      apkDismissed.value = false;
    }
  } catch {
    apkRelease.value = null;
  }
}

function downloadApk(): void {
  const url = apkRelease.value?.downloadUrl;
  if (url) window.location.href = url;
}

function dismissApk(): void {
  apkDismissed.value = true;
  const version = apkRelease.value?.version;
  if (version) {
    try {
      localStorage.setItem(APK_DISMISS_KEY, version);
    } catch {
      /* sin persistencia: se oculta solo en esta sesion */
    }
  }
}

loadApk();

async function submit(): Promise<void> {
  // El `required` nativo solo funcionaba al pulsar Intro dentro del formulario:
  // ademas el navegador cortaba antes de que el mensaje de la vista pudiera
  // pintarse. La validacion es JS para que siempre se vea en el mismo banner.
  const result = validate([
    required('identifier', 'Documento o correo', identifier.value),
    required('password', 'Contrasena', password.value),
  ]);
  if (!result.ok) {
    invalidKeys.value = result.keys;
    formError.value = result.message;
    return;
  }
  invalidKeys.value = [];
  formError.value = null;

  const ok = await auth.signIn(identifier.value, password.value);
  if (!ok) return;
  // Respeta el deep link que dejo el guard (`/login?redirect=...`); solo
  // rutas internas para no abrir la puerta a un redirect externo.
  const redirect = route.query.redirect;
  const target =
    typeof redirect === 'string' && redirect.startsWith('/') && !redirect.startsWith('//')
      ? redirect
      : '/';
  await router.push(target);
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
      <form class="auth__form" novalidate @submit.prevent="submit">
        <div v-if="showApkInstall && apkRelease && !apkDismissed" class="apk">
          <div class="apk__body">
            <p class="apk__title">Descarga la app</p>
            <p class="apk__meta">Cars Parking v{{ apkRelease.version }}</p>
          </div>
          <div class="apk__actions">
            <UiButton type="button" size="sm" variant="primary" @click="downloadApk">
              Descargar
            </UiButton>
            <UiButton type="button" size="sm" variant="ghost" @click="dismissApk">
              Continuar en navegador
            </UiButton>
          </div>
        </div>

        <div class="auth__header">
          <h2 class="auth__title">Acceso</h2>
          <p class="auth__hint">Gestion de valet y parqueadero</p>
        </div>

        <label class="field" :class="{ 'field--invalid': invalidKeys.includes('identifier') }">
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

        <label class="field" :class="{ 'field--invalid': invalidKeys.includes('password') }">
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

        <p v-if="auth.error || formError" class="banner banner--error" role="alert">
          {{ auth.error || formError }}
        </p>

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

.apk {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 0.7rem;
  padding: 0.8rem 0.9rem;
  border-radius: var(--radius-md);
  background: var(--surface-2);
  border: 1px solid var(--accent-line);
}

.apk__title {
  font-size: 0.9rem;
  font-weight: 500;
}

.apk__meta {
  font-size: 0.76rem;
  color: var(--muted);
}

.apk__actions {
  display: flex;
  gap: 0.5rem;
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
