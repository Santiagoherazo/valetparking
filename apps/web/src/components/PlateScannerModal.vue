<script setup lang="ts">
/**
 * Escaner de placa en vivo.
 *
 * Abre la camara trasera con `getUserMedia` y lee la placa directamente de los
 * fotogramas del video, sin tomar foto: cada ~0.7 s se reconoce un fotograma
 * (Tesseract, 100 % en el dispositivo) hasta reunir votos suficientes para la
 * misma placa. Al confirmarla el usuario la aplica con un toque.
 *
 * La camara puede fallar (sin permiso, sin dispositivo, contexto no seguro):
 * en ese caso se ofrece leer una foto ya tomada como respaldo.
 */

import { onBeforeUnmount, onMounted, ref } from 'vue';
import Icon from '@/components/Icon.vue';
import UiButton from '@/components/ui/Button.vue';
import {
  onOcrLoadProgress,
  readPlateFromLiveFrame,
  readPlateFromPhoto,
  type LiveGuide,
} from '@/lib/plate-ocr';

const props = withDefaults(defineProps<{ confirmVotes?: number }>(), { confirmVotes: 3 });

const emit = defineEmits<{
  (event: 'detected', plate: string): void;
  (event: 'cancel'): void;
}>();

const FALLBACK = 'Usa "Subir foto" para leer una imagen.';

/**
 * Zona del marco: coincide con el CSS (`.psm__stage` 4/3 y `.psm__reticle` con
 * `inset: 12% 6%`). Si cambias uno, cambia el otro: el OCR solo lee esa zona.
 */
const GUIDE: LiveGuide = { aspect: 4 / 3, insetX: 0.06, insetY: 0.12 };

/** Peso del voto de una lectura con caracteres corregidos por posicion: 4 para confirmar. */
const CORRECTED_VOTE = 0.75;

const videoEl = ref<HTMLVideoElement | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);
const status = ref('Iniciando cámara…');
const error = ref<string | null>(null);
const scanning = ref(false);
const candidate = ref<string | null>(null);
const locked = ref(false);
const hasStream = ref(false);
const multipleCameras = ref(false);
const facing = ref<'environment' | 'user'>('environment');

let stream: MediaStream | null = null;
let timer: number | null = null;
let stopped = false;
let stopProgress: (() => void) | null = null;
const votes = new Map<string, number>();

function clearTimer(): void {
  if (timer !== null) {
    window.clearTimeout(timer);
    timer = null;
  }
}

function stopStream(): void {
  clearTimer();
  stopProgress?.();
  stopProgress = null;
  if (stream) {
    for (const track of stream.getTracks()) track.stop();
    stream = null;
  }
  if (videoEl.value) videoEl.value.srcObject = null;
  hasStream.value = false;
}

async function refreshCameraCount(): Promise<void> {
  try {
    const devices = await navigator.mediaDevices?.enumerateDevices?.();
    multipleCameras.value = (devices ?? []).filter((d) => d.kind === 'videoinput').length > 1;
  } catch {
    multipleCameras.value = false;
  }
}

async function startCamera(): Promise<void> {
  stopStream();
  error.value = null;
  locked.value = false;
  candidate.value = null;
  votes.clear();

  if (!navigator.mediaDevices?.getUserMedia) {
    status.value = '';
    error.value = `Este dispositivo no expone la cámara al navegador. ${FALLBACK}`;
    return;
  }

  status.value = 'Iniciando cámara…';
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: facing.value }, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
    if (stopped) {
      stopStream();
      return;
    }
    hasStream.value = true;
    const video = videoEl.value;
    if (video) {
      video.srcObject = stream;
      await video.play().catch(() => undefined);
    }
    scanning.value = true;
    status.value = 'Preparando lector…';
    // La primera vez el motor y el modelo (~15 MB) se descargan: se muestra el avance.
    stopProgress?.();
    stopProgress = onOcrLoadProgress((progress) => {
      if (!locked.value && !candidate.value) {
        status.value = `Preparando lector… ${Math.round(progress * 100)} %`;
      }
    });
    void refreshCameraCount();
    scheduleNext(300);
  } catch (cause) {
    const name = cause instanceof DOMException ? cause.name : '';
    status.value = '';
    error.value =
      name === 'NotAllowedError'
        ? `Permiso de cámara denegado. Habilítalo en el navegador. ${FALLBACK}`
        : name === 'NotFoundError' || name === 'OverconstrainedError'
          ? `No se encontró una cámara disponible. ${FALLBACK}`
          : name === 'NotReadableError'
            ? `La cámara está en uso por otra aplicación. ${FALLBACK}`
            : `No se pudo abrir la cámara. ${FALLBACK}`;
  }
}

