<script lang="ts">
import type { PaymentMethod } from '@valetparking/shared';

export interface DeliveryMediaDraft {
  description: string;
  mediaType: 'PHOTO' | 'VIDEO';
  file: File;
}

export interface DeliveryPayload {
  method: PaymentMethod;
  amount: number;
  tip: number;
  collectedBy: string | null;
  /** Valet al que el BANCO delega entrega + cobro (null = no delega). */
  delegateTo: string | null;
  /** Nuevo lugar donde se entrega el vehiculo (texto libre). */
  deliveryLocation: string;
  /** `true` si el vehículo sale con saldo pendiente (confirmado por el operario). */
  deliverWithBalance: boolean;
  transferMedia: DeliveryMediaDraft[];
  incidentHas: boolean;
  incidentNote: string;
  incidentMedia: DeliveryMediaDraft[];
}
</script>

<script setup lang="ts">
/**
 * Modal de entrega del vehiculo.
 *
 * Cobra el saldo en efectivo o transferencia, permite delegar el cobro en otro
 * colaborador (tipicamente un valet), revisa la evidencia registrada al ingreso
 * (vehiculo, pertenencias de valor y firma) y permite reportar una novedad/dano.
 *
 * La propina se calcula sola: es lo que el cliente entrega por encima del saldo
 * del servicio (si el servicio son 35.000 y entrega 50.000, la propina es
 * 15.000). No se piden fotos de la entrega: la evidencia valida es la del
 * ingreso, ya firmada por el cliente.
 */

import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { money } from '@/lib/format';
import { rule, validate } from '@/lib/validation';
import { listOrderMedia, type OrderMediaItem } from '@/core/operations';
import EvidenceSections from './EvidenceSections.vue';

const props = withDefaults(
  defineProps<{
    title?: string;
    subtitle?: string;
    total: number;
    paid: number;
    due: number;
    orderId?: string | null;
    meId?: string | null;
    meLabel?: string;
    staff?: { id: string; label: string }[];
    serverError?: string | null;
    /**
     * `false` cuando el valet solo entrega (el BANCO no le delego el cobro):
     * se oculta toda la seccion de pago y no se registra ningun pago.
     */
    collectPayment?: boolean;
    /** El BANCO puede delegar la entrega + cobro a un valet. */
    delegatable?: boolean;
  }>(),
  {
    title: 'Entregar vehículo',
    subtitle: 'Cobra el saldo, delega si hace falta y revisa la evidencia registrada.',
    orderId: null,
    meId: null,
    meLabel: 'Yo',
    staff: () => [],
    serverError: null,
    collectPayment: true,
    delegatable: false,
  },
);

const registeredMedia = ref<OrderMediaItem[]>([]);

onMounted(async () => {
  if (!props.orderId) return;
  try {
    registeredMedia.value = await listOrderMedia(props.orderId);
  } catch {
    registeredMedia.value = [];
  }
});

const emit = defineEmits<{
  (event: 'confirm', payload: DeliveryPayload): void;
  (event: 'cancel'): void;
}>();

const method = ref<PaymentMethod>('CASH');
const received = ref(props.due);
/** Valet al que el BANCO delega la entrega + cobro ('' = el banco lo hace). */
const delegateTo = ref('');
const hasIncident = ref(false);
/** True = el operario confirma sacar el vehículo aunque quede saldo por cobrar. */
const deliverWithBalance = ref(false);

interface Draft {
  id: number;
  description: string;
  mediaType: 'PHOTO' | 'VIDEO';
  file: File;
  previewUrl: string;
}

let seq = 1;
const incidentMedia = ref<Draft[]>([]);
const incidentNote = ref('');
const transferMedia = ref<Draft[]>([]);
/** Nueva ubicacion donde se entrega el vehiculo (texto libre). */
const deliveryLocation = ref('');

function toAmount(value: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

/**
 * El servicio se cubre primero con lo entregado; lo que sobre es propina.
 * Ej.: servicio 35.000 y el cliente entrega 50.000 -> propina 15.000.
 */
const charged = computed(() => Math.min(toAmount(received.value), Math.max(0, props.due)));
const tipValue = computed(() => Math.max(0, toAmount(received.value) - Math.max(0, props.due)));
const remaining = computed(() => Math.max(0, props.due - charged.value));
/** El BANCO delega entrega + cobro en un valet: no entrega ni cobra aqui. */
const delegating = computed(() => props.delegatable && delegateTo.value !== '');
/** Solo hay cobro si el flujo lo permite y no se esta delegando. */
const collecting = computed(() => props.collectPayment && !delegating.value);

function capture(list: Draft[], event: Event, kind: 'PHOTO' | 'VIDEO'): void {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0] ?? null;
  input.value = '';
  if (!file) return;
  list.push({
    id: seq++,
    description: '',
    mediaType: kind,
    file,
    previewUrl: URL.createObjectURL(file),
  });
}

