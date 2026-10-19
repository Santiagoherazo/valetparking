<script setup lang="ts">
/**
 * Modal de captura de evidencia (foto de placa / video). Devuelve el archivo
 * elegido junto con una nota opcional para subirlo a `order_media`.
 *
 * Con `required: false` (el valet recibe con video opcional) se puede confirmar
 * sin archivo: en ese caso el evento llega con `file: null`.
 */

import { computed, onBeforeUnmount, ref, watch } from 'vue';
import Icon from '@/components/Icon.vue';

const props = withDefaults(
  defineProps<{
    title?: string;
    subtitle?: string;
    hint?: string;
    acceptVideo?: boolean;
    required?: boolean;
    confirmLabel?: string;
    serverError?: string | null;
    /**
     * Para el "Recibir llaves" del valet: le preguntamos en que parqueadero va a
     * dejar el vehiculo. El padre puede mostrar un select con los parqueaderos
     * activos de la sede.
     */
    parkingLots?: Array<{ id: string; name: string }>;
    /**
     * Parqueadero elegido en el ingreso (BANCO): llega preseleccionado para que
     * el valet solo lo cambie si hace falta.
     */
    defaultParkingLotId?: string | null;
    /**
     * El padre aun esta trayendo los parqueaderos: mientras no se sepa la lista
     * no se puede confirmar (el parqueadero es obligatorio) ni preseleccionar.
     */
    parkingLotsLoading?: boolean;
  }>(),
  {
    title: 'Capturar evidencia',
    subtitle: '',
    hint: '',
    acceptVideo: false,
    required: true,
    confirmLabel: 'Guardar',
    serverError: null,
    parkingLots: () => [],
    defaultParkingLotId: null,
    parkingLotsLoading: false,
  },
);

const emit = defineEmits<{
  (e: 'confirm', payload: { file: File | null; mediaType: 'PHOTO' | 'VIDEO'; note: string; parkingLotId?: string | null }): void;
  (e: 'cancel'): void;
}>();

const file = ref<File | null>(null);
const preview = ref<string | null>(null);
const mediaType = ref<'PHOTO' | 'VIDEO'>('PHOTO');
const note = ref('');
/** Parqueadero del banco, solo si esta entre los que ofrece el padre. */
function parkingLotDefault(): string {
  const id = props.defaultParkingLotId;
  return id && props.parkingLots.some((l) => l.id === id) ? id : '';
}

const parkingLotId = ref<string>(parkingLotDefault());
/** Si el valet elige a mano, la preseleccion ya no se le encima. */
const parkingLotTouched = ref(false);

/**
 * Los parqueaderos pueden llegar despues de abrir el modal (peticion en curso).
 * Cuando aparecen se aplica el del banco, salvo que ya se haya elegido uno.
 */
watch(
  () => [props.parkingLots, props.defaultParkingLotId] as const,
  () => {
    if (parkingLotTouched.value || parkingLotId.value) return;
    parkingLotId.value = parkingLotDefault();
  },
);

/**
 * Con video obligatorio no basta con no hacer nada al confirmar: el boton
 * quedaba muerto sin decir por que. Se avisa y se bloquea la confirmacion.
 */
const videoError = computed<string | null>(() => {
  if (!props.acceptVideo || !file.value) return null;
  if (mediaType.value === 'VIDEO') return null;
  return 'Se requiere un video del vehículo. Vuelve a elegir y selecciona un archivo de video.';
});

const label = computed(() => {
  if (!props.acceptVideo) return 'Foto';
  return props.required
    ? 'Evidencia del vehículo * (video obligatorio)'
    : 'Evidencia del vehículo (video opcional)';
});

/** Un solo archivo: video cuando el paso lo admite, si no foto. */
const accept = computed(() => (props.acceptVideo ? 'video/*' : 'image/*'));

/** Texto de la accion principal: la camara graba/toma, el segundo es galeria. */
const captureLabel = computed(() => (props.acceptVideo ? 'Grabar video' : 'Tomar foto'));
const pickLabel = computed(() => (props.acceptVideo ? 'Subir video' : 'Subir foto'));

function revoke() {
  if (preview.value) URL.revokeObjectURL(preview.value);
  preview.value = null;
}

function onFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const picked = input.files?.[0] ?? null;
  input.value = '';
  if (!picked) return;
  revoke();
  file.value = picked;
  mediaType.value = picked.type.startsWith('video') ? 'VIDEO' : 'PHOTO';
  preview.value = URL.createObjectURL(picked);
}

/** Quitar sin confirmar: el archivo aun no se ha subido a ningun lado. */
function clearFile() {
  revoke();
  file.value = null;
  mediaType.value = 'PHOTO';
}

function confirm() {
  if (props.required && !file.value) return;
  if (videoError.value) return;
  emit('confirm', { file: file.value, mediaType: mediaType.value, note: note.value.trim(), parkingLotId: parkingLotId.value || null });
}

/** Tocar fuera no puede borrar la evidencia ya capturada sin avisar. */
function requestCancel() {
  if ((file.value || note.value.trim()) && !window.confirm('¿Descartar la evidencia capturada?')) {
    return;
  }
  emit('cancel');
}

onBeforeUnmount(revoke);
</script>

