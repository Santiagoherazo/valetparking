/**
 * Validacion del ciclo de carga asincrono del store de datos.
 *
 * Ejecutar con: npm run validate:async
 * No forma parte del bundle de la SPA.
 *
 * Comprueba lo que un test de UI no ve bien: que el refresco automatico y una
 * escritura no se pisen, y sobre todo que una escritura siempre termine viendo
 * sus propios datos y no los que habia antes del guardado.
 */

// `lib/supabase` lee `import.meta.env` al importarse. Este script corre en Node
// (no en Vite), asi que se define antes de cualquier import que lo arrastre:
// los getters de `import.meta.env` lanzan si el objeto no existe.
import.meta.env = {
  VITE_SUPABASE_URL: 'https://validacion.invalido',
  VITE_SUPABASE_ANON_KEY: 'validacion',
  VITE_DEMO_MODE: 'false',
  DEV: false,
  PROD: true,
} as unknown as ImportMetaEnv;

import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';
import type { DemoDataset } from '../src/data/types';

let failures = 0;
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures += 1;
  console.log(`  [${ok ? 'ok  ' : 'FAIL'}] ${label}${detail ? ` -> ${detail}` : ''}`);
}

/* ------------------------- stub del dataset ------------------------- */

/** Cargas pendientes: cada una guarda las ordenes con las que se resolvera. */
const pending: Array<{
  orders: string[];
  resolve: (orders: string[]) => void;
  reject: (cause: Error) => void;
}> = [];
let calls = 0;
let maxConcurrent = 0;
let live = 0;

function empty(): DemoDataset {
  return {
    roles: [], branches: [], users: [], customers: [], vehicles: [], services: [], serviceRates: [],
    coupons: [], spaces: [], orders: [], orderStatusHistory: [], payments: [],
    parkingOperations: [], assignments: [], inspections: [], damageClaims: [],
    ratings: [], shifts: [],
  };
}

function load(): Promise<DemoDataset> {
  calls += 1;
  live += 1;
  maxConcurrent = Math.max(maxConcurrent, live);
  return new Promise((resolve, reject) => {
    pending.push({
      orders: [],
      // La respuesta trae las ordenes que el test asigno a ESTA carga, no el
      // ultimo valor global: asi se distingue una carga de otra.
      resolve: (orders: string[]) => {
        live -= 1;
        resolve({ ...empty(), orders: orders as never });
      },
      reject: (cause: Error) => {
        live -= 1;
        reject(cause);
      },
    });
  });
}

/** Hace fallar la carga mas antigua, como si la red se cayera. */
async function fail(message = 'sin conexion'): Promise<void> {
  const job = pending.shift();
  if (!job) throw new Error('no hay carga pendiente que fallar');
  job.reject(new Error(message));
  await nextTick();
}

/** Libera las `n` cargas mas antiguas, cada una con su lista de ordenes. */
async function settle(orders: string[][], n = 1): Promise<void> {
  for (let i = 0; i < n; i += 1) {
    const job = pending.shift();
    if (!job) {
      throw new Error(`no hay carga pendiente (pedidas ${n}, en cola ${pending.length + 1})`);
    }
    job.resolve(orders[i] ?? []);
    await nextTick();
  }
}

