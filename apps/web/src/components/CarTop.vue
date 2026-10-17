<script setup lang="ts">
/**
 * Auto visto desde arriba (ilustracion propia, generica): se usa en el mapa de
 * espacios y en el login. `color` pinta la carroceria.
 *
 * Con `status` (estado de la operacion de parqueo) el carrito refleja el momento
 * del vehiculo: rueda cuando va en camino, se queda quieto al parquear, hace un
 * pulso cuando esta listo y muestra un visto cuando se entrega. Es opcional para
 * no cambiar los lugares donde solo se usa el dibujo.
 */
import { computed } from 'vue';

const props = withDefaults(
  defineProps<{ color?: string; status?: string | null }>(),
  { color: 'var(--accent)', status: null },
);

type CarMode = 'idle' | 'moving' | 'parked' | 'ready' | 'done' | 'cancelled';

const mode = computed<CarMode>(() => {
  switch (props.status) {
    case 'RECEIVED':
    case 'EXIT_REQUESTED':
      return 'moving';
    case 'PARKED':
      return 'parked';
    case 'READY_FOR_DELIVERY':
      return 'ready';
    case 'DELIVERED':
    case 'COMPLETED':
      return 'done';
    case 'CANCELLED':
      return 'cancelled';
    default:
      return 'idle';
  }
});

const glyph = computed(() => {
  switch (mode.value) {
    case 'moving':
      return '↑';
    case 'parked':
      return 'P';
    case 'ready':
    case 'done':
      return '✓';
    case 'cancelled':
      return '✕';
    default:
      return '';
  }
});
</script>

<template>
  <svg
    class="cartop"
    :class="`cartop--${mode}`"
    viewBox="0 0 44 84"
    aria-hidden="true"
    focusable="false"
  >
    <g class="cartop__wheels">
      <rect x="1" y="14" width="5" height="14" rx="2" fill="#14181f" />
      <rect x="38" y="14" width="5" height="14" rx="2" fill="#14181f" />
      <rect x="1" y="56" width="5" height="14" rx="2" fill="#14181f" />
      <rect x="38" y="56" width="5" height="14" rx="2" fill="#14181f" />
    </g>
    <g class="cartop__body">
      <rect x="4" y="2" width="36" height="80" rx="15" :fill="color" />
      <rect
        x="4"
        y="2"
        width="36"
        height="80"
        rx="15"
        fill="none"
        stroke="#14181f"
        stroke-opacity=".18"
      />
      <path d="M10 26c0-3 2-5 5-6h14c3 1 5 3 5 6l-2 8H12z" fill="#14181f" fill-opacity=".82" />
      <rect x="11" y="36" width="22" height="20" rx="5" fill="#ffffff" fill-opacity=".22" />
      <path d="M12 60h20l2 8c0 2-2 4-4 4H14c-2 0-4-2-4-4z" fill="#14181f" fill-opacity=".82" />
      <rect x="9" y="5" width="6" height="3" rx="1.5" fill="#fff" fill-opacity=".85" />
      <rect x="29" y="5" width="6" height="3" rx="1.5" fill="#fff" fill-opacity=".85" />
    </g>
    <!-- Rayas del cajon de parqueadero: solo cuando el carro esta estacionado. -->
    <g class="cartop__bay">
      <line x1="7" y1="1" x2="37" y2="1" />
      <line x1="7" y="83" x2="37" y2="83" />
    </g>
    <!-- Puertas abiertas: el carro espera en la recepcion (aun sin operacion). -->
    <g class="cartop__doors">
      <rect
        class="cartop__door cartop__door--l"
        x="5"
        y="34"
        width="6"
        height="22"
        rx="3"
        :fill="color"
      />
      <rect
        class="cartop__door cartop__door--r"
        x="33"
        y="34"
        width="6"
        height="22"
        rx="3"
        :fill="color"
      />
    </g>
    <circle v-if="glyph" class="cartop__badge" cx="22" cy="47" r="9.5" />
    <text
      v-if="glyph"
      class="cartop__glyph"
      x="22"
      y="47"
      text-anchor="middle"
      dominant-baseline="central"
    >{{ glyph }}</text>
  </svg>
</template>

<style scoped>
.cartop {
  display: block;
  width: 100%;
  height: 100%;
  filter: drop-shadow(0 3px 4px rgba(20, 24, 31, 0.28));
}

.cartop__glyph {
  font-family: var(--font-sans, system-ui, sans-serif);
  font-size: 15px;
  font-weight: 800;
  fill: #14181f;
  fill-opacity: 0.8;
}

/* Pastilla blanca detras del simbolo de estado para que se lea sobre el color. */
.cartop__badge {
  fill: #ffffff;
  fill-opacity: 0.94;
}

/* Recibido y aun esperando al valet: quieto, con las puertas abiertas. */
.cartop__doors {
  opacity: 0;
}

.cartop--idle .cartop__doors {
  opacity: 1;
}

.cartop__door {
  stroke: #14181f;
  stroke-opacity: 0.22;
  transform-box: fill-box;
}

.cartop__door--l {
  transform-origin: top left;
  transform: rotate(-46deg);
}

.cartop__door--r {
  transform-origin: top right;
  transform: rotate(46deg);
}

/* Parqueado: quieto, con el cajon dibujado en el piso. */
.cartop__bay {
  opacity: 0;
  stroke: var(--border-strong, #cfd4dd);
  stroke-width: 2;
  stroke-linecap: round;
}

.cartop--parked .cartop__bay {
  opacity: 0.9;
}

/* En camino (recibido / retiro solicitado): el carro avanza con un vaiven. */
.cartop--moving .cartop__body,
.cartop--moving .cartop__wheels {
  transform-box: fill-box;
  transform-origin: center;
  animation: cartop-drive 0.7s ease-in-out infinite alternate;
}

.cartop--moving .cartop__glyph {
  fill: var(--accent);
  fill-opacity: 1;
}

/* Listo para entrega: respira esperando al cliente. */
.cartop--ready .cartop__body,
.cartop--ready .cartop__wheels {
  transform-box: fill-box;
  transform-origin: center;
  animation: cartop-breathe 1.8s ease-in-out infinite;
}

.cartop--ready .cartop__glyph,
.cartop--done .cartop__glyph {
  fill: var(--good);
  fill-opacity: 1;
}

/* Entregado / completado: quieto, en verde. */
.cartop--done .cartop__body {
  filter: saturate(0.75);
}

/* Cancelado: apagado y sin color. */
.cartop--cancelled {
  opacity: 0.55;
  filter: grayscale(0.9);
}

.cartop--cancelled .cartop__glyph {
  fill: var(--bad);
  fill-opacity: 1;
}

@keyframes cartop-drive {
  from {
    transform: translateY(-1.4px);
  }
  to {
    transform: translateY(1.4px);
  }
}

@keyframes cartop-breathe {
  0%,
  100% {
    transform: scale(1);
  }
  50% {
    transform: scale(1.05);
  }
}

@media (prefers-reduced-motion: reduce) {
  .cartop--moving .cartop__body,
  .cartop--moving .cartop__wheels,
  .cartop--ready .cartop__body,
  .cartop--ready .cartop__wheels {
    animation: none;
  }
}
</style>
