<script setup lang="ts">
/**
 * Modal de recepcion: firma en pantalla (responsive) y selector "Recibe otro".
 *
 * Se usa cuando se confirma la recepcion/entrega de un vehiculo. Emite la firma
 * como data URL (o null) y el id del usuario que recibe (o null si es "yo").
 */

import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { rule, validate } from '@/lib/validation';

interface ReceiverOption {
  id: string;
  label: string;
}

const props = withDefaults(
  defineProps<{
    title?: string;
    subtitle?: string;
    meId?: string | null;
    meLabel?: string;
    receivers?: ReceiverOption[];
    serverError?: string | null;
  }>(),
  {
    title: 'Recibir vehículo',
    subtitle: 'Firma del cliente para confirmar la recepción.',
    meId: null,
    meLabel: 'Yo',
    receivers: () => [],
    serverError: null,
  },
);

const emit = defineEmits<{
  (event: 'confirm', payload: { signature: string | null; receivedBy: string | null }): void;
  (event: 'cancel'): void;
}>();

const canvas = ref<HTMLCanvasElement | null>(null);
const hasSignature = ref(false);
const showOthers = ref(false);
const receiverId = ref('');
let drawing = false;

const receivers = computed(() => props.receivers);

function setupCanvas(): void {
  const el = canvas.value;
  if (!el) return;
  const ratio = window.devicePixelRatio || 1;
  const rect = el.getBoundingClientRect();
  // El resize (rotar el telefono) cambia el tamano del canvas y borra el
  // trazo. Se conserva como imagen y se redibuja despues, en vez de dejar el
  // canvas en blanco con `hasSignature` todavia en true (firma vacia).
  const previous = hasSignature.value && el.width > 0 ? el.toDataURL('image/png') : null;
  el.width = Math.max(1, Math.round(rect.width * ratio));
  el.height = Math.max(1, Math.round(rect.height * ratio));
  const ctx = el.getContext('2d');
  if (!ctx) return;
  ctx.scale(ratio, ratio);
  ctx.lineWidth = 2.2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#111827';
  if (previous) {
    const img = new Image();
    img.onload = () => ctx.drawImage(img, 0, 0, rect.width, rect.height);
    img.src = previous;
  }
}

function pos(event: PointerEvent): { x: number; y: number } {
  const rect = (event.target as HTMLCanvasElement).getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

function start(event: PointerEvent): void {
  const ctx = canvas.value?.getContext('2d');
  if (!ctx) return;
  drawing = true;
  hasSignature.value = true;
  const { x, y } = pos(event);
  ctx.beginPath();
  ctx.moveTo(x, y);
}

function move(event: PointerEvent): void {
  if (!drawing) return;
  const ctx = canvas.value?.getContext('2d');
  if (!ctx) return;
  const { x, y } = pos(event);
  ctx.lineTo(x, y);
  ctx.stroke();
  event.preventDefault();
}

function end(): void {
  drawing = false;
}

function clearSignature(): void {
  const ctx = canvas.value?.getContext('2d');
  if (canvas.value && ctx) ctx.clearRect(0, 0, canvas.value.width, canvas.value.height);
  hasSignature.value = false;
}

onMounted(async () => {
  window.addEventListener('resize', setupCanvas);
  await nextTick();
  setupCanvas();
});

onBeforeUnmount(() => window.removeEventListener('resize', setupCanvas));

function toggleOthers(): void {
  showOthers.value = !showOthers.value;
  if (!showOthers.value) receiverId.value = '';
}

const formError = ref<string | null>(null);
const invalidKeys = ref<string[]>([]);

function confirm(): void {
  // Quien abre "Recibe otro" y confirma sin elegir nadie se quedaba con el
  // usuario actual, que no es lo que pedia.
  const result = validate([
    rule(
      'receiverId',
      'Quien recibe',
      !showOthers.value || receiverId.value !== '',
      'Selecciona quien recibe el vehiculo.',
    ),
  ]);
  if (!result.ok) {
    invalidKeys.value = result.keys;
    formError.value = result.message;
    return;
  }
  invalidKeys.value = [];
  formError.value = null;

  // JPEG a proposito: la firma son trazos sobre blanco y el PNG a resolucion de
  // pantalla pesa varios cientos de KB sin verse mejor. El canvas es
  // transparente, asi que hay que pintar el blanco DEBAJO del trazo: si no,
  // JPEG rellena la transparencia con negro.
  let signature: string | null = null;
  const el = canvas.value;
  if (hasSignature.value && el) {
    const ctx = el.getContext('2d');
    if (ctx) {
      ctx.save();
      ctx.globalCompositeOperation = 'destination-over';
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, el.width, el.height);
      signature = el.toDataURL('image/jpeg', 0.9);
      ctx.restore();
    } else {
      signature = el.toDataURL('image/jpeg', 0.9);
    }
  }
  emit('confirm', { signature, receivedBy: receiverId.value || props.meId || null });
}