function remove(list: Draft[], id: number): void {
  const index = list.findIndex((m) => m.id === id);
  if (index < 0) return;
  const item = list[index];
  if (item) URL.revokeObjectURL(item.previewUrl);
  list.splice(index, 1);
}

onBeforeUnmount(() => {
  for (const item of [...incidentMedia.value, ...transferMedia.value]) {
    URL.revokeObjectURL(item.previewUrl);
  }
});

function toPayload(list: Draft[]): DeliveryMediaDraft[] {
  return list.map((m) => ({
    description: m.description,
    mediaType: m.mediaType,
    file: m.file,
  }));
}

/** Faltan campos del modal. El modal no tiene banner propio, se pinta aqui. */
const formError = ref<string | null>(null);
const invalidKeys = ref<string[]>([]);

function confirm(): void {
  // Delegar entrega + cobro a un valet: el BANCO no entrega ni cobra.
  const delegating = props.delegatable && delegateTo.value !== '';
  // Solo se cobra si el flujo lo permite y no se esta delegando.
  const collecting = props.collectPayment && !delegating;

  const result = validate([
    rule(
      'deliveryLocation',
      'Lugar de entrega',
      delegating || deliveryLocation.value.trim().length > 0,
      'Escribe dónde se entrega el vehículo.',
    ),
    rule(
      'amount',
      'Valor entregado',
      !collecting || (Number.isFinite(Number(received.value)) && Number(received.value) >= 0),
      'Indica cuánto entrega el cliente (número mayor o igual a 0).',
    ),
    rule(
      'incidentNote',
      'Descripción de la novedad',
      delegating || !hasIncident.value || incidentNote.value.trim().length > 0,
      'Describe la novedad o desmarca "Reportar novedad / daño".',
    ),
    rule(
      'transfer',
      'Comprobante de transferencia',
      delegating || !collecting || method.value !== 'TRANSFER' || transferMedia.value.length > 0,
      'Adjunta el comprobante de la transferencia.',
    ),
    rule(
      'dueBalance',
      'Entrega con saldo pendiente',
      delegating || !collecting || remaining.value <= 0 || deliverWithBalance.value,
      'Confirma entregar el vehículo con saldo pendiente para continuar.',
    ),
  ]);
  if (!result.ok) {
    invalidKeys.value = result.keys;
    formError.value = result.message;
    return;
  }
  invalidKeys.value = [];
  formError.value = null;

  emit('confirm', {
    method: method.value,
    amount: collecting ? charged.value : 0,
    tip: collecting ? tipValue.value : 0,
    collectedBy: props.meId,
    delegateTo: delegating ? delegateTo.value : null,
    deliveryLocation: deliveryLocation.value.trim(),
    deliverWithBalance: collecting && remaining.value > 0 && deliverWithBalance.value,
    transferMedia: collecting ? toPayload(transferMedia.value) : [],
    incidentHas: !delegating && hasIncident.value,
    incidentNote: incidentNote.value,
    incidentMedia: !delegating && hasIncident.value ? toPayload(incidentMedia.value) : [],
  });
}

