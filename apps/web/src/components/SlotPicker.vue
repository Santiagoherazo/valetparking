<script setup lang="ts">
/**
 * Selector de espacio de parqueo (hoja inferior).
 *
 * Pestanas por zona, rejilla de plazas (libre = linea discontinua con "P",
 * ocupada = auto + placa, elegida = contorno de acento con check), leyenda y
 * boton "Confirmar" fijo. Emite el id del espacio por `update:modelValue`
 * (cadena vacia = sin asignar), el mismo valor que usaba el <select> anterior.
 */
import { computed, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import Icon from '@/components/Icon.vue';
import CarTop from '@/components/CarTop.vue';
import PlateTag from '@/components/PlateTag.vue';
import UiButton from '@/components/ui/Button.vue';
import BottomSheet from '@/components/ui/BottomSheet.vue';
import EmptyState from '@/components/ui/EmptyState.vue';
import { useDataStore } from '@/stores/data';

const props = withDefaults(
  defineProps<{
    open: boolean;
    /** Id del espacio elegido ('' = sin asignar). */
    modelValue: string;
    plate?: string;
    branchId?: string | null;
  }>(),
  { plate: '', branchId: null },
);

const emit = defineEmits<{
  (e: 'update:open', value: boolean): void;
  (e: 'update:modelValue', value: string): void;
}>();

const store = useDataStore();
const { dataset } = storeToRefs(store);

const draft = ref('');
const zoneTab = ref('');

const spaces = computed(() =>
  dataset.value.spaces.filter((s) => !props.branchId || s.branchId === props.branchId),
);

const zones = computed(() => {
  const map = new Map<string, { total: number; free: number }>();
  for (const s of spaces.value) {
    const z = map.get(s.zone) ?? { total: 0, free: 0 };
    z.total += 1;
    if (isFree(s.id, s.status)) z.free += 1;
    map.set(s.zone, z);
  }
  return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
});

const cells = computed(() =>
  spaces.value
    .filter((s) => s.zone === zoneTab.value)
    .sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true })),
);

const occupiedIds = computed(() => {
  const map = new Map<string, string>();
  for (const op of dataset.value.parkingOperations) {
    if (op.parkingSpaceId && op.exitAt === null) {
      map.set(
        op.parkingSpaceId,
        dataset.value.vehicles.find((v) => v.id === op.vehicleId)?.plate ?? '',
      );
    }
  }
  return map;
});

function isFree(id: string, status: string): boolean {
  return status === 'AVAILABLE' && !occupiedIds.value.has(id);
}

const CAR_COLORS = ['#2f6df6', '#e2342b', '#f2a900', '#16a37a', '#7a4fd6', '#ee6c2e', '#3c4552', '#d8dde6'];
function carColor(plate: string): string {
  let h = 0;
  for (const ch of plate) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return CAR_COLORS[h % CAR_COLORS.length] as string;
}

const chosen = computed(() => spaces.value.find((s) => s.id === draft.value) ?? null);

watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) return;
    draft.value = props.modelValue;
    const current = spaces.value.find((s) => s.id === props.modelValue);
    const firstWithFree = zones.value.find(([, z]) => z.free > 0)?.[0];
    zoneTab.value = current?.zone ?? firstWithFree ?? zones.value[0]?.[0] ?? '';
  },
  { immediate: true },
);

function pick(id: string, free: boolean): void {
  if (!free) return;
  draft.value = draft.value === id ? '' : id;
}

function close(value: boolean): void {
  emit('update:open', value);
}

function confirm(): void {
  emit('update:modelValue', draft.value);
  emit('update:open', false);
}

function clearSlot(): void {
  emit('update:modelValue', '');
  emit('update:open', false);
}
</script>

