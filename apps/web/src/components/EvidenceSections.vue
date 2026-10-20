<script setup lang="ts">
/**
 * Evidencia registrada de una orden, por secciones.
 *
 * Agrupa los medios en el orden en que un humano los revisa: primero el
 * vehiculo, luego la evidencia de parqueo (la foto que toma el valet al dejar
 * el carro guardado), las pertenencias de valor que dejo el cliente y por
 * ultimo la firma. Antes se pintaban todos en una sola galeria mezclada, lo
 * que obligaba a leer cada miniatura para saber que era cada cosa.
 *
 * Es compartido por el BANCO (al cobrar) y por el VALET (al ver el estado del
 * vehiculo), para que la evidencia se vea igual en toda la app.
 */

import { computed } from 'vue';
import type { OrderMediaItem } from '@/core/operations';
import Icon from './Icon.vue';
import MediaGallery from './MediaGallery.vue';

const props = defineProps<{ items: OrderMediaItem[] }>();

const vehicle = computed(() => props.items.filter((m) => m.kind === 'VEHICLE'));
const parking = computed(() => props.items.filter((m) => m.kind === 'PARKING'));
const valuables = computed(() => props.items.filter((m) => m.kind === 'VALUABLE'));
const signature = computed(() => props.items.filter((m) => m.kind === 'SIGNATURE'));
const hasAny = computed(
  () =>
    vehicle.value.length +
      parking.value.length +
      valuables.value.length +
      signature.value.length >
    0,
);
</script>

<template>
  <div class="evidence">
    <p v-if="!hasAny" class="evidence__empty">La orden no tiene evidencia registrada.</p>

    <template v-else>
      <section class="evidence__block">
        <h4 class="evidence__head"><Icon name="car" :size="14" /> Vehículo</h4>
        <MediaGallery :items="vehicle" empty-text="Sin fotos ni videos del vehículo." />
      </section>

      <section class="evidence__block">
        <h4 class="evidence__head">
          <Icon name="circle-parking" :size="14" /> Evidencia de parqueo
        </h4>
        <MediaGallery
          :items="parking"
          empty-text="Sin foto del vehículo parqueado."
        />
      </section>

      <section class="evidence__block">
        <h4 class="evidence__head"><Icon name="package" :size="14" /> Pertenencias de valor</h4>
        <MediaGallery
          :items="valuables"
          empty-text="El cliente no dejó pertenencias de valor."
        />
      </section>

      <section class="evidence__block">
        <h4 class="evidence__head"><Icon name="signature" :size="14" /> Firma del cliente</h4>
        <MediaGallery :items="signature" empty-text="Sin firma registrada." />
      </section>
    </template>
  </div>
</template>

<style scoped>
.evidence {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.evidence__empty {
  font-size: 0.8rem;
  color: var(--muted);
}

.evidence__block {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  padding: 0.75rem 0.8rem;
  background: var(--surface-2);
}

:root[data-theme='dark'] .evidence__block {
  border-color: var(--border);
}

.evidence__head {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  margin: 0;
  font-size: 0.74rem;
  font-weight: 700;
  text-transform: none;
  letter-spacing: 0.04em;
  color: var(--text-2);
}
</style>