function scheduleNext(delay = 700): void {
  if (stopped || !scanning.value || locked.value) return;
  clearTimer();
  timer = window.setTimeout(() => void scanOnce(), delay);
}

async function scanOnce(): Promise<void> {
  if (stopped || !scanning.value || locked.value) return;
  const video = videoEl.value;
  if (!video) return;
  try {
    const hit = await readPlateFromLiveFrame(video, GUIDE);
    if (hit) {
      const key = hit.plate;
      // Una lectura limpia vale un voto entero; una corregida por posicion, menos.
      votes.set(key, (votes.get(key) ?? 0) + (hit.corrections === 0 ? 1 : CORRECTED_VOTE));
      const best = [...votes.entries()].sort((a, b) => b[1] - a[1])[0];
      if (best) {
        candidate.value = best[0];
        if (best[1] >= props.confirmVotes) {
          lock(best[0]);
          return;
        }
        status.value = 'Placa leída, mantén el encuadre…';
      }
    } else {
      status.value = 'Enfoca la placa dentro del marco';
    }
  } catch {
    // Un fotograma que falle no corta el escaneo; se reintenta.
  } finally {
    if (!locked.value && !stopped) scheduleNext(650);
  }
}

function lock(plate: string): void {
  locked.value = true;
  candidate.value = plate;
  scanning.value = false;
  clearTimer();
  status.value = 'Placa detectada';
}

function reset(): void {
  votes.clear();
  candidate.value = null;
  locked.value = false;
  error.value = null;
  status.value = 'Enfoca la placa dentro del marco';
  if (stream) {
    scanning.value = true;
    scheduleNext(200);
  }
}

async function switchCamera(): Promise<void> {
  facing.value = facing.value === 'environment' ? 'user' : 'environment';
  await startCamera();
}

function usePlate(): void {
  if (!candidate.value) return;
  emit('detected', candidate.value.replace('-', ''));
}

function pickFile(): void {
  fileInput.value?.click();
}

async function onFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0] ?? null;
  input.value = '';
  if (!file) return;
  scanning.value = false;
  clearTimer();
  error.value = null;
  status.value = 'Leyendo imagen…';
  try {
    const hit = await readPlateFromPhoto(file);
    if (hit) {
      emit('detected', hit.plate.replace('-', ''));
    } else {
      error.value = 'No se pudo leer la placa en la imagen. Acércate más a la placa e inténtalo de nuevo.';
      reset();
    }
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'No se pudo leer la placa.';
    reset();
  }
}

function cancel(): void {
  stopped = true;
  stopStream();
  emit('cancel');
}

onMounted(() => {
  void startCamera();
});

onBeforeUnmount(() => {
  stopped = true;
  stopStream();
});
</script>

<template>
  <div class="psm">
    <div class="psm__box">
      <header class="psm__head">
        <div>
          <h3>Leer placa</h3>
          <p class="psm__sub">Apunta la cámara a la placa: se lee sola, sin tomar foto.</p>
        </div>
        <button type="button" class="psm__x" aria-label="Cerrar" @click="cancel">×</button>
      </header>

      <div class="psm__stage" :class="{ 'psm__stage--locked': locked }">
        <video ref="videoEl" class="psm__video" playsinline autoplay muted />
        <div class="psm__reticle" aria-hidden="true">
          <span class="psm__corner psm__corner--tl" />
          <span class="psm__corner psm__corner--tr" />
          <span class="psm__corner psm__corner--bl" />
          <span class="psm__corner psm__corner--br" />
          <span v-if="scanning && !locked" class="psm__sweep" />
        </div>
        <p v-if="!error" class="psm__status">{{ status }}</p>
      </div>

      <div class="psm__result" :class="{ 'psm__result--locked': locked }">
        <template v-if="locked && candidate">
          <Icon name="check" :size="16" />
          <span class="psm__result-label">Placa detectada</span>
          <span class="psm__plate">{{ candidate }}</span>
        </template>
        <template v-else-if="candidate">
          <span class="psm__result-label">Posible placa</span>
          <span class="psm__plate psm__plate--soft">{{ candidate }}</span>
        </template>
        <span v-else class="psm__result-hint">Aún sin lectura</span>
      </div>

      <p v-if="error" class="banner banner--error" role="alert">{{ error }}</p>

      <div class="psm__actions">
        <UiButton
          v-if="locked"
          variant="primary"
          icon="check"
          class="psm__use"
          @click="usePlate"
        >
          Usar {{ candidate }}
        </UiButton>
        <UiButton v-else variant="primary" icon="scan" :disabled="!candidate" @click="usePlate">
          Usar placa
        </UiButton>
        <UiButton variant="outline" icon="refresh" :disabled="!hasStream" @click="reset">Reiniciar</UiButton>
        <UiButton
          v-if="multipleCameras"
          variant="outline"
          icon="refresh"
          @click="switchCamera"
        >
          Cambiar cámara
        </UiButton>
        <UiButton variant="outline" icon="image" @click="pickFile">Subir foto</UiButton>
        <UiButton variant="ghost" @click="cancel">Cancelar</UiButton>
        <input ref="fileInput" type="file" accept="image/*" class="hidden-input" @change="onFile" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.psm {
  position: fixed;
  inset: 0;
  background: var(--overlay);
  display: flex;
  align-items: flex-end;
  justify-content: center;
  z-index: 70;
}

