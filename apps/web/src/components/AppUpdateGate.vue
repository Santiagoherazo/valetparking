<script setup lang="ts">
/**
 * Gate de actualizaciones en tiempo real.
 *
 * Consulta `app_releases` al arrancar, cada 5 minutos y al volver a la pestana:
 *   * Web: si hay una version mas nueva, ofrece recargar (obligatorio si el
 *     release lo marca o si la version actual quedo por debajo del minimo).
 *   * Android en el navegador: invita a instalar el APK (modal descartable).
 *   * Android nativo: avisa si hay una version mas nueva del APK.
 */

import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { isLiveMode } from '@/lib/supabase';
import {
  checkForUpdate,
  isAndroid,
  isNativePlatform,
  nativeAppVersion,
  type ReleaseInfo,
  type UpdateState,
} from '@/lib/updates';
import { APP_VERSION } from '@/version';

const DISMISS_KEY = 'cp-apk-install-dismissed';

const route = useRoute();
const state = ref<UpdateState | null>(null);
const apkRelease = ref<ReleaseInfo | null>(null);
const dismissed = ref(false);
const installDismissed = ref(false);
const visible = ref(typeof document === 'undefined' || document.visibilityState === 'visible');

const android = isAndroid();
const nativeApp = isNativePlatform();
/** Android abierto en el navegador (aun sin instalar): ofrecer la app. */
const androidBrowser = android && !nativeApp;

let timer: ReturnType<typeof setInterval> | undefined;

function readDismissed(version: string): boolean {
  try {
    return localStorage.getItem(DISMISS_KEY) === version;
  } catch {
    return false;
  }
}

async function run(): Promise<void> {
  if (!isLiveMode) return;
  try {
    // En la app nativa la version "actual" para Android es la del APK
    // instalado (Capacitor), no la del JS remoto (APP_VERSION).
    const currentNative = nativeApp ? await nativeAppVersion() : null;
    const currentForAndroid = currentNative ?? APP_VERSION;
    const [web, androidRelease] = await Promise.all([
      // En la app nativa no aplica el canal web: el bundle viene embebido en
      // el APK y `reload()` no lo actualiza, asi que el modal (especialmente
      // el obligatorio) se repetiria sin salida.
      nativeApp ? Promise.resolve(null) : checkForUpdate('web'),
      android || androidBrowser
        ? checkForUpdate('android', currentForAndroid)
        : Promise.resolve(null),
    ]);
    state.value = web;
    const release = androidRelease?.release ?? null;
    if (release?.downloadUrl) {
      if (androidBrowser) {
        apkRelease.value = release;
        installDismissed.value = readDismissed(release.version);
      } else if (androidRelease?.available) {
        apkRelease.value = release;
      } else {
        apkRelease.value = null;
      }
    } else {
      apkRelease.value = null;
    }
  } catch {
    // Silencioso: una falla de red no debe interrumpir la operacion.
  }
}

function onVisibility(): void {
  visible.value = document.visibilityState === 'visible';
  if (visible.value) void run();
}

onMounted(() => {
  void run();
  timer = setInterval(() => void run(), 5 * 60 * 1000);
  document.addEventListener('visibilitychange', onVisibility);
});

onBeforeUnmount(() => {
  if (timer) clearInterval(timer);
  document.removeEventListener('visibilitychange', onVisibility);
});

const showWebGate = computed(
  () => Boolean(state.value?.available) && (!dismissed.value || state.value?.mandatory),
);
const mandatory = computed(() => Boolean(state.value?.mandatory || state.value?.unsupported));

/** En el login el aviso del APK ya lo muestra `LoginView`; aqui se duplicaria. */
const onAuthScreen = computed(() => Boolean(route.meta.public));

/** Android en el navegador: invita a instalar el APK. */
const showInstall = computed(
  () =>
    androidBrowser &&
    !onAuthScreen.value &&
    apkRelease.value !== null &&
    !installDismissed.value,
);
/** Dentro de la app nativa: avisa de una version mas nueva del APK. */
const showApkBanner = computed(
  () => !androidBrowser && apkRelease.value !== null && !dismissed.value,
);

async function reload(): Promise<void> {
  try {
    // Fuerza la comprobacion del service worker antes de recargar para que la
    // recarga pille el bundle nuevo en vez del precache anterior.
    const registration = await navigator.serviceWorker?.getRegistration?.();
    await registration?.update();
    await new Promise((resolve) => setTimeout(resolve, 600));
  } catch {
    /* sin SW o sin red: se recarga igual */
  }
  window.location.reload();
}

function downloadApk(): void {
  if (apkRelease.value?.downloadUrl) window.location.href = apkRelease.value.downloadUrl;
}

