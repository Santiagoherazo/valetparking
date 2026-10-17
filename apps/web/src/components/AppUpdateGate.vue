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

import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { isLiveMode } from '@/lib/supabase';
import {
  checkForUpdate,
  compareVersions,
  isAndroid,
  isNativePlatform,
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
const apkDownloading = ref(false);
const apkProgress = ref(0);
const apkDownloaded = ref(false);
const apkError = ref<string | null>(null);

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
    const [web, androidRelease] = await Promise.all([
      // En la app nativa no aplica el canal web: el bundle viene embebido en
      // el APK y `reload()` no lo actualiza, asi que el modal (especialmente
      // el obligatorio) se repetiria sin salida.
      nativeApp ? Promise.resolve(null) : checkForUpdate('web'),
      android || androidBrowser ? checkForUpdate('android') : Promise.resolve(null),
    ]);
    state.value = web;
    const release = androidRelease?.release ?? null;
    if (release?.downloadUrl) {
      if (androidBrowser) {
        apkRelease.value = release;
        installDismissed.value = readDismissed(release.version);
      } else if (compareVersions(release.version, APP_VERSION) > 0) {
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
  stopCountdown();
  document.removeEventListener('visibilitychange', onVisibility);
});

/** Un solo aviso de version web: si hay una nueva, se recarga sola en 5 s. */
const showWebGate = computed(() => Boolean(state.value?.available));

/** En el login el aviso del APK ya lo muestra `LoginView`; aqui se duplicaria. */
const onAuthScreen = computed(() => Boolean(route.meta.public));

/** Android en el navegador: invita a instalar el APK. */
const showInstall = computed(
  () =>
    androidBrowser &&
    !onAuthScreen.value &&
    apkRelease.value !== null &&
    !installDismissed.value &&
    !showWebGate.value,
);

/** Cuenta regresiva del aviso web: al llegar a 0 se recarga sola. */
const countdown = ref(0);
const autoReloadBlocked = ref(false);
let countdownTimer: ReturnType<typeof setInterval> | undefined;

const RELOAD_KEY = 'vp-update-reloaded';

/** Evita un bucle: si ya recargamos por esta version, no volver a hacerlo. */
function alreadyReloaded(version: string): boolean {
  try {
    return sessionStorage.getItem(RELOAD_KEY) === version;
  } catch {
    return false;
  }
}

function markReloaded(version: string | undefined): void {
  if (!version) return;
  try {
    sessionStorage.setItem(RELOAD_KEY, version);
  } catch {
    /* sin persistencia: se permite un reintento manual */
  }
}

function stopCountdown(): void {
  if (countdownTimer) {
    clearInterval(countdownTimer);
    countdownTimer = undefined;
  }
}

function startCountdown(): void {
  stopCountdown();
  const version = state.value?.release?.version;
  // Ya recargamos por esta version y sigue apareciendo: dejar el boton manual.
  if (version && alreadyReloaded(version)) {
    autoReloadBlocked.value = true;
    countdown.value = 0;
    return;
  }
  autoReloadBlocked.value = false;
  countdown.value = 5;
  countdownTimer = setInterval(() => {
    // En segundo plano no se cuenta: se espera a que la pestaña vuelva.
    if (document.visibilityState !== 'visible') return;
    countdown.value -= 1;
    if (countdown.value <= 0) {
      stopCountdown();
      markReloaded(version);
      void reload();
    }
  }, 1000);
}

function reloadNow(): void {
  markReloaded(state.value?.release?.version);
  void reload();
}

watch(
  showWebGate,
  (active) => {
    if (active) startCountdown();
    else stopCountdown();
  },
  { immediate: true },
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

async function downloadApk(): Promise<void> {
  const url = apkRelease.value?.downloadUrl;
  if (!url) return;
  apkError.value = null;
  apkDownloading.value = true;
  apkProgress.value = 0;
  apkDownloaded.value = false;
  try {
    const response = await fetch(url, { cache: 'no-cache' });
    if (!response.ok) throw new Error(`Error ${response.status}`);
    const total = Number(response.headers.get('content-length') || '0');
    const reader = response.body?.getReader();
    const chunks: BlobPart[] = [];
    if (reader) {
      let received = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          received += value.length;
          if (total > 0) {
            apkProgress.value = Math.min(100, Math.round((received / total) * 100));
          } else {
            apkProgress.value = Math.min(95, apkProgress.value + 10);
          }
        }
      }
    }
    const blob = new Blob(chunks as BlobPart[], { type: 'application/vnd.android.package-archive' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    const filename = url.split('?')[0]?.split('/').pop();
    a.download = filename && filename.length > 0 ? filename : 'valetparking.apk';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(a.href);
    apkProgress.value = 100;
    apkDownloaded.value = true;
  } catch (e) {
    apkError.value = e instanceof Error ? e.message : 'No se pudo descargar el APK';
  } finally {
    apkDownloading.value = false;
  }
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
  <div v-if="showWebGate" class="toast" role="alert">
    <div class="toast__text">
      <strong>Actualización disponible · v{{ state?.release?.version }}</strong>
      <span v-if="!autoReloadBlocked">Tienes la {{ state?.current }}. Se recargará sola.</span>
      <span v-else>Tienes la {{ state?.current }}. Toca Actualizar para continuar.</span>
    </div>
    <button type="button" class="btn btn--tiny btn--primary" @click="reloadNow">
      Actualizar
      <span v-if="!autoReloadBlocked" class="toast__count">({{ countdown }}s)</span>
    </button>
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

  <div v-if="apkDownloading || apkDownloaded" class="gate" role="dialog" aria-modal="true">
    <div class="gate__card">
      <p class="gate__eyebrow">Actualización de app</p>
      <h2 class="gate__title">{{ apkDownloaded ? 'Descarga completada' : 'Descargando APK...' }}</h2>
      <p v-if="apkDownloading && !apkDownloaded" class="gate__text">
        Descargando la última versión {{ apkRelease?.version }}. Esto puede tardar unos segundos.
      </p>
      <div v-if="apkDownloading && !apkDownloaded" class="progress">
        <div class="progress__bar" :style="{ width: apkProgress + '%' }"></div>
      </div>
      <p v-if="apkProgress > 0 && apkDownloading && !apkDownloaded" class="gate__text">{{ apkProgress }}%</p>
      <p v-if="apkDownloaded" class="gate__text">
        El archivo se ha descargado. Instala el APK en tu dispositivo y, si es necesario, vuelve a abrir la app.
      </p>
      <p v-if="apkError" class="gate__mandatory">{{ apkError }}</p>
      <div class="gate__actions">
        <button v-if="apkDownloaded" type="button" class="btn btn--primary" @click="reload">Recargar página</button>
        <button v-if="apkDownloaded" type="button" class="btn" @click="apkDownloaded = false; installDismissed = true">Cerrar</button>
      </div>
      <p v-if="apkDownloading && !apkDownloaded" class="gate__mandatory">No cierres esta ventana hasta que finalice la descarga.</p>
    </div>
  </div>

  <div v-if="showApkBanner" class="apk">
    <div class="apk__text">
      <strong>App ValetParking {{ apkRelease?.version }}</strong>
      <span>Descarga la última versión para Android {{ sizeLabel(apkRelease?.sizeBytes ?? 0) }}</span>
    </div>
    <div class="apk__actions">
      <button type="button" class="btn btn--tiny btn--primary" @click="downloadApk">
        Descargar
        <span v-if="!apkDownloading" class="apk__count">({{ countdown > 0 && showWebGate ? countdown : 5 }}s)</span>
      </button>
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
  place-items: end center;
  background: var(--overlay);
  backdrop-filter: blur(3px);
  padding: 0;
}

.gate__card {
  width: min(480px, 100%);
  max-height: 92dvh;
  overflow: auto;
  background: var(--surface);
  border: 1px solid transparent;
  border-radius: var(--radius-xl) var(--radius-xl) 0 0;
  padding: 1.4rem 1.3rem calc(1.4rem + var(--safe-bottom));
  box-shadow: var(--shadow-pop);
}

:root[data-theme='dark'] .gate__card {
  border-color: var(--border);
}

.gate__eyebrow {
  display: inline-block;
  font-size: 0.68rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--accent-text);
  background: var(--accent-soft);
  padding: 0.2rem 0.65rem;
  border-radius: var(--radius-pill);
}

.gate__title {
  font-size: 1.35rem;
  font-weight: 800;
  margin: 0.6rem 0 0.4rem;
}

.gate__text,
.gate__notes {
  font-size: 0.88rem;
  color: var(--text-2);
}

.gate__notes {
  margin-top: 0.5rem;
  padding: 0.7rem 0.85rem;
  background: var(--surface-2);
  border-radius: var(--radius-md);
}

.gate__actions {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  margin-top: 1.1rem;
}

.gate__actions .btn {
  min-height: var(--control-h);
  font-size: 0.95rem;
  padding: 0 1.2rem;
}

.gate__actions .btn--primary {
  box-shadow: 0 8px 18px -8px color-mix(in srgb, var(--accent) 70%, transparent);
}

.gate__mandatory {
  font-size: 0.78rem;
  color: var(--warn);
  margin-top: 0.75rem;
}

.apk,
.toast {
  position: fixed;
  left: 50%;
  bottom: calc(var(--bottom-nav-h) + var(--bottom-nav-gap) * 2 + var(--safe-bottom));
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.75rem;
  background: var(--surface);
  color: var(--text);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-lg);
  padding: 0.75rem 0.9rem;
  box-shadow: var(--shadow-pop);
  width: min(560px, calc(100% - 2rem));
}