<template>
  <div class="overlay" @click.self="requestCancel">
    <div class="card">
      <h3>{{ props.title }}</h3>
      <p v-if="props.subtitle" class="sub">{{ props.subtitle }}</p>

      <div class="capture">
        <p class="capture__label">{{ label }}</p>
        <div class="capture__row">
          <label class="pick pick--primary">
            <Icon name="camera" :size="18" />
            {{ captureLabel }}
            <input class="hidden-input" type="file" :accept="accept" capture="environment" @change="onFile" />
          </label>
          <label class="pick">
            <Icon name="upload" :size="16" />
            {{ pickLabel }}
            <input class="hidden-input" type="file" :accept="accept" @change="onFile" />
          </label>
        </div>
        <div v-if="file" class="picked">
          <Icon name="check" :size="15" class="picked__ok" />
          <span class="picked__name">{{ file.name }}</span>
          <button type="button" class="picked__clear" @click="clearFile">Quitar</button>
        </div>
      </div>
      <p v-if="videoError" class="field__error" role="alert">{{ videoError }}</p>
      <p v-if="props.serverError" class="field__error" role="alert">{{ props.serverError }}</p>

      <label v-if="props.parkingLots.length || props.parkingLotsLoading" class="field">
        <span>Parqueadero al que lo llevas *</span>
        <select
          v-model="parkingLotId"
          class="input"
          :disabled="props.parkingLotsLoading"
          @change="parkingLotTouched = true"
        >
          <option value="" disabled>
            {{ props.parkingLotsLoading ? 'Cargando parqueaderos...' : 'Selecciona el parqueadero' }}
          </option>
          <option v-for="lot in props.parkingLots" :key="lot.id" :value="lot.id">
            {{ lot.name }}
          </option>
        </select>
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
        <button type="button" class="btn ghost" @click="requestCancel">Cancelar</button>
        <button
          type="button"
          class="btn"
          :disabled="
            (props.required && !file) ||
            !!videoError ||
            props.parkingLotsLoading ||
            (props.parkingLots.length > 0 && !parkingLotId)
          "
          @click="confirm"
        >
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
  background: var(--overlay);
  display: flex;
  align-items: flex-end;
  justify-content: center;
}

.card {
  width: 100%;
  max-width: 480px;
  max-height: 92dvh;
  overflow-y: auto;
  background: var(--surface);
  border-radius: var(--radius-xl) var(--radius-xl) 0 0;
  box-shadow: var(--shadow-pop);
  padding: 1.25rem 1.25rem calc(1.25rem + var(--safe-bottom));
  display: flex;
  flex-direction: column;
  gap: 0.9rem;
}

:root[data-theme='dark'] .card {
  border: 1px solid var(--border);
  border-bottom: none;
}

.card h3 {
  margin: 0;
  font-size: 1.15rem;
  font-weight: 800;
}

.sub {
  margin: 0;
  font-size: 0.85rem;
  color: var(--muted);
}

.field {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
  font-size: 0.8rem;
  font-weight: 600;
  color: var(--text-2);
}

.field input {
  font-size: 0.95rem;
  min-height: var(--tap);
  border-radius: var(--radius-md);
}

/* ------------------------- Captura de foto / video ------------------------- */

.capture {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.capture__label {
  margin: 0;
  font-size: 0.8rem;
  font-weight: 600;
  color: var(--text-2);
}

.capture__row {
  display: flex;
  flex-wrap: wrap;
  gap: 0.6rem;
}

/* Etiqueta que abre el selector de archivo: no puede ser un boton real. */
.pick {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  min-height: var(--tap);
  padding: 0 1.1rem;
  border-radius: var(--radius-pill);
  background: var(--surface-3);
  color: var(--text);
  font-size: 0.85rem;
  font-weight: 700;
  cursor: pointer;
}

.pick:hover {
  background: var(--border);
}

.pick--primary {
  background: var(--accent);
  color: var(--on-accent);
}

.pick--primary:hover {
  background: var(--accent);
  filter: brightness(1.08);
}

.hidden-input {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
  pointer-events: none;
}

/* Archivo elegido: se ve el nombre real, porque el input queda escondido. */
.picked {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.5rem 0.7rem;
  border-radius: var(--radius-md);
  background: var(--surface-2);
  font-size: 0.82rem;
}

.picked__ok {
  flex: none;
  color: var(--good);
}

.picked__name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
}

.picked__clear {
  flex: none;
  border: 0;
  background: none;
  color: var(--accent-text);
  font: inherit;
  font-weight: 700;
  cursor: pointer;
  padding: 0.3rem 0.4rem;
  border-radius: var(--radius-sm);
}

.picked__clear:hover {
  background: var(--accent-soft);
}

.field__error {
  margin: 0;
  font-size: 0.8rem;
  font-weight: 600;
  color: var(--bad);
}

.preview img,
.preview video {
  width: 100%;
  max-height: 260px;
  object-fit: contain;
  border-radius: var(--radius-md);
  background: #232a38;
}

.actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.6rem;
}

.actions .btn {
  min-height: var(--control-h);
  padding: 0 1.4rem;
  border-radius: var(--radius-pill);
  font-weight: 700;
  background: var(--accent);
  color: var(--on-accent);
  border-color: transparent;
}

.actions .btn.ghost {
  background: var(--surface-2);
  color: var(--text);
}

.actions .btn:disabled {
  opacity: 0.5;
}

@media (min-width: 640px) {
  .overlay {
    align-items: center;
    padding: 1rem;
  }

  .card {
    border-radius: var(--radius-xl);
    padding-bottom: 1.25rem;
  }
}
</style>