/** Tocar fuera no puede borrar comprobantes, fotos de novedad o notas sin avisar. */
function requestCancel(): void {
  const dirty =
    transferMedia.value.length > 0 ||
    incidentMedia.value.length > 0 ||
    incidentNote.value.trim() !== '' ||
    delegateTo.value !== '' ||
    deliveryLocation.value.trim() !== '';
  if (dirty && !window.confirm('Hay archivos o notas sin guardar. ¿Descartarlos?')) return;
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

      <dl class="summary">
        <div><dt>Total</dt><dd>{{ money(total) }}</dd></div>
        <div><dt>Abonado</dt><dd>{{ money(paid) }}</dd></div>
        <div><dt>Saldo</dt><dd>{{ money(due) }}</dd></div>
      </dl>

      <template v-if="delegatable">
        <h4 class="subhead">Delegar entrega y cobro</h4>
        <label class="field field--wide">
          <span>Asignar a un valet (opcional)</span>
          <select v-model="delegateTo" class="input">
            <option value="">No delegar: entrego y cobro yo ({{ meLabel }})</option>
            <option v-for="s in staff" :key="s.id" :value="s.id">{{ s.label }}</option>
          </select>
        </label>
        <p v-if="delegating" class="hint">
          La entrega y el cobro pasan a este valet; el pago quedará registrado a tu
          nombre en caja.
        </p>
      </template>

      <template v-if="!delegating">
        <h4 class="subhead">Lugar de entrega</h4>
        <label
          class="field field--wide"
          :class="{ 'field--invalid': invalidKeys.includes('deliveryLocation') }"
        >
          <span>¿Dónde se entrega? (nueva ubicación) *</span>
          <input
            v-model="deliveryLocation"
            class="input"
            type="text"
            placeholder="Ej. entrada principal, restaurante X, parqueadero…"
          />
        </label>

        <template v-if="due > 0 && collecting">
          <h4 class="subhead">Cobro</h4>
          <div class="grid">
            <label class="field">
              <span>Forma de pago</span>
              <select v-model="method" class="input">
                <option value="CASH">Efectivo</option>
                <option value="TRANSFER">Transferencia</option>
              </select>
            </label>
            <label class="field" :class="{ 'field--invalid': invalidKeys.includes('amount') }">
              <span>Valor entregado</span>
              <input v-model.number="received" class="input" type="number" min="0" step="1000" />
            </label>
          </div>
          <p class="hint">
            Servicio {{ money(charged) }} · Propina {{ money(tipValue) }} · queda debiendo
            {{ money(remaining) }}
          </p>
          <label
            v-if="remaining > 0"
            class="field field--check"
            :class="{ 'field--invalid': invalidKeys.includes('dueBalance') }"
          >
            <input v-model="deliverWithBalance" type="checkbox" />
            <span>Entregar con saldo pendiente</span>
          </label>
          <p v-if="remaining > 0 && !deliverWithBalance" class="hint">
            El vehículo saldrá y el saldo quedará pendiente de cobro. Marca la casilla
            para confirmarlo.
          </p>
        </template>

        <template v-if="method === 'TRANSFER' && collecting">
        <h4
          class="subhead"
          :class="{ 'field--invalid': invalidKeys.includes('transfer') }"
        >
          Comprobante de transferencia *
        </h4>
        <div class="capture-row">
          <label class="btn btn--tiny btn--primary">
            Grabar video
            <input type="file" accept="video/*" capture="environment" class="hidden-input" @change="capture(transferMedia, $event, 'VIDEO')" />
          </label>
          <label class="btn btn--tiny">
            Subir foto
            <input type="file" accept="image/*" capture="environment" class="hidden-input" @change="capture(transferMedia, $event, 'PHOTO')" />
          </label>
        </div>
        <ul v-if="transferMedia.length" class="media-list">
          <li v-for="item in transferMedia" :key="item.id" class="media-row">
            <span class="media-row__type">{{ item.mediaType === 'VIDEO' ? 'Video' : 'Foto' }}</span>
            <input v-model="item.description" class="input input--sm" placeholder="Descripción (opcional)" />
            <button type="button" class="btn btn--tiny btn--ghost" @click="remove(transferMedia, item.id)">Quitar</button>
          </li>
        </ul>
        <p v-else class="hint">Debes adjuntar el comprobante de la transferencia para continuar.</p>
      </template>

      <template v-if="orderId">
        <h4 class="subhead">Evidencia registrada al ingreso</h4>
        <EvidenceSections :items="registeredMedia" />
      </template>

      <label class="field field--check">
        <input v-model="hasIncident" type="checkbox" />
        <span>Reportar novedad / daño</span>
      </label>
      <template v-if="hasIncident">
        <label class="field field--wide" :class="{ 'field--invalid': invalidKeys.includes('incidentNote') }">
          <span>Descripción de la novedad</span>
          <input
            v-model="incidentNote"
            class="input"
            type="text"
            placeholder="Rayón, golpe, espejo, novedad reportada por el cliente..."
          />
        </label>
        <div class="capture-row">
          <label class="btn btn--tiny btn--primary">
            Grabar video
            <input
              type="file"
              accept="video/*"
              capture="environment"
              class="hidden-input"
              @change="capture(incidentMedia, $event, 'VIDEO')"
            />
          </label>
          <label class="btn btn--tiny">
            Subir foto
            <input
              type="file"
              accept="image/*"
              capture="environment"
              class="hidden-input"
              @change="capture(incidentMedia, $event, 'PHOTO')"
            />
          </label>
        </div>
        <div v-if="incidentMedia.length" class="media-list">
          <div v-for="item in incidentMedia" :key="item.id" class="media-row">
            <div class="media-row__head">
              <span class="media-row__tag">{{ item.mediaType === 'VIDEO' ? 'Video' : 'Foto' }}</span>
              <button type="button" class="btn btn--tiny btn--danger" @click="remove(incidentMedia, item.id)">
                Quitar
              </button>
            </div>
            <input v-model="item.description" class="input" type="text" placeholder="Comentario (opcional)" />
            <a v-if="item.mediaType === 'VIDEO'" :href="item.previewUrl" target="_blank" class="link">Ver video</a>
            <img v-else :src="item.previewUrl" class="thumb" alt="Novedad" />
          </div>
        </div>
        <p class="hint">La novedad queda en el historial del vehículo; el cobro se arregla con el dueño.</p>
      </template>
      </template>

      <p v-if="props.serverError" class="banner banner--error" role="alert">{{ props.serverError }}</p>
      <p v-if="formError" class="banner banner--error" role="alert">{{ formError }}</p>

      <footer class="modal__foot">
        <button type="button" class="btn" @click="requestCancel">Cancelar</button>
        <button type="button" class="btn btn--primary" @click="confirm">
          {{ delegating ? 'Delegar entrega y cobro' : 'Confirmar entrega' }}
        </button>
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
  max-width: 540px;
  max-height: 92dvh;
  overflow-y: auto;
  background: var(--surface);
  border-radius: var(--radius-xl) var(--radius-xl) 0 0;
  padding: 1.25rem 1.25rem 0;
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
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

.summary {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 0.5rem;
  margin: 0.2rem 0;
}

.summary div {
  background: var(--surface-2);
  border-radius: var(--radius-md);
  padding: 0.6rem 0.75rem;
}

/* El saldo es lo importante: tarjeta ink. */
.summary div:last-child {
  background: var(--ink);
}

.summary div:last-child dt {
  color: var(--on-ink-muted);
}

.summary div:last-child dd {
  color: var(--on-ink);
}

.summary dt {
  font-size: 0.68rem;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--muted);
}

