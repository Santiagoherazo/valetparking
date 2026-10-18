<script setup lang="ts">
/**
 * Esquema del vehículo en 3D (three.js): carro procedural con zonas
 * clickeables (parachoques, capó, techo, maletero, trasero y los dos costados).
 * Un toque sobre una zona emite `toggle` con su id; el padre la suma o quita.
 *
 * En 3D solo se ve una cara del carro a la vez, asi que los botones de vista
 * (3/4, frente, costado, lado izquierdo, trasera) giran la cámara para que
 * siempre se pueda alcanzar cualquier zona. El giro es con botones y no con
 * arrastre para no pelear con el scroll de la página en el celular.
 */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import * as THREE from 'three';

const props = defineProps<{ zones: readonly string[] }>();
const emit = defineEmits<{ toggle: [id: string] }>();

type ZoneId = 'front' | 'hood' | 'roof' | 'trunk' | 'rear' | 'left' | 'right';
type ViewId = 'persp' | 'front' | 'right' | 'left' | 'rear';

const VIEWS: { id: ViewId; label: string; az: number; el: number }[] = [
  { id: 'persp', label: '3/4', az: 40, el: 26 },
  { id: 'front', label: 'Frente', az: 0, el: 14 },
  { id: 'right', label: 'Costado', az: 90, el: 16 },
  { id: 'left', label: 'Lado izq.', az: 270, el: 16 },
  { id: 'rear', label: 'Trasera', az: 180, el: 14 },
];

const host = ref<HTMLDivElement | null>(null);
const view = ref<ViewId>('persp');

watch(() => props.zones, () => syncMaterials(), { deep: true });

let raf = 0;
let ro: ResizeObserver | null = null;
let mo: MutationObserver | null = null;
let renderer: THREE.WebGLRenderer | null = null;
let camera: THREE.PerspectiveCamera | null = null;
let scene: THREE.Scene | null = null;
let edgeMat: THREE.LineBasicMaterial | null = null;
let hover: string | null = null;
/** Cámara inicial = vista 3/4. */
let curAz = 40;
let curEl = 26;
let anim: { az0: number; az1: number; el0: number; el1: number; t0: number } | null = null;

/** Materiales por zona (uno por cara del mismo color) y los de vidrio. */
const zoneMats = new Map<string, THREE.MeshStandardMaterial[]>();
const glassMats: THREE.MeshStandardMaterial[] = [];

const RADIUS = 9.8;
const TARGET = new THREE.Vector3(0, 0.7, 0);

function palette(): Record<'paint' | 'seam' | 'glass' | 'tire' | 'trim' | 'lamp' | 'tail' | 'edge' | 'accent' | 'bad', string> {
  const cs = getComputedStyle(host.value ?? document.documentElement);
  const v = (n: string, f: string) => cs.getPropertyValue(n).trim() || f;
  return {
    paint: v('--cd-paint', '#d7dce5'),
    seam: v('--cd-seam', '#b6bdc9'),
    glass: v('--cd-glass', '#2b3441'),
    tire: v('--cd-tire', '#161a21'),
    trim: v('--cd-trim', '#9aa3b2'),
    lamp: v('--cd-lamp', '#f2f4f8'),
    tail: v('--cd-tail', '#d8494a'),
    edge: v('--cd-edge', '#0f1319'),
    accent: v('--accent', '#d91e18'),
    bad: v('--bad', '#c42030'),
  };
}

function goView(id: ViewId): void {
  const target = VIEWS.find((v) => v.id === id);
  if (!target) return;
  view.value = target.id;
  const delta = ((target.az - curAz + 540) % 360) - 180;
  anim = { az0: curAz, az1: curAz + delta, el0: curEl, el1: target.el, t0: performance.now() };
  invalidate();
}