<template>
  <BottomSheet :model-value="props.open" title="Elegir plaza" @update:model-value="close">
    <p v-if="props.plate" class="picker__for">
      Para <PlateTag :plate="props.plate" size="sm" />
    </p>

    <template v-if="zones.length">
      <div class="tabs" role="tablist" aria-label="Zona">
        <button
          v-for="[zone, info] in zones"
          :key="zone"
          type="button"
          role="tab"
          class="tab"
          :class="{ 'tab--on': zone === zoneTab }"
          :aria-selected="zone === zoneTab"
          @click="zoneTab = zone"
        >
          Zona {{ zone }}
          <span class="tab__n">{{ info.free }}</span>
        </button>
      </div>

      <div class="legend" aria-label="Leyenda">
        <span class="legend__item"><i class="legend__sw legend__sw--free" />Libre</span>
        <span class="legend__item"><i class="legend__sw legend__sw--busy" />Ocupado</span>
        <span class="legend__item"><i class="legend__sw legend__sw--sel" />Elegido</span>
      </div>

      <div class="grid">
        <button
          v-for="s in cells"
          :key="s.id"
          type="button"
          class="slot"
          :class="{
            'slot--free': isFree(s.id, s.status),
            'slot--busy': !isFree(s.id, s.status),
            'slot--sel': s.id === draft,
          }"
          :disabled="!isFree(s.id, s.status) && s.id !== draft"
          :aria-pressed="s.id === draft"
          :aria-label="`Espacio ${s.code}, ${isFree(s.id, s.status) ? 'libre' : 'no disponible'}`"
          @click="pick(s.id, isFree(s.id, s.status))"
        >
          <span class="slot__code">{{ s.code }}</span>
          <span v-if="s.id === draft" class="slot__check" aria-hidden="true">
            <Icon name="check" :size="14" />
          </span>
          <template v-if="occupiedIds.has(s.id)">
            <span class="slot__car"><CarTop :color="carColor(occupiedIds.get(s.id) ?? s.id)" /></span>
            <span v-if="occupiedIds.get(s.id)" class="slot__plate">
              <PlateTag :plate="occupiedIds.get(s.id) ?? ''" size="sm" />
            </span>
          </template>
          <span v-else-if="s.status === 'MAINTENANCE'" class="slot__p slot__p--off" aria-hidden="true">
            <Icon name="wrench" :size="20" />
          </span>
          <span v-else-if="s.status === 'RESERVED'" class="slot__p slot__p--off" aria-hidden="true">
            <Icon name="clock" :size="20" />
          </span>
          <span v-else class="slot__p" aria-hidden="true">P</span>
        </button>
      </div>
    </template>
    <EmptyState v-else title="No hay espacios configurados." icon="parking" />

    <template #footer>
      <p class="picker__sel">
        <template v-if="chosen">Espacio <b>{{ chosen.code }}</b> · Zona {{ chosen.zone }}</template>
        <template v-else>Ningún espacio elegido</template>
      </p>
      <UiButton variant="primary" size="lg" full-width icon="check" :disabled="!chosen" @click="confirm">
        Confirmar
      </UiButton>
      <button type="button" class="picker__skip" @click="clearSlot">Sin asignar espacio</button>
    </template>
  </BottomSheet>
</template>

<style scoped>
.picker__for {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin: 0 0 0.6rem;
  font-size: 0.82rem;
  color: var(--muted);
}

.tabs {
  position: sticky;
  top: -0.25rem;
  z-index: 2;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(6.4rem, 1fr));
  gap: 0.4rem;
  overflow: visible;
  padding: 0.25rem 0 0.6rem;
  background: var(--surface);
}

.tabs::-webkit-scrollbar {
  display: none;
}

.tab {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  min-height: var(--tap);
  padding: 0 1rem;
  border: 0;
  border-radius: var(--radius-pill);
  background: var(--surface-2);
  color: var(--text-2);
  font: inherit;
  font-size: 0.85rem;
  font-weight: 700;
  cursor: pointer;
}

.tab--on {
  background: var(--ink);
  color: var(--on-ink);
}