function dismissInstall(): void {
  installDismissed.value = true;
  if (apkRelease.value) {
    try {
      localStorage.setItem(DISMISS_KEY, apkRelease.value.version);
    } catch {
      // Sin persistencia: se volvera a ofrecer en la proxima visita.
    }
  }
}

function sizeLabel(bytes: number): string {
  if (!bytes) return '';
  return `${(bytes / 1_048_576).toFixed(1)} MB`;
}
</script>

<template>
  <div v-if="showWebGate" class="gate" role="alertdialog" aria-modal="true">
    <div class="gate__card">
      <p class="gate__eyebrow">Actualización disponible</p>
      <h2 class="gate__title">Nueva versión {{ state?.release?.version }}</h2>
      <p class="gate__text">
        Tienes la versión {{ state?.current }}. Hay mejoras y correcciones listas.
      </p>
      <p v-if="state?.release?.releaseNotes" class="gate__notes">
        {{ state.release.releaseNotes }}
      </p>
      <div class="gate__actions">
        <button type="button" class="btn btn--primary" @click="reload">Actualizar ahora</button>
        <button v-if="!mandatory" type="button" class="btn" @click="dismissed = true">
          Más tarde
        </button>
      </div>
      <p v-if="mandatory" class="gate__mandatory">
        Esta actualización es obligatoria para seguir operando.
      </p>
    </div>
  </div>

  <div v-if="showInstall" class="gate" role="dialog" aria-modal="true">
    <div class="gate__card">
      <p class="gate__eyebrow">App ValetParking</p>
      <h2 class="gate__title">Descarga la app</h2>
      <p class="gate__text">
        Instala la app en tu teléfono para operar y capturar evidencia más rapido. Versión
        {{ apkRelease?.version }} {{ sizeLabel(apkRelease?.sizeBytes ?? 0) }}.
      </p>
      <div class="gate__actions">
        <button type="button" class="btn btn--primary" @click="downloadApk">Descargar app</button>
        <button type="button" class="btn" @click="dismissInstall">Seguir en el navegador</button>
      </div>
      <p class="gate__mandatory">
        Se descarga el APK de Android. Si el sistema lo pide, habilita "Instalar apps desconocidas".
      </p>
    </div>
  </div>

  <div v-if="showApkBanner" class="apk">
    <div class="apk__text">
      <strong>App ValetParking {{ apkRelease?.version }}</strong>
      <span>Descarga la última versión para Android {{ sizeLabel(apkRelease?.sizeBytes ?? 0) }}</span>
    </div>
    <div class="apk__actions">
      <button type="button" class="btn btn--tiny btn--primary" @click="downloadApk">Descargar</button>
      <button type="button" class="btn btn--tiny" @click="dismissed = true">Cerrar</button>
    </div>
  </div>
</template>

<style scoped>
.gate {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: grid;
  place-items: center;
  background: rgba(6, 8, 12, 0.72);
  backdrop-filter: blur(3px);
  padding: 1rem;
}

.gate__card {
  width: min(420px, 100%);
  background: var(--surface);
  border: 1px solid var(--border-strong);
  border-radius: 12px;
  padding: 1.2rem 1.3rem;
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.45);
}

.gate__eyebrow {
  font-size: 0.64rem;
  text-transform: uppercase;
  letter-spacing: 0.1em;
  color: var(--accent);
}

.gate__title {
  font-size: 1.2rem;
  margin: 0.2rem 0 0.4rem;
}

.gate__text,
.gate__notes {
  font-size: 0.82rem;
  color: var(--text-2);
}

.gate__notes {
  margin-top: 0.4rem;
  padding: 0.5rem 0.6rem;
  background: var(--surface-2);
  border-radius: 6px;
  border: 1px solid var(--border);
}

.gate__actions {
  display: flex;
  gap: 0.5rem;
  margin-top: 0.9rem;
}

.gate__mandatory {
  font-size: 0.72rem;
  color: var(--warn);
  margin-top: 0.6rem;
}

.apk {
  position: fixed;
  left: 50%;
  bottom: 1rem;
  transform: translateX(-50%);
  z-index: 900;
  display: flex;
  align-items: center;
  gap: 1rem;
  background: var(--surface-3);
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  padding: 0.6rem 0.8rem;
  box-shadow: 0 12px 30px rgba(0, 0, 0, 0.4);
  max-width: min(560px, calc(100% - 2rem));
}

.apk__text {
  display: flex;
  flex-direction: column;
  font-size: 0.78rem;
}

.apk__text span {
  color: var(--muted);
  font-size: 0.7rem;
}

.apk__actions {
  display: flex;
  gap: 0.4rem;
  margin-left: auto;
}
</style>