function ease(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function invalidate(): void {
  if (!raf) raf = requestAnimationFrame(tick);
}

function tick(): void {
  raf = 0;
  if (anim && camera) {
    const p = Math.min(1, (performance.now() - anim.t0) / 450);
    const e = ease(p);
    curAz = anim.az0 + (anim.az1 - anim.az0) * e;
    curEl = anim.el0 + (anim.el1 - anim.el0) * e;
    if (p >= 1) anim = null;
    placeCamera();
  }
  if (renderer && scene && camera) renderer.render(scene, camera);
  if (anim) invalidate();
}

function placeCamera(): void {
  if (!camera) return;
  const a = THREE.MathUtils.degToRad(curAz);
  const e = THREE.MathUtils.degToRad(curEl);
  camera.position.set(
    TARGET.x + RADIUS * Math.cos(e) * Math.cos(a),
    TARGET.y + RADIUS * Math.sin(e),
    TARGET.z + RADIUS * Math.cos(e) * Math.sin(a),
  );
  camera.lookAt(TARGET);
}

/** Pinta las zonas: dañada en rojo, la apuntada con brillo de acento. */
function syncMaterials(): void {
  const p = palette();
  const hit = new Set(props.zones);
  const paint = (m: THREE.MeshStandardMaterial, base: string, on: boolean, isHover: boolean) => {
    m.color.set(on ? p.bad : base);
    if (on) {
      m.emissive.set(p.bad);
      m.emissiveIntensity = 0.4;
    } else if (isHover) {
      m.emissive.set(p.accent);
      m.emissiveIntensity = 0.3;
    } else {
      m.emissive.set('#000000');
      m.emissiveIntensity = 0;
    }
  };
  for (const [zone, mats] of zoneMats) {
    for (const m of mats) paint(m, p.paint, hit.has(zone), hover === zone);
  }
  for (const m of glassMats) paint(m, p.glass, hit.has('roof'), hover === 'roof');
  edgeMat?.color.set(p.edge);
  invalidate();
}

function raycast(ev: { offsetX: number; offsetY: number }): ZoneId | null {
  if (!renderer || !camera || !scene) return null;
  const rect = renderer.domElement.getBoundingClientRect();
  const ndc = new THREE.Vector2((ev.offsetX / rect.width) * 2 - 1, -((ev.offsetY / rect.height) * 2 - 1));
  const ray = new THREE.Raycaster();
  ray.params.Line.threshold = 0.02;
  ray.setFromCamera(ndc, camera);
  const hits = ray.intersectObjects(scene.children, true);
  for (const h of hits) {
    const zone = h.object.userData.zone;
    if (typeof zone === 'string') return zone as ZoneId;
  }
  return null;
}

function onPointerMove(ev: PointerEvent): void {
  const zone = raycast(ev);
  if (zone === hover) return;
  hover = zone;
  const el = renderer?.domElement;
  if (el) el.style.cursor = zone ? 'pointer' : '';
  syncMaterials();
}

let downAt: { x: number; y: number } | null = null;

function onPointerDown(ev: PointerEvent): void {
  downAt = { x: ev.clientX, y: ev.clientY };
}

function onPointerUp(ev: PointerEvent): void {
  if (!downAt) return;
  const moved = Math.hypot(ev.clientX - downAt.x, ev.clientY - downAt.y);
  downAt = null;
  if (moved > 8) return;
  const zone = raycast(ev);
  if (zone) emit('toggle', zone);
}

onMounted(() => {
  const el = host.value;
  if (!el) return;

  const w = Math.max(el.clientWidth, 40);
  const h = Math.max(el.clientHeight, 40);

  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(w, h, false);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.domElement.style.width = '100%';
  renderer.domElement.style.height = '100%';
  renderer.domElement.style.display = 'block';
  renderer.domElement.style.touchAction = 'pan-y';
  el.appendChild(renderer.domElement);

  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(32, w / h, 0.1, 100);
  placeCamera();

  scene.add(new THREE.HemisphereLight(0xffffff, 0x8f98a8, 0.95));
  const key = new THREE.DirectionalLight(0xffffff, 1.35);
  key.position.set(6, 9, 5);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.camera.left = -7;
  key.shadow.camera.right = 7;
  key.shadow.camera.top = 7;
  key.shadow.camera.bottom = -7;
  key.shadow.camera.near = 1;
  key.shadow.camera.far = 40;
  key.shadow.bias = -0.0015;
  scene.add(key);
  const fill = new THREE.DirectionalLight(0xffffff, 0.35);
  fill.position.set(-6, 5, -4);
  scene.add(fill);

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), new THREE.ShadowMaterial({ opacity: 0.22 }));
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  const p = palette();
  edgeMat = new THREE.LineBasicMaterial({ color: p.edge, transparent: true, opacity: 0.55 });

  const mat = (zone: string | null, color: string, extra: THREE.MeshStandardMaterialParameters = {}) => {
    const m = new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.05, ...extra });
    if (zone) {
      const list = zoneMats.get(zone) ?? [];
      list.push(m);
      zoneMats.set(zone, list);
    }
    return m;
  };

  const car = new THREE.Group();
  const box = (
    geo: THREE.BufferGeometry,
    zone: string | null,
    material: THREE.Material,
    x: number,
    y: number,
    z: number,
    edges = true,
  ) => {
    const mesh = new THREE.Mesh(geo, material);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    if (zone) mesh.userData.zone = zone;
    if (edges) mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo, 25), edgeMat!));
    car.add(mesh);
    return mesh;
  };

  // carrocería base (sirve de junta entre paneles, nunca se clica)
  box(new THREE.BoxGeometry(4.4, 0.7, 1.9), null, mat(null, p.seam, { roughness: 0.7 }), 0, 0.65, 0);

  // parachoques
  box(new THREE.BoxGeometry(0.22, 0.7, 1.94), 'front', mat('front', p.paint), 2.31, 0.65, 0);
  box(new THREE.BoxGeometry(0.22, 0.7, 1.94), 'rear', mat('rear', p.paint), -2.31, 0.65, 0);

  // capó y maletero
  box(new THREE.BoxGeometry(1.45, 0.1, 1.86), 'hood', mat('hood', p.paint), 1.475, 1.05, 0);
  box(new THREE.BoxGeometry(1.05, 0.1, 1.86), 'trunk', mat('trunk', p.paint), -1.675, 1.05, 0);

  // cabina / techo
  box(new THREE.BoxGeometry(1.9, 0.5, 1.7), 'roof', mat('roof', p.paint), -0.2, 1.25, 0);

  // costados
  box(new THREE.BoxGeometry(4.4, 0.7, 0.08), 'left', mat('left', p.paint), 0, 0.65, -0.99);
  box(new THREE.BoxGeometry(4.4, 0.7, 0.08), 'right', mat('right', p.paint), 0, 0.65, 0.99);

  // vidrios (se cuentan como techo)
  const glass = (w: number, h: number, d: number, x: number, y: number, z: number) => {
    const m = mat(null, p.glass, { roughness: 0.18, metalness: 0.15 });
    glassMats.push(m);
    box(new THREE.BoxGeometry(w, h, d), 'roof', m, x, y, z, false);
  };
  glass(0.07, 0.34, 1.5, 0.79, 1.28, 0);
  glass(0.07, 0.34, 1.5, -1.19, 1.28, 0);
  glass(1.6, 0.3, 0.07, -0.2, 1.28, 0.885);
  glass(1.6, 0.3, 0.07, -0.2, 1.28, -0.885);

  // espejos
  box(new THREE.BoxGeometry(0.14, 0.1, 0.3), 'right', mat('right', p.paint), 0.6, 1.18, 1.0);
  box(new THREE.BoxGeometry(0.14, 0.1, 0.3), 'left', mat('left', p.paint), 0.6, 1.18, -1.0);

  // faros y stop (no se pintan de rojo: son señalización)
  const lampMat = mat(null, p.lamp, { emissive: p.lamp, emissiveIntensity: 0.25, roughness: 0.3 });
  box(new THREE.BoxGeometry(0.07, 0.13, 0.4), 'front', lampMat, 2.455, 0.86, 0.62, false);
  box(new THREE.BoxGeometry(0.07, 0.13, 0.4), 'front', lampMat, 2.455, 0.86, -0.62, false);
  const tailMat = mat(null, p.tail, { emissive: p.tail, emissiveIntensity: 0.35, roughness: 0.35 });
  box(new THREE.BoxGeometry(0.07, 0.13, 0.42), 'rear', tailMat, -2.455, 0.86, 0.6, false);
  box(new THREE.BoxGeometry(0.07, 0.13, 0.42), 'rear', tailMat, -2.455, 0.86, -0.6, false);

  // ruedas: clicables como el costado al que pertenecen
  const tireMat = mat(null, p.tire, { roughness: 0.85 });
  const hubMat = mat(null, p.trim, { roughness: 0.4, metalness: 0.3 });
  for (const [x, z, zone] of [
    [1.4, 0.99, 'right'],
    [1.4, -0.99, 'left'],
    [-1.4, 0.99, 'right'],
    [-1.4, -0.99, 'left'],
  ] as [number, number, string][]) {
    const tire = box(new THREE.CylinderGeometry(0.4, 0.4, 0.26, 28), zone, tireMat, x, 0.4, z, false);
    tire.rotation.x = Math.PI / 2;
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.28, 20), hubMat);
    hub.rotation.x = Math.PI / 2;
    tire.add(hub);
  }

  scene.add(car);
  syncMaterials();

  renderer.domElement.addEventListener('pointermove', onPointerMove);
  renderer.domElement.addEventListener('pointerdown', onPointerDown);
  renderer.domElement.addEventListener('pointerup', onPointerUp);
  renderer.domElement.addEventListener('pointerleave', () => {
    if (hover) {
      hover = null;
      syncMaterials();
    }
  });

  ro = new ResizeObserver(() => {
    if (!renderer || !camera) return;
    const nw = Math.max(el.clientWidth, 40);
    const nh = Math.max(el.clientHeight, 40);
    renderer.setSize(nw, nh, false);
    camera.aspect = nw / nh;
    camera.updateProjectionMatrix();
    invalidate();
  });
  ro.observe(el);

  mo = new MutationObserver(() => syncMaterials());
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  invalidate();

  if (import.meta.env.DEV) {
    (window as unknown as Record<string, unknown>).__cd3d = {
      setView: (id: ViewId) => goView(id),
      project: (zone: string) => {
        if (!renderer || !camera) return null;
        const target = car.children.find((o) => o.userData.zone === zone);
        if (!target) return null;
        const v = new THREE.Vector3();
        target.getWorldPosition(v);
        v.project(camera);
        const rect = renderer.domElement.getBoundingClientRect();
        return { x: rect.left + ((v.x + 1) / 2) * rect.width, y: rect.top + ((1 - v.y) / 2) * rect.height };
      },
    };
  }

});

