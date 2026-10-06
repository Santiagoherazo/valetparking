<script setup lang="ts">
/**
 * Modal de captura de evidencia (foto de placa / video). Devuelve el archivo
 * elegido junto con una nota opcional para subirlo a `order_media`.
 */

import { onBeforeUnmount, ref } from 'vue';

const props = withDefaults(
  defineProps<{
    title?: string;
    subtitle?: string;
    hint?: string;
    acceptVideo?: boolean;
    confirmLabel?: string;
  }>(),
  {
    title: 'Capturar evidencia',
    subtitle: '',
    hint: '',
    acceptVideo: false,
    confirmLabel: 'Guardar',
  },
);

const emit = defineEmits<{
  (e: 'confirm', payload: { file: File; mediaType: 'PHOTO' | 'VIDEO'; note: string }): void;
  (e: 'cancel'): void;
}>();

const file = ref<File | null>(null);
const preview = ref<string | null>(null);
const mediaType = ref<'PHOTO' | 'VIDEO'>('PHOTO');
const note = ref('');

function revoke() {
  if (preview.value) URL.revokeObjectURL(preview.value);
  preview.value = null;
}

function onFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const picked = input.files?.[0] ?? null;
  revoke();
  file.value = picked;
  if (picked) {
    mediaType.value = picked.type.startsWith('video') ? 'VIDEO' : 'PHOTO';
    preview.value = URL.createObjectURL(picked);
  }
}

function confirm() {
  if (!file.value) return;
  // Si acepta video, priorizar video como obligatorio: si suben foto sola, mantenerla pero guiarlos
  // En este caso forzamos a que sea VIDEO cuando acceptVideo es true? Pero pedimos 'Graba un video obligatorio'.
  // Hacemos: si acceptVideo y es foto, aun la aceptamos (subtitulo dice obligatorio) — mejor exigir video.
  if (props.acceptVideo && mediaType.value !== 'VIDEO') {
    // permitir foto como complementaria? No. Forzar video obligatorio.
    return;
  }
  emit('confirm', { file: file.value, mediaType: mediaType.value, note: note.value.trim() });
}

onBeforeUnmount(revoke);
</script>

<template>
  <div class="overlay" @click.self="emit('cancel')">
    <div class="card">
      <h3>{{ props.title }}</h3>
      <p v-if="props.subtitle" class="sub">{{ props.subtitle }}</p>

      <label class="field">
        <span>{{ props.acceptVideo ? 'Evidencia del vehículo * (video obligatorio)' : 'Foto' }}</span>
        <input
          type="file"
          :accept="props.acceptVideo ? 'video/*,image/*' : 'image/*'"
          @change="onFile"
        />
      </label>

      <div v-if="preview" class="preview">
        <img v-if="mediaType === 'PHOTO'" :src="preview" alt="Vista previa" />
        <video v-else :src="preview" controls playsinline />
      </div>

      <label class="field">
        <span>Nota (opcional)</span>
        <input v-model="note" type="text" :placeholder="props.hint || 'Detalle del estado'" />
      </label>

      <div class="actions">
        <button type="button" class="btn ghost" @click="emit('cancel')">Cancelar</button>
        <button type="button" class="btn" :disabled="!file" @click="confirm">
          {{ props.confirmLabel }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.overlay {
  position: fixed;
  inset: 0;
  z-index: 70;
  background: rgba(15, 23, 42, 0.62);
  display: grid;
  place-items: center;
  padding: 1rem;
}

.card {
  width: min(420px, 100%);
  background: var(--surface);
  border-radius: 12px;
  padding: 1rem;
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
}

.card h3 {
  margin: 0;
  font-size: 1rem;
}

.sub {
  margin: 0;
  font-size: 0.8rem;
  color: var(--muted);
}

.field {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  font-size: 0.78rem;
  color: var(--text-2);
}

.field input {
  font-size: 0.85rem;
}

.preview img,
.preview video {
  width: 100%;
  max-height: 260px;
  object-fit: contain;
  border-radius: 8px;
  background: #000;
}

.actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
}
</style>