.summary dd {
  margin: 0.15rem 0 0;
  font-family: var(--mono);
  font-size: 1rem;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
}

.subhead {
  font-size: 0.85rem;
  font-weight: 800;
  color: var(--text);
  margin: 0.6rem 0 0.1rem;
}

.grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 0.7rem;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--text-2);
}

.modal__box .input {
  min-height: var(--tap);
  border-radius: var(--radius-pill);
}

.field--wide {
  grid-column: 1 / -1;
}

.field--check {
  flex-direction: row;
  align-items: center;
  gap: 0.6rem;
  min-height: var(--tap);
  margin: 0.2rem 0;
  font-size: 0.88rem;
}

.field--check input {
  width: 1.25rem;
  height: 1.25rem;
  flex: none;
  accent-color: var(--accent);
}

.capture-row {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  flex-wrap: wrap;
}

.capture-row .btn {
  min-height: var(--tap);
  padding: 0 1.1rem;
  border-radius: var(--radius-pill);
  background: var(--surface-2);
  color: var(--text);
  border-color: transparent;
  font-weight: 700;
  cursor: pointer;
}

.capture-row .btn--primary {
  background: var(--accent);
  color: var(--on-accent);
}

.hidden-input {
  display: none;
}

.media-list {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
  padding: 0;
  list-style: none;
}

.media-row {
  border-radius: var(--radius-md);
  padding: 0.7rem;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  background: var(--surface-2);
}

.media-row__head {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.media-row__tag {
  font-size: 0.68rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--accent-text);
  background: var(--accent-soft);
  border-radius: var(--radius-pill);
  padding: 0.2rem 0.6rem;
}

.media-row__type {
  font-size: 0.68rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
}

.media-row__head .btn {
  margin-left: auto;
  min-height: var(--tap);
  padding: 0 1rem;
  border-radius: var(--radius-pill);
}

.media-row > .btn {
  min-height: var(--tap);
  border-radius: var(--radius-pill);
}

.thumb {
  width: 56px;
  height: 56px;
  object-fit: cover;
  border-radius: var(--radius-sm);
}

.link {
  font-size: 0.82rem;
  font-weight: 700;
  color: var(--accent-text);
}

.hint {
  font-size: 0.78rem;
  color: var(--muted);
}

.modal__foot {
  position: sticky;
  bottom: 0;
  display: flex;
  gap: 0.6rem;
  margin: 0.4rem -1.25rem 0;
  padding: 0.8rem 1.25rem calc(0.8rem + var(--safe-bottom));
  background: var(--surface);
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

@media (min-width: 640px) {
  .modal {
    align-items: center;
    padding: 1rem;
  }

  .modal__box {
    border-radius: var(--radius-xl);
  }
}
</style>
