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

/**
 * Si Storage no puede transformar la imagen (formato raro), cae al original
 * una sola vez: un hueco en la evidencia es peor que bajar la foto completa.
 */
function useOriginal(event: Event, item: OrderMediaItem): void {
  const img = event.target as HTMLImageElement;
  if (img.dataset.fallback === '1') return;
  img.dataset.fallback = '1';
  img.src = item.url;
}

const KIND_LABEL: Record<string, string> = {
  VEHICLE: 'Vehiculo',
  PARKING: 'Parqueo',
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
          :src="m.thumbUrl ?? m.url"
          :alt="m.description ?? 'Evidencia'"
          width="74"
          height="74"
          loading="lazy"
          decoding="async"
          @error="useOriginal($event, m)"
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
        <!-- El visor pide 640/960/1280 px segun la pantalla; el original queda a un toque. -->
        <img
          v-if="current.mediaType === 'PHOTO'"
          :src="current.previewUrl ?? current.url"
          :srcset="current.previewSrcset"
          sizes="(min-width: 700px) 640px, 100vw"
          :alt="current.description ?? 'Evidencia'"
          decoding="async"
          @error="useOriginal($event, current)"
        />
        <video v-else :src="current.url" controls autoplay playsinline preload="metadata" />
        <p v-if="current.description" class="lightbox__note">{{ current.description }}</p>
        <a
          v-if="current.mediaType === 'PHOTO'"
          class="lightbox__original"
          :href="current.url"
          target="_blank"
          rel="noopener"
        >
          Ver original
        </a>
      </div>
    </div>
  </div>
</template>

<style scoped>
.gallery {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(84px, 1fr));
  gap: 0.5rem;
}

.tile {
  position: relative;
  aspect-ratio: 1;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  overflow: hidden;
  padding: 0;
  background: var(--surface-3);
  cursor: pointer;
  min-width: var(--tap);
  min-height: var(--tap);
}

:root[data-theme='dark'] .tile {
  border-color: var(--border);
}

.tile:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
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
  font-size: 1.5rem;
  color: var(--accent-text);
}

.tile__tag {
  position: absolute;
  left: 0.3rem;
  right: 0.3rem;
  bottom: 0.3rem;
  font-size: 0.6rem;
  font-weight: 600;
  text-align: center;
  padding: 0.12rem 0.3rem;
  border-radius: var(--radius-pill);
  background: var(--overlay);
  color: #fff;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.lightbox {
  position: fixed;
  inset: 0;
  z-index: 80;
  background: var(--overlay);
  display: grid;
  place-items: end center;
  padding: 0;
}

.lightbox__box {
  width: min(640px, 100%);
  max-height: 92dvh;
  overflow: auto;
  background: var(--surface);
  border-radius: var(--radius-xl) var(--radius-xl) 0 0;
  padding: 0.9rem 1rem calc(1rem + var(--safe-bottom));
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
  box-shadow: var(--shadow-pop);
}

.lightbox__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 0.9rem;
  font-weight: 700;
  color: var(--text);
}

.lightbox__x {
  display: grid;
  place-items: center;
  width: var(--tap);
  height: var(--tap);
  background: var(--surface-2);
  border: 0;
  border-radius: var(--radius-pill);
  font-size: 1.4rem;
  line-height: 1;
  color: var(--text-2);
  cursor: pointer;
}

.lightbox__x:hover {
  background: var(--surface-3);
}

.lightbox__box img,
.lightbox__box video {
  width: 100%;
  max-height: 70dvh;
  object-fit: contain;
  border-radius: var(--radius-md);
  background: #232a38;
}

.lightbox__note {
  font-size: 0.8rem;
  color: var(--muted);
}

.lightbox__original {
  align-self: flex-start;
  font-size: 0.8rem;
  font-weight: 600;
  color: var(--accent-text);
}

@media (min-width: 700px) {
  .lightbox {
    place-items: center;
    padding: 1rem;
  }

  .lightbox__box {
    border-radius: var(--radius-xl);
  }
}
</style>
