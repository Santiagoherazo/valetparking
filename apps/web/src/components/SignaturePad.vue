<script setup lang="ts">
/**
 * Lienzo de firma reutilizable (responsive). Expone `signed`, `toDataUrl()` y
 * `clear()` para leer la firma como PNG (data URL) o limpiarla.
 */

import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';

const emit = defineEmits<{ signed: [boolean] }>();

const canvas = ref<HTMLCanvasElement | null>(null);
const hasSignature = ref(false);
let drawing = false;

const signed = computed(() => hasSignature.value);
watch(signed, (value) => emit('signed', value));

function setupCanvas(): void {
  const el = canvas.value;
  if (!el) return;
  const ratio = window.devicePixelRatio || 1;
  const rect = el.getBoundingClientRect();
  // Al rotar el telefono el canvas cambia de tamano y se borra. Se conserva el
  // trazo como imagen y se redibuja; si no, quedaba una firma vacia con
  // `hasSignature` todavia en true.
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

function clear(): void {
  const ctx = canvas.value?.getContext('2d');
  if (canvas.value && ctx) ctx.clearRect(0, 0, canvas.value.width, canvas.value.height);
  hasSignature.value = false;
}

/**
 * Exporta la firma como JPEG.
 *
 * El canvas esta a resolucion de pantalla (`devicePixelRatio`) y son trazos
 * sobre blanco: PNG sin comprimir pesa varios cientos de KB y no aporta nada
 * que JPEG a calidad alta no mantenga a simple vista.
 *
 * El bitmap es transparente (el blanco del `.pad__canvas` es solo CSS), asi que
 * hay que pintar el blanco DEBAJO del trazo: si no, JPEG rellena la
 * transparencia con negro y la firma se guarda sobre fondo negro.
 */
function toDataUrl(): string | null {
  if (!hasSignature.value || !canvas.value) return null;
  const el = canvas.value;
  const ctx = el.getContext('2d');
  if (!ctx) return el.toDataURL('image/jpeg', 0.9);
  ctx.save();
  ctx.globalCompositeOperation = 'destination-over';
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, el.width, el.height);
  const data = el.toDataURL('image/jpeg', 0.9);
  ctx.restore();
  return data;
}

onMounted(async () => {
  window.addEventListener('resize', setupCanvas);
  await nextTick();
  setupCanvas();
});

onBeforeUnmount(() => window.removeEventListener('resize', setupCanvas));

/** Reajusta el lienzo cuando el pad pasa de oculto a visible (rect medible). */
function resize(): void {
  setupCanvas();
}

defineExpose({ signed, toDataUrl, clear, resize });
</script>

<template>
  <div class="pad">
    <canvas
      ref="canvas"
      class="pad__canvas"
      @pointerdown.prevent="start"
      @pointermove="move"
      @pointerup="end"
      @pointerleave="end"
      @pointercancel="end"
    />
    <div class="pad__row">
      <button type="button" class="btn btn--tiny" @click="clear">Limpiar firma</button>
      <span class="pad__hint">{{ signed ? 'Firmado' : 'Sin firmar' }}</span>
    </div>
  </div>
</template>

<style scoped>
.pad {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}

.pad__canvas {
  width: 100%;
  height: 200px;
  background: var(--surface);
  border: 2px dashed var(--border-strong);
  border-radius: var(--radius-lg);
  touch-action: none;
  cursor: crosshair;
}

.pad__row {
  display: flex;
  align-items: center;
  gap: 0.75rem;
}

.pad__row .btn {
  min-height: var(--tap);
  padding: 0 1.1rem;
  font-size: 0.85rem;
}

.pad__hint {
  font-size: 0.78rem;
  color: var(--muted);
}

@media (max-width: 480px) {
  .pad__canvas {
    height: 240px;
  }
}
</style>