/** Espera a que el store vuelva a pedir una carga (reintento, agrupado, ...). */
async function waitForRequest(timeoutMs = 5000): Promise<void> {
  for (let waited = 0; waited < timeoutMs; waited += 50) {
    if (pending.length > 0) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('el store no pidio ninguna carga');
}

/**
 * Espera a que venza la ventana de agrupado y a que la carga agrupada llegue a
 * pedirse. El store agrupa con un temporizador real, asi que aqui no se puede
 * avanzar el reloj con `nextTick`.
 */
async function waitForCoalesceWindow(): Promise<void> {
  try {
    await waitForRequest(4000);
  } catch {
    throw new Error('la carga agrupada nunca se pidio');
  }
}

/* ------------------------------ arranque ------------------------------ */

setActivePinia(createPinia());
const { container } = await import('../src/core/container');
(container as { dataset: unknown }).dataset = { live: true, load };

const { useDataStore } = await import('../src/stores/data');
const store = useDataStore();

const ordersOf = (): number => store.dataset.orders.length;

/* -------------------- 1. carga inicial con esqueleto ------------------- */

console.log('\n1. Primera carga: muestra esqueleto y bloquea la vista');
let p = store.reload();
check('isLoading es true mientras no hay datos', store.isLoading);
check('isRefreshing es false (aun no hay nada en pantalla)', !store.isRefreshing);
await settle([['o1', 'o2']]);
await p;
check('isLoading vuelve a false', !store.isLoading);
check('isReady es true', store.isReady);
check('hay 2 ordenes en pantalla', ordersOf() === 2, `ordenes=${ordersOf()}`);

/* ------------- 2. refresco en segundo plano no tapa la vista ----------- */

console.log('\n2. Refresco con datos en pantalla: no muestra esqueleto');
p = store.reload();
check('isLoading sigue false', !store.isLoading);
check('isRefreshing es true', store.isRefreshing);
await settle([['o1', 'o2', 'o3']]);
await p;
check('3 ordenes tras el refresco', ordersOf() === 3, `ordenes=${ordersOf()}`);
check('isRefreshing vuelve a false', !store.isRefreshing);

/* ---------- 3. dos refrescos a la vez comparten una sola carga --------- */

console.log('\n3. Dos refrescos simultaneos: una sola carga');
const before = calls;
const r1 = store.reload();
const r2 = store.reload();
check('no se lanzo una segunda carga', calls === before + 1, `calls=${calls - before + 1}`);
await settle([['o1', 'o2', 'o3', 'o4']]);
await Promise.all([r1, r2]);
check('4 ordenes', ordersOf() === 4, `ordenes=${ordersOf()}`);

/* ----- 4. una escritura NO se engancha a la carga del polling ---------- */

console.log('\n4. Una escritura encadena carga nueva (caso critico)');
const poll = store.reload();                              // sale antes del alta
const write = store.reload({ freshAfter: true });          // debe ver el alta
check('la escritura no se engancha a la del polling', calls === 4, `calls=${calls}`);
// La segunda carga solo se lanza cuando la primera termina, asi que se resuelven
// por separado: primero el polling, luego el encadenado con el alta.
await settle([['o1', 'o2', 'o3', 'o4']]);
check('el polling ya salio y la escritura encola la suya', calls === 5, `calls=${calls}`);
await settle([['o1', 'o2', 'o3', 'o4', 'o5']]);
await Promise.all([poll, write]);
check('el alta se ve en pantalla', ordersOf() === 5, `ordenes=${ordersOf()}`);
check('nunca hubo dos cargas simultaneas', maxConcurrent === 1, `max=${maxConcurrent}`);

/* -------------- 5. un fallo no borra lo que hay en pantalla ------------ */

console.log('\n5. Un fallo conserva lo que ya esta en pantalla');
const kept = ordersOf();
const failing = store.reload();
await fail();                          // la red falla: no debe vaciar el dataset
await failing;
check('el dataset sigue poblado', ordersOf() === kept, `ordenes=${ordersOf()}`);
check('se avisa del error', !!store.loadError, store.loadError ?? '');
check('isReady sigue true', store.isReady);
check('isRefreshing se apago tras el fallo', !store.isRefreshing);

/* ------------------------------ resumen ------------------------------ */

/* --- 6. una escritura real (useOpsAction) ve sus propios datos ------- */

console.log('\n6. Una escritura con useOpsAction ve lo que acaba de guardar');
// El polling sale con los datos viejo, todavia en vuelo.
void store.reload();
// El usuario guarda mientras el polling sigue en el aire.
const { useOpsAction } = await import('../src/composables/useOpsAction');
const action = useOpsAction();
const runPromise = action.run(async () => 'guardado');
await settle([['o1', 'o2', 'o3', 'o4', 'o5']]);        // cierra el polling
// La escritura cae dentro de la ventana de agrupado: no lanza carga propia,
// espera a la agrupada. Hay que dejar que el temporizador de la ventana venza.
await waitForCoalesceWindow();
await settle([['o1', 'o2', 'o3', 'o4', 'o5', 'o6']]);  // la carga agrupada, con el alta
const saved = await runPromise;
check('la escritura termino bien', saved === 'guardado');
check('aviso de exito', action.notice.value !== null, action.notice.value ?? '');
check('el alta del usuario se ve', ordersOf() === 6, `ordenes=${ordersOf()}`);
check('nunca hubo dos cargas simultaneas', maxConcurrent === 1, `max=${maxConcurrent}`);

/* ------- 7. el agrupado evita la recarga completa por cada alta -------- */

console.log('\n7. Varias escrituras seguidas comparten una sola recarga');
const beforeBurst = calls;
// El polling sale y queda en el aire: es la situacion de un patio con altas
// seguidas, cada una con su propia recarga de las 17 tablas.
const pollBurst = store.reload();
const actions = [useOpsAction(), useOpsAction(), useOpsAction()];
const runs = [
  actions[0].run(async () => 'a1'),
  actions[1].run(async () => 'a2'),
  actions[2].run(async () => 'a3'),
];
await settle([['o1', 'o2', 'o3', 'o4', 'o5', 'o6']]);
await waitForCoalesceWindow();
// Una sola recarga agrupada debe servir a las tres escrituras, no tres.
await settle([['o1', 'o2', 'o3', 'o4', 'o5', 'o6', 'o7', 'o8', 'o9']], 1);
const settled = await Promise.all(runs);
check('las tres escrituras terminaron bien', settled.join(',') === 'a1,a2,a3', settled.join(','));
const burstLoads = calls - beforeBurst;
check(
  'tres escrituras costaron dos cargas (el polling + una agrupada), no cuatro',
  burstLoads === 2,
  `cargas=${burstLoads}`,
);
await pollBurst;

/* --- 8. Escrituras tras una recarga ya terminada comparten la ventana --- */
// El caso que fallaba: sin carga en vuelo, cada escritura disparaba su propia
// recarga completa. Con la ventana, la primera recarga (inmediata) la abre y
// las que llegan detras se agrupan en una sola.
console.log('\n8. Escrituras detras de una recarga terminada se agrupan');
while (pending.length > 0) await settle([['o1', 'o2', 'o3', 'o4', 'o5', 'o6']]);
// Deja que la ventana del bloque anterior expire, para partir en limpio.
await new Promise((resolve) => setTimeout(resolve, 1300));

const beforeLate = calls;
const first = store.reloadCoalesced({ freshAfter: true });
await settle([['o1']]);
await first;
const late2 = store.reloadCoalesced({ freshAfter: true });
const late3 = store.reloadCoalesced({ freshAfter: true });
const late4 = store.reloadCoalesced({ freshAfter: true });
await waitForCoalesceWindow();
await settle([['o1', 'o2', 'o3', 'o4']]);
await Promise.all([late2, late3, late4]);
const lateLoads = calls - beforeLate;
check(
  'cuatro escrituras seguidas costaron dos cargas (una inmediata + una agrupada)',
  lateLoads === 2,
  `cargas=${lateLoads}`,
);

console.log('\n9. La carga inicial se reintenta tras un fallo');
// Arranque en frio: con decenas de dispositivos entrando a la vez, las ultimas
// cargas de la cola expiran por `statement_timeout`. Sin datos en pantalla, el
// store debe volver a pedirla en vez de dejar el error en pantalla.
store.reset();
const beforeRetry = calls;
const cold = store.reload();
check('la carga inicial sale enseguida', calls === beforeRetry + 1, `calls=${calls - beforeRetry}`);
check('con esqueleto mientras no hay datos', store.isLoading, `isLoading=${store.isLoading}`);
const failedAt = Date.now();
await fail('canceling statement due to statement timeout');
// La espera aleatoria del reintento llega hasta 16 s: hay que darle ese margen.
await waitForRequest(20_000);
const elapsed = Date.now() - failedAt;
check('vuelve a pedir la carga tras el fallo', calls === beforeRetry + 2, `calls=${calls - beforeRetry}`);
check('el reintento espera de verdad', elapsed >= 900, `${elapsed} ms`);
check('solo hay una carga en vuelo', maxConcurrent === 1, `max=${maxConcurrent}`);
await settle([['o9', 'o10']]);
await cold;
check('el reintento trajo datos', ordersOf() === 2, `ordenes=${ordersOf()}`);
check('el error dejo de verse', store.loadError === null, store.loadError ?? '');
check('el esqueleto se apago', !store.isLoading, `isLoading=${store.isLoading}`);

console.log(`\ncargas totales: ${calls}, maximo simultaneas: ${maxConcurrent}`);
if (failures > 0) {
  console.log(`${failures} comprobaciones fallaron`);
  process.exit(1);
}
console.log('todas las comprobaciones pasaron');
