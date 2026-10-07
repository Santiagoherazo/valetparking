<script setup lang="ts">
/**
 * Galeria de la evidencia de una orden (fotos y videos) con visor ampliado.
 * Se usa en la entrega y en el traslado para comprobar el estado del vehiculo.
 */

import { ref } from 'vue';
import type { OrderMediaItem } from '@/core/operations';

withDefaults(
  defineProps<{
    items: OrderMediaItem[];
    emptyText?: string;
  }>(),
  { emptyText: 'Sin evidencia registrada.' },
);

const current = ref<OrderMediaItem | null>(null);

const KIND_LABEL: Record<string, string> = {
  VEHICLE: 'Vehiculo',
  VALUABLE: 'Objeto de valor',
  SIGNATURE: 'Firma',
  DAMAGE: 'Novedad',
  RECEIPT: 'Comprobante',
};
</script>

<template>
  <div>
    <div v-if="items.length" class="gallery">
      <button
        v-for="m in items"
        :key="m.id"
        type="button"
        class="tile"
        :title="m.description ?? ''"
        @click="current = m"
      >
        <!--
          `width`/`height` reserva el espacio de la miniatura (74 px) antes de
          que llegue el byte: sin ellos, cargar la evidencia mueve el resto de la
          lista al aparecer cada foto.
        -->
        <img
          v-if="m.mediaType === 'PHOTO'"
          :src="m.url"
          :alt="m.description ?? 'Evidencia'"
          width="74"
          height="74"
          loading="lazy"
          decoding="async"
        />
        <span v-else class="tile__play" aria-hidden="true">▶</span>
        <span class="tile__tag">
          {{ KIND_LABEL[m.kind] ?? m.kind }}{{ m.mediaType === 'VIDEO' ? ' · video' : '' }}
        </span>
      </button>
    </div>
    <p v-else class="empty">{{ emptyText }}</p>

    <div v-if="current" class="lightbox" @click.self="current = null">
      <div class="lightbox__box">
        <header class="lightbox__head">
          <span>
            {{ KIND_LABEL[current.kind] ?? current.kind }}
            <em v-if="current.mediaType === 'VIDEO'">· video</em>
          </span>
          <button type="button" class="lightbox__x" @click="current = null">×</button>
        </header>
        <!-- El visor si necesita la foto entera: aqui si se carga sin recortar. -->
        <img
          v-if="current.mediaType === 'PHOTO'"
          :src="current.url"
          :alt="current.description ?? 'Evidencia'"
          decoding="async"
        />
        <video v-else :src="current.url" controls autoplay playsinline preload="metadata" />
        <p v-if="current.description" class="lightbox__note">{{ current.description }}</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.gallery {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(74px, 1fr));
  gap: 0.4rem;
}

.tile {
  position: relative;
  aspect-ratio: 1;
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
  padding: 0;
  background: var(--surface-2);
  cursor: pointer;
}

.tile img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.tile__play {
  display: grid;
  place-items: center;
  width: 100%;
  height: 100%;
  font-size: 1.4rem;
  color: var(--accent);
}

.tile__tag {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  font-size: 0.56rem;
  text-align: center;
  padding: 0.1rem 0.2rem;
  background: rgba(15, 23, 42, 0.6);
  color: #fff;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.lightbox {
  position: fixed;
  inset: 0;
  z-index: 80;
  background: rgba(15, 23, 42, 0.75);
  display: grid;
  place-items: center;
  padding: 1rem;
}

.lightbox__box {
  width: min(640px, 100%);
  max-height: 92vh;
  overflow: auto;
  background: var(--surface);
  border-radius: 12px;
  padding: 0.6rem;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.lightbox__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 0.82rem;
  color: var(--text-2);
}

.lightbox__x {
  background: transparent;
  border: 0;
  font-size: 1.3rem;
  line-height: 1;
  color: var(--muted);
  cursor: pointer;
}

.lightbox__box img,
.lightbox__box video {
  width: 100%;
  max-height: 74vh;
  object-fit: contain;
  border-radius: 8px;
  background: #000;
}

.lightbox__note {
  font-size: 0.74rem;
  color: var(--muted);
}
</style>
