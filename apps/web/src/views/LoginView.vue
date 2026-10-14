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
    required('password', 'Contraseña', password.value),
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
import CarTop from '@/components/CarTop.vue';
</script>

<template>
  <div class="auth">
    <div class="auth__layout">
      <section class="auth__brand-panel">
        <img class="auth__mark" :src="logo" alt="ValetParking" />
        <h1 class="auth__name">ValetParking</h1>
        <p class="auth__sub">Inicia sesión para operar</p>
        <div class="auth__bays" aria-hidden="true">
          <span class="auth__bay"><CarTop color="#2f6df6" /></span>
          <span class="auth__bay auth__bay--free">P</span>
          <span class="auth__bay"><CarTop color="var(--accent)" /></span>
          <span class="auth__bay"><CarTop color="#f2a900" /></span>
        </div>
      </section>
      <form class="auth__form" novalidate @submit.prevent="submit">
        <div v-if="showApkInstall && apkRelease && !apkDismissed" class="apk">
          <div class="apk__body">
            <p class="apk__title">Descarga la app</p>
            <p class="apk__meta">ValetParking v{{ apkRelease.version }}</p>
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
          <span class="field__label">Contraseña</span>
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
              :aria-label="showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'"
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
  background: var(--bg);
  display: flex;
  justify-content: center;
}

.auth__layout {
  width: 100%;
  max-width: 480px;
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
}

.auth__brand-panel {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  justify-content: flex-end;
  gap: 0.6rem;
  padding: calc(2.2rem + var(--safe-top)) 1.6rem 5.5rem;
  background: var(--ink);
  color: var(--on-ink);
  border-radius: 0 0 var(--radius-xl) var(--radius-xl);
  min-height: 38dvh;
}

.auth__mark {
  width: 76px;
  height: 76px;
  object-fit: contain;
  border-radius: var(--radius-lg);
  background: var(--ink-2);
  padding: 0.55rem;
  box-shadow: var(--shadow-pop);
}

.auth__name {
  font-size: 2rem;
  font-weight: 800;
  letter-spacing: -0.03em;
  color: var(--on-ink);
}

.auth__sub {
  font-size: 0.95rem;
  color: var(--on-ink-muted);
}

.auth__form {
  position: relative;
  width: calc(100% - 2rem);
  margin: -3.5rem auto 0;
  display: flex;
  flex-direction: column;
  gap: 1rem;
  background: var(--surface);
  border: 1px solid transparent;
  border-radius: var(--radius-xl);
  box-shadow: var(--shadow-pop);
  padding: 1.5rem 1.3rem 1.4rem;
  margin-bottom: calc(1.5rem + var(--safe-bottom));
}

:root[data-theme='dark'] .auth__form {
  border-color: var(--border);
}

.auth__header {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
}

.auth__title {
  font-size: 1.35rem;
  font-weight: 800;
}

.auth__hint {
  font-size: 0.85rem;
  color: var(--muted);
}

.field {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}

.field__label {
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--text-2);
}

.field__control {
  position: relative;
  display: flex;
  align-items: center;
}

.field__icon {
  position: absolute;
  left: 1rem;
  display: grid;
  place-items: center;
  color: var(--muted);
  pointer-events: none;
}

.field__action {
  position: absolute;
  right: 0.35rem;
  display: grid;
  place-items: center;
  width: var(--tap);
  height: var(--tap);
  border-radius: var(--radius-pill);
  border: 0;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}

.field__action:hover {
  color: var(--text);
  background: var(--surface-3);
}

.field__action:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.field__input {
  width: 100%;
  height: var(--control-h);
  padding: 0 1rem;
  border-radius: var(--radius-pill);
  border: 1px solid transparent;
  background: var(--surface-2);
  color: var(--text);
  font-family: inherit;
  font-size: 16px;
}

:root[data-theme='dark'] .field__input {
  border-color: var(--border);
}

.field__input--with-icon {
  padding-left: 2.7rem;
}

.field__input--with-action {
  padding-right: 3.2rem;
}

.field__input:focus {
  outline: 2px solid var(--accent-line);
  outline-offset: 1px;
  border-color: var(--accent);
  background: var(--surface);
}

.field--invalid .field__input {
  border-color: var(--bad-line);
  box-shadow: inset 0 0 0 1px var(--bad-line);
}

.field--invalid .field__label {
  color: var(--bad);
}

.apk {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 0.7rem;
  padding: 0.85rem 1rem;
  border-radius: var(--radius-md);
  background: var(--accent-soft);
}

.apk__title {
  font-size: 0.9rem;
  font-weight: 700;
}

.apk__meta {
  font-size: 0.76rem;
  color: var(--muted);
}

.apk__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}

@media (min-width: 700px) {
  .auth__layout {
    justify-content: center;
    min-height: 100dvh;
  }

  .auth__brand-panel {
    min-height: 0;
    border-radius: var(--radius-xl) var(--radius-xl) 0 0;
    margin-top: 2rem;
  }

  .auth__form {
    margin-bottom: 2rem;
  }
}

.auth__bays {
  display: flex;
  justify-content: center;
  gap: 0.6rem;
  margin-top: 1.1rem;
  height: 92px;
}

.auth__bay {
  width: 52px;
  height: 100%;
  padding: 6px 7px;
  display: grid;
  place-items: center;
  border: 2px dashed color-mix(in srgb, var(--on-ink) 28%, transparent);
  border-radius: var(--radius-sm);
  font-weight: 800;
  color: var(--on-ink-muted);
}
</style>