function cleanup(): void {
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
  ro?.disconnect();
  mo?.disconnect();
  if (renderer) {
    renderer.domElement.removeEventListener('pointermove', onPointerMove);
    renderer.domElement.removeEventListener('pointerdown', onPointerDown);
    renderer.domElement.removeEventListener('pointerup', onPointerUp);
    renderer.dispose();
    renderer.domElement.remove();
  }
  scene?.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
    for (const m of mats) m.dispose();
  });
  edgeMat?.dispose();
  renderer = null;
  camera = null;
  scene = null;
  zoneMats.clear();
  glassMats.length = 0;
}

onBeforeUnmount(() => {
  cleanup();
});
</script>

<template>
  <div class="cardamage3d">
    <div ref="host" class="cardamage3d__stage" role="img" aria-label="Vista tridimensional del vehículo para marcar daños"></div>
    <div class="cardamage3d__views" role="group" aria-label="Vista del vehículo">
      <button
        v-for="v in VIEWS"
        :key="v.id"
        type="button"
        class="cardamage3d__view"
        :aria-pressed="view === v.id"
        @click="goView(v.id)"
      >
        {{ v.label }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.cardamage3d {
  --cd-paint: #d7dce5;
  --cd-seam: #b4bcc9;
  --cd-glass: #2b3441;
  --cd-tire: #161a21;
  --cd-trim: #9aa3b2;
  --cd-lamp: #f2f4f8;
  --cd-tail: #d8494a;
  --cd-edge: #0f1319;

  width: min(100%, 360px);
  margin: 0 auto;
}

html[data-theme='dark'] .cardamage3d {
  --cd-paint: #47505f;
  --cd-seam: #333b47;
  --cd-glass: #171c24;
  --cd-tire: #0b0e13;
  --cd-trim: #6d7686;
  --cd-lamp: #dfe4ec;
  --cd-tail: #ff6b6b;
  --cd-edge: rgba(255, 255, 255, 0.35);
}

.cardamage3d__stage {
  width: 100%;
  height: 258px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background:
    radial-gradient(120% 80% at 50% 0%, var(--surface-2), transparent 70%),
    var(--surface);
  overflow: hidden;
}

.cardamage3d__views {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 0.35rem;
  margin-top: 0.5rem;
}

.cardamage3d__view {
  padding: 0.2rem 0.65rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-pill);
  background: var(--surface);
  color: var(--text-2);
  font-size: 0.72rem;
  font-weight: 700;
  cursor: pointer;
  transition:
    background 0.15s ease,
    border-color 0.15s ease;
}

.cardamage3d__view:hover {
  background: var(--surface-2);
}

.cardamage3d__view[aria-pressed='true'] {
  border-color: var(--accent-line);
  background: var(--accent-soft);
  color: var(--accent-text);
}
</style>