.psm__box {
  width: 100%;
  max-width: 560px;
  max-height: 92dvh;
  overflow-y: auto;
  background: var(--surface);
  border-radius: var(--radius-xl) var(--radius-xl) 0 0;
  padding: 1.25rem 1.25rem calc(1.25rem + var(--safe-bottom));
  display: flex;
  flex-direction: column;
  gap: 0.8rem;
  box-shadow: var(--shadow-pop);
}

:root[data-theme='dark'] .psm__box {
  border: 1px solid var(--border);
  border-bottom: none;
}

@media (min-width: 640px) {
  .psm {
    align-items: center;
    padding: 1rem;
  }

  .psm__box {
    border-radius: var(--radius-xl);
    padding-bottom: 1.25rem;
  }
}

.psm__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.8rem;
}

.psm__head h3 {
  margin: 0;
  font-size: 1.15rem;
  font-weight: 800;
}

.psm__sub {
  font-size: 0.82rem;
  color: var(--muted);
  margin-top: 0.2rem;
}

.psm__x {
  display: grid;
  place-items: center;
  flex: none;
  width: var(--tap);
  height: var(--tap);
  background: var(--surface-2);
  border: 0;
  border-radius: var(--radius-pill);
  color: var(--text-2);
  cursor: pointer;
  font-size: 1.4rem;
  line-height: 1;
}

.psm__stage {
  position: relative;
  aspect-ratio: 4 / 3;
  width: 100%;
  background: var(--ink);
  border-radius: var(--radius-lg);
  overflow: hidden;
}

.psm__stage--locked {
  outline: 2px solid var(--good);
  outline-offset: -2px;
}

.psm__video {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.psm__reticle {
  position: absolute;
  inset: 12% 6%;
  pointer-events: none;
}

.psm__corner {
  position: absolute;
  width: 22px;
  height: 22px;
  border: 3px solid rgba(255, 255, 255, 0.9);
  border-radius: 3px;
}

.psm__corner--tl { top: 0; left: 0; border-right: 0; border-bottom: 0; }
.psm__corner--tr { top: 0; right: 0; border-left: 0; border-bottom: 0; }
.psm__corner--bl { bottom: 0; left: 0; border-right: 0; border-top: 0; }
.psm__corner--br { bottom: 0; right: 0; border-left: 0; border-top: 0; }

.psm__sweep {
  position: absolute;
  left: 0;
  right: 0;
  height: 2px;
  background: linear-gradient(90deg, transparent, var(--accent, #38bdf8), transparent);
  animation: psm-sweep 2.2s ease-in-out infinite;
}

@keyframes psm-sweep {
  0% { top: 0; }
  50% { top: calc(100% - 2px); }
  100% { top: 0; }
}

@media (prefers-reduced-motion: reduce) {
  .psm__sweep { animation: none; top: 50%; }
}

.psm__status {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  margin: 0;
  padding: 0.4rem 0.6rem;
  font-size: 0.72rem;
  color: #fff;
  text-align: center;
  background: linear-gradient(0deg, rgba(0, 0, 0, 0.65), transparent);
}

.psm__result {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-height: var(--control-h);
  padding: 0.5rem 0.9rem;
  background: var(--surface-2);
  border-radius: var(--radius-lg);
}

.psm__result--locked {
  background: var(--good-soft);
  color: var(--good);
}

.psm__result-label {
  font-size: 0.7rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
}

.psm__plate {
  font-family: var(--mono);
  font-size: 1.3rem;
  font-weight: 800;
  letter-spacing: 0.1em;
  color: var(--text);
}

.psm__plate--soft {
  color: var(--muted);
  font-weight: 500;
}

.psm__result-hint {
  font-size: 0.72rem;
  color: var(--muted);
}

.psm__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.6rem;
  align-items: center;
}

.psm__use {
  flex: 1 1 100%;
}

.hidden-input {
  display: none;
}
</style>