.tab__n {
  min-width: 1.4rem;
  padding: 0.1rem 0.4rem;
  border-radius: var(--radius-pill);
  background: color-mix(in srgb, currentColor 16%, transparent);
  font-size: 0.72rem;
  text-align: center;
}

.tab:focus-visible,
.slot:focus-visible,
.picker__skip:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.legend {
  display: flex;
  flex-wrap: wrap;
  gap: 0.9rem;
  margin-bottom: 0.7rem;
  font-size: 0.74rem;
  font-weight: 600;
  color: var(--muted);
}

.legend__item {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
}

.legend__sw {
  width: 14px;
  height: 14px;
  border-radius: 6px;
  border: 1.5px solid var(--border);
  background: var(--surface);
}

.legend__sw--free {
  border-color: color-mix(in srgb, var(--good) 40%, var(--border));
  background: color-mix(in srgb, var(--good) 10%, var(--surface));
}

.legend__sw--busy {
  border-color: var(--border-strong);
  background: color-mix(in srgb, var(--text) 8%, var(--surface-2));
}

.legend__sw--sel {
  border-color: var(--accent);
  background: var(--accent-soft);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 20%, transparent);
}

.grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.55rem;
}

.slot {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: space-between;
  gap: 0.25rem;
  aspect-ratio: 3 / 4;
  min-height: 7rem;
  min-width: var(--tap);
  padding: 0.45rem 0.4rem 0.5rem;
  border-radius: var(--radius-lg);
  border: 1.5px solid var(--border);
  background: var(--surface-2);
  color: var(--text);
  font: inherit;
  cursor: pointer;
  transition: transform 0.1s ease, border-color 0.15s ease, background-color 0.15s ease, box-shadow 0.15s ease;
  box-shadow: inset 0 1px 0 color-mix(in srgb, #fff 20%, transparent);
}

.slot--free {
  background: color-mix(in srgb, var(--good) 6%, var(--surface));
  border-color: color-mix(in srgb, var(--good) 45%, var(--border));
}

.slot--free:active {
  transform: scale(0.97);
}

.slot--busy {
  border-color: var(--border);
  background: color-mix(in srgb, var(--text) 6%, var(--surface-2));
  opacity: 0.9;
  cursor: not-allowed;
  box-shadow: none;
}

.slot--busy:disabled {
  opacity: 1;
}

.slot--sel {
  border-color: var(--accent);
  background: var(--accent-soft);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 20%, transparent), inset 0 1px 0 color-mix(in srgb, #fff 25%, transparent);
  cursor: pointer;
}

.slot__code {
  align-self: flex-start;
  font-size: 0.74rem;
  font-weight: 800;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}

.slot__check {
  position: absolute;
  top: 0.35rem;
  right: 0.35rem;
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: var(--radius-pill);
  background: var(--accent);
  color: var(--on-accent);
}

.slot__p {
  flex: 1;
  display: grid;
  place-items: center;
  font-size: 1.6rem;
  font-weight: 800;
  color: var(--good);
}

.slot__p--off {
  color: var(--muted);
}

.slot__car {
  flex: 1;
  min-height: 0;
  width: 52%;
  display: flex;
}

.slot__plate {
  display: flex;
  max-width: 100%;
}

.slot__plate :deep(.plate) {
  font-size: 0.6rem;
  padding: 0.16rem 0.3rem;
  letter-spacing: 0.03em;
  border-width: 1.5px;
}

.picker__sel {
  margin: 0 0 0.5rem;
  font-size: 0.82rem;
  color: var(--muted);
  text-align: center;
}

.picker__sel b {
  color: var(--text);
}

.picker__skip {
  display: block;
  width: 100%;
  min-height: var(--tap);
  margin-top: 0.2rem;
  border: 0;
  background: transparent;
  color: var(--text-2);
  font: inherit;
  font-size: 0.82rem;
  font-weight: 700;
  cursor: pointer;
}

@media (min-width: 560px) {
  .grid {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}
</style>