.apk {
  z-index: 900;
}

.toast {
  z-index: 950;
  border-color: var(--accent-line);
}

.apk__text,
.toast__text {
  display: flex;
  flex-direction: column;
  font-size: 0.85rem;
  min-width: 0;
}

.apk__text span,
.toast__text span {
  color: var(--muted);
  font-size: 0.75rem;
}

.toast .btn {
  margin-left: auto;
  min-height: var(--tap);
  padding: 0 1rem;
}

.apk__actions {
  display: flex;
  gap: 0.4rem;
  margin-left: auto;
}

.apk__actions .btn {
  min-height: var(--tap);
  padding: 0 1rem;
}

.toast__count,
.apk__count {
  margin-left: 0.25rem;
  font-variant-numeric: tabular-nums;
  opacity: 0.9;
}

@media (min-width: 700px) {
  .gate {
    place-items: center;
    padding: 1rem;
  }

  .gate__card {
    border-radius: var(--radius-xl);
  }

  .gate__actions {
    flex-direction: row-reverse;
  }

  .gate__actions .btn {
    flex: 1;
  }
}
.progress {
  width: 100%;
  height: 8px;
  background: var(--surface-2);
  border-radius: var(--radius-pill);
  overflow: hidden;
  margin-top: 0.75rem;
}

.progress {
  width: 100%;
  height: 8px;
  background: var(--surface-2);
  border-radius: var(--radius-pill);
  overflow: hidden;
  margin-top: 0.75rem;
}

.progress__bar {
  height: 100%;
  background: var(--accent);
  transition: width 200ms ease;

}</style>