/** Cancelar de verdad descarta la firma: pedir confirmacion evita perderla de un toque. */
function requestCancel(): void {
  if (hasSignature.value && !window.confirm('Hay una firma sin confirmar. ¿Descartarla?')) return;
  emit('cancel');
}
</script>

<template>
  <div class="modal" @click.self="requestCancel">
    <div class="modal__box">
      <header class="modal__head">
        <div>
          <h3>{{ title }}</h3>
          <p class="modal__sub">{{ subtitle }}</p>
        </div>
        <button type="button" class="modal__x" @click="requestCancel">×</button>
      </header>

      <canvas
        ref="canvas"
        class="signature"
        @pointerdown.prevent="start"
        @pointermove="move"
        @pointerup="end"
        @pointerleave="end"
        @pointercancel="end"
      />
      <div class="modal__row">
        <button type="button" class="btn btn--tiny" @click="clearSignature">Limpiar firma</button>
        <span class="modal__hint">{{ hasSignature ? 'Firmado' : 'Firma con el dedo o el mouse' }}</span>
      </div>

      <button v-if="receivers.length" type="button" class="others" @click="toggleOthers">
        Recibe otro
      </button>
      <p v-if="props.serverError" class="banner banner--error" role="alert">{{ props.serverError }}</p>
      <p v-if="formError" class="banner banner--error" role="alert">{{ formError }}</p>

      <select
        v-if="showOthers"
        v-model="receiverId"
        class="input"
        :class="{ 'field--invalid': invalidKeys.includes('receiverId') }"
      >
        <option value="">Selecciona quien recibe...</option>
        <option v-for="r in receivers" :key="r.id" :value="r.id">{{ r.label }}</option>
      </select>

      <slot />

      <footer class="modal__foot">
        <button type="button" class="btn" @click="requestCancel">Cancelar</button>
        <button type="button" class="btn btn--primary" @click="confirm">Confirmar recepción</button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.modal {
  position: fixed;
  inset: 0;
  background: var(--overlay);
  display: flex;
  align-items: flex-end;
  justify-content: center;
  z-index: 60;
}

.modal__box {
  width: 100%;
  max-width: 480px;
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

:root[data-theme='dark'] .modal__box {
  border: 1px solid var(--border);
  border-bottom: none;
}

.modal__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.8rem;
}

.modal__head h3 {
  margin: 0;
  font-size: 1.15rem;
  font-weight: 800;
}

.modal__sub {
  font-size: 0.82rem;
  color: var(--muted);
  margin-top: 0.2rem;
}

.modal__x {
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

.signature {
  width: 100%;
  height: 190px;
  background: #fff;
  border: 2px dashed var(--border-strong);
  border-radius: var(--radius-lg);
  touch-action: none;
  cursor: crosshair;
}

.modal__row {
  display: flex;
  align-items: center;
  gap: 0.7rem;
}

.modal__row .btn {
  min-height: var(--tap);
  padding: 0 1.1rem;
  border-radius: var(--radius-pill);
  background: var(--surface-2);
  color: var(--text);
  border-color: transparent;
  font-weight: 700;
}

.modal__hint {
  font-size: 0.78rem;
  color: var(--muted);
}

.others {
  align-self: flex-start;
  display: inline-flex;
  align-items: center;
  min-height: var(--tap);
  background: transparent;
  border: 0;
  padding: 0 0.2rem;
  color: var(--accent-text);
  cursor: pointer;
  font-family: inherit;
  font-size: 0.85rem;
  font-weight: 700;
}

.modal__box .input {
  min-height: var(--tap);
  border-radius: var(--radius-pill);
}

.modal__foot {
  display: flex;
  gap: 0.6rem;
  margin-top: 0.3rem;
}

.modal__foot .btn {
  flex: 1;
  min-height: var(--control-h);
  border-radius: var(--radius-pill);
  background: var(--surface-2);
  color: var(--text);
  border-color: transparent;
  font-weight: 700;
}

.modal__foot .btn--primary {
  flex: 2;
  background: var(--accent);
  color: var(--on-accent);
}

@media (max-width: 480px) {
  .signature {
    height: 240px;
  }
}

@media (min-width: 640px) {
  .modal {
    align-items: center;
    padding: 1rem;
  }

  .modal__box {
    border-radius: var(--radius-xl);
    padding-bottom: 1.25rem;
  }
}
</style>
