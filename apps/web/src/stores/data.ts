/**
 * Estado global de la demo: filtros activos, dataset y KPIs derivados.
 *
 * Todo lo que las vistas necesitan sale de aqui. Los KPIs se recalculan solo
 * cuando cambian los filtros, porque recorrer el dataset completo por cada
 * interaction cuesta lo suyo.
 */

import { computed, ref, shallowRef } from 'vue';
import { defineStore } from 'pinia';
import { loadDemoDataset, DEMO_SEED } from '@/data/dataset';
import { container } from '@/core/container';
import { fetchChangeMarker } from '@/data/change-marker';
import type { DemoBranch, DemoDataset } from '@/data/types';
import { buildIndex, createContext, type DateRange } from '@/lib/kpi-context';
import { computeKpis, type ComputedKpi } from '@/lib/kpi-engine';
import { describeError, isLiveMode } from '@/lib/supabase';
import { isNetworkFailure, markOffline, markOnline } from '@/lib/offline/connectivity';
import { clearUserData, hydrateSnapshot, persistSnapshot } from '@/lib/offline/cache';

/** Dataset vacio, usado mientras carga el modo live. */
function emptyDataset(): DemoDataset {
  return {
    roles: [],
    branches: [],
    users: [],
    customers: [],
    vehicles: [],
    services: [],
    serviceRates: [],
    coupons: [],
    spaces: [],
    orders: [],
    orderStatusHistory: [],
    payments: [],
    parkingOperations: [],
    assignments: [],
    inspections: [],
    damageClaims: [],
    ratings: [],
    shifts: [],
    tracking: [],
    modules: [],
  };
}

export type RangePresetId = 'today' | '7d' | '30d' | '90d' | 'custom';

export interface RangePreset {
  id: RangePresetId;
  label: string;
  /** Dias hacia atras desde hoy. `null` significa rango manual. */
  days: number | null;
}

/** Opciones de `useDataStore().reload()`. */
export interface ReloadOptions {
  /**
   * Encadena una carga nueva despues de la que este en vuelo, en vez de
   * engancharse a ella. Lo usan las escrituras: si el refresco automatico ya
   * salio antes de guardar, engancharse devolveria datos anteriores al cambio y
   * el usuario no veria su propia operacion.
   */
  freshAfter?: boolean;
}

export const RANGE_PRESETS: readonly RangePreset[] = [
  { id: 'today', label: 'Hoy', days: 1 },
  { id: '7d', label: '7 dias', days: 7 },
  { id: '30d', label: '30 dias', days: 30 },
  { id: '90d', label: '90 dias', days: 90 },
  { id: 'custom', label: 'Personalizado', days: null },
];

const DAY_MS = 86400000;

function startOfDay(d: Date): Date {
  const copy = new Date(d);
  copy.setHours(0, 0, 0, 0);
  return copy;
}

/** Rango [from, to) con `to` exclusivo, que es como se filtran las marcas. */
function rangeFromPreset(preset: RangePreset): DateRange {
  const now = new Date();
  if (preset.days === null) {
    return { from: startOfDay(now).toISOString(), to: now.toISOString() };
  }
  if (preset.days === 1) {
    return { from: startOfDay(now).toISOString(), to: now.toISOString() };
  }
  const from = startOfDay(now);
  from.setDate(from.getDate() - (preset.days - 1));
  return { from: from.toISOString(), to: now.toISOString() };
}

export const useDataStore = defineStore('data', () => {
  /* ------------------------------- Datos ------------------------------- */

  // shallowRef: el dataset no se muta, solo se reemplaza.
  const dataset = shallowRef<DemoDataset>(isLiveMode ? emptyDataset() : loadDemoDataset());
  const index = shallowRef(buildIndex(dataset.value));

  /** Origen activo y estado de carga (solo live hace peticiones). */
  const live = isLiveMode;
  /**
   * `true` mientras no hay datos utilizables: solo durante la carga inicial o
   * tras un error. Un refresco en segundo plano no lo activa, para no tapar la
   * pantalla con el esqueleto cada vez que el polling trae datos nuevos.
   */
  const isLoading = ref(isLiveMode);
  /** `true` mientras hay una recarga en vuelo con datos ya en pantalla. */
  const isRefreshing = ref(false);
  /** `true` una vez que la carga inicial termino (bien o mal). */
  const isReady = ref(!isLiveMode);
  const loadError = ref<string | null>(null);
  /**
   * Momento en que se guardo por ultima vez el snapshot local del dataset.
   * `0` mientras nunca se persistio uno. La UI puede decir "datos hasta las
   * 13:42" cuando la red cayo.
   */
  const cachedAt = ref(0);

  /* ------------------------------ Filtros ------------------------------ */

  const branchId = ref<string | null>(null);
  const presetId = ref<RangePresetId>('30d');
  const customFrom = ref<string>('');
  const customTo = ref<string>('');

  const branches = computed<DemoBranch[]>(() => dataset.value.branches);
  const activeBranch = computed<DemoBranch | null>(
    () => branches.value.find((b) => b.id === branchId.value) ?? null,
  );

  const range = computed<DateRange>(() => {
    if (presetId.value !== 'custom') {
      const preset = RANGE_PRESETS.find((p) => p.id === presetId.value) ?? RANGE_PRESETS[2]!;
      return rangeFromPreset(preset);
    }
    const to = customTo.value ? new Date(`${customTo.value}T23:59:59`) : new Date();
    const from = customFrom.value
      ? startOfDay(new Date(`${customFrom.value}T00:00:00`))
      : new Date(to.getTime() - 30 * DAY_MS);
    return { from: from.toISOString(), to: to.toISOString() };
  });

  const rangeDays = computed(() => {
    const ms = new Date(range.value.to).getTime() - new Date(range.value.from).getTime();
    return Math.max(1, Math.round(ms / DAY_MS));
  });

  const rangeLabel = computed(() => {
    const preset = RANGE_PRESETS.find((p) => p.id === presetId.value);
    if (preset && preset.id !== 'custom') return preset.label;
    return 'Personalizado';
  });

  /* ------------------------------- KPIs -------------------------------- */

  /**
   * Catalogo de KPIs, calculado solo cuando alguien lo mira.
   *
   * Antes se recalculaba en cada recarga y en cada cambio de sede o rango. Son
   * 112 KPIs sobre todo el dataset, y el polling los dispara cada 60 segundos
   * aunque el KEY, el BANCO o el VALET no tengan ni una pantalla de KPIs abierta.
   * Como `computed`, el trabajo sale unicamente al abrir el dashboard o el
   * catalogo, y Vue lo cachea mientras el dataset no cambie.
   */
  const kpis = computed<Record<string, ComputedKpi>>(() =>
    computeKpis(createContext(dataset.value, index.value, branchId.value, range.value)),
  );

  /* ------------------------------ Selectores ---------------------------- */

  function kpi(id: string): ComputedKpi | undefined {
    return kpis.value[id];
  }

  const kpiList = computed(() => Object.values(kpis.value));

  const totals = computed(() => {
    const ctx = createContext(dataset.value, index.value, branchId.value, range.value);
    return {
      orders: ctx.orders.length,
      completed: ctx.orders.filter((o) => o.status === 'COMPLETED').length,
      inProgress: ctx.orders.filter((o) => o.status === 'IN_PROGRESS' || o.status === 'PENDING')
        .length,
      spaces: ctx.spaces.length,
      occupied: ctx.spaces.filter((s) => s.status === 'OCCUPIED').length,
    };
  });

  /* -------------------------------- Acciones ---------------------------- */

  /** Carga en vuelo, para no disparar dos veces las 17 tablas a la vez. */
  let inFlight: Promise<void> | null = null;

  /**
   * Ultima huella de cambio vista de la base (`null` = sin linea base todavia).
   *
   * La mantiene `checkForChanges()`: el polling la compara para decidir si hay
   * que recargar. Una recarga por escritura la invalida (ver `reload`), para no
   * volver a recargar por un cambio que el propio usuario ya aplico.
   */
  let changeMarker: string | null = null;

  /**
   * Dice si el dataset remoto cambio desde la ultima vez que se miro.
   *
   * La primera llamada solo fija la linea base. No recarga nada: solo responde
   * `true` cuando detecta un cambio real, y deja la huella actualizada.
   */
  async function checkForChanges(): Promise<boolean> {
    if (!live) return false;
    const marker = await fetchChangeMarker();
    if (changeMarker === null) {
      changeMarker = marker;
      return false;
    }
    if (marker === changeMarker) return false;
    changeMarker = marker;
    return true;
  }

  /**
   * Ventana de agrupado para las recargas que siguen a una escritura.
   *
   * Meter 100 vehiculos seguidos son 100 recargas completas de 17 tablas: cada
   * alta esperaba a su propia recarga, asi que el trabajo se hacia en serie.
   * Con el agrupado, las escrituras que caen dentro de la misma ventana
   * comparten una sola recarga: los datos quedan como mucho `COALESCE_MS` viejo
   * y las escrituras dejan de esperar cada una a su turno.
   *
   * La ventana se abre con la primera escritura que no encuentra carga en vuelo
   * (esa se recarga de inmediato para no perder reactividad) y se reabre al
   * cerrar cada recarga agrupada, de modo que una rafaga sostenida no encadene
   * una recarga por escritura.
   */
  const COALESCE_MS = 1200;
  /** Inicio de la ventana de agrupado activa; `0` cuando esta cerrada. */
  let windowStartAt = 0;
  let trailing: ReturnType<typeof setTimeout> | null = null;
  /** Quienes esperan la recarga agrupada que se tiene que ejecutar al final. */
  let trailingWaiters: (() => void)[] = [];

  function flushTrailing(): void {
    if (!trailing) return;
    clearTimeout(trailing);
    trailing = null;
    const waiters = trailingWaiters;
    trailingWaiters = [];
    // La recarga agrupada abre la ventana siguiente: si la rafaga continua, las
    // proximas escrituras se suman a esa ventana en vez de recargar cada una.
    windowStartAt = Date.now();
    // `freshAfter` es obligatorio aqui: entre que se agrupo y ahora pudo salir
    // un refresco del polling. Sin el, esta recarga se engancharia a el y
    // devolveria datos anteriores al alta, que es justo lo que agrupaba para
    // evitarlo.
    void reload({ freshAfter: true }).then(() => {
      for (const done of waiters) done();
    });
  }

  /** Suma una escritura a la recarga agrupada que cierra la ventana activa. */
  function queueTrailing(): Promise<void> {
    return new Promise<void>((resolve) => {
      trailingWaiters.push(resolve);
      if (!trailing) {
        const delay = Math.max(0, windowStartAt + COALESCE_MS - Date.now());
        trailing = setTimeout(flushTrailing, delay);
      }
    });
  }

  /**
   * Ventana en la que el eco por Realtime de una escritura propia se ignora.
   *
   * La escritura ya recargo el dataset (`freshAfter`); sin este tope, su propio
   * evento dispararia una segunda recarga completa de 17 tablas justo detras.
   * Los cambios ajenos, que llegan con la misma via, no suelen caer en esa
   * ventana y se recargan al momento.
   */
  const OWN_CHANGE_GUARD_MS = 1_500;
  let lastFreshReloadAt = 0;

  /** Dice si el dataset acaba de recargarse por una escritura propia. */
  function ownChangeCovered(): boolean {
    return Date.now() - lastFreshReloadAt < OWN_CHANGE_GUARD_MS;
  }

  /**
   * Recarga asegurando que el propio cambio del que viene la llamada ya se ve.
   *
   * Las lecturas se enganchan a la carga en vuelo; las escrituras (`fresh`)
   * nunca se enganchan a una carga anterior a su cambio: o recargan de
   * inmediato (si no hay nada en vuelo) o se agrupan en la recarga que cierra
   * la ventana.
   */
  async function reloadCoalesced(options: ReloadOptions = {}): Promise<void> {
    const fresh = options.freshAfter === true;

    if (!fresh) {
      if (inFlight) return inFlight;
      return reload();
    }

    const now = Date.now();
    const withinWindow = windowStartAt !== 0 && now - windowStartAt < COALESCE_MS;

    // Sin carga en vuelo y fuera de ventana: se recarga ya y se abre la ventana.
    if (!inFlight && !withinWindow) {
      windowStartAt = now;
      await reload({ freshAfter: true });
      return;
    }

    // Con carga en vuelo (que pudo salir antes de esta escritura) o dentro de
    // la ventana: se encola una recarga posterior que ya incluye este cambio.
    if (!withinWindow) windowStartAt = now;
    await queueTrailing();
  }

  function selectBranch(id: string | null): void {
    branchId.value = id;
  }

  function selectPreset(id: RangePresetId): void {
    presetId.value = id;
    if (id === 'custom') {
      const now = new Date();
      customFrom.value = startOfDay(new Date(now.getTime() - 29 * DAY_MS))
        .toISOString()
        .slice(0, 10);
      customTo.value = now.toISOString().slice(0, 10);
    }
  }

  function setCustomRange(from: string, to: string): void {
    presetId.value = 'custom';
    customFrom.value = from;
    customTo.value = to;
  }

  function regenerate(seed: number = DEMO_SEED): void {
    if (live) return;
    dataset.value = loadDemoDataset(seed);
    index.value = buildIndex(dataset.value);
  }

  /**
   * Ventanas de espera entre intentos de la carga inicial.
   *
   * No es un backoff exponencial clasico: lo que hay que cortar es que 30
   * dispositivos fallen a la vez y se reintenten a la vez, otra vez pegados. Por
   * eso cada ventana es amplia y aleatoria: los reintentos se reparten en el
   * tiempo y la base los va atendiendo de uno en uno. Medido contra la instancia
   * real, con ventanas cortas (~2 s) solo 12 de 30 cargas llegaban.
   */
  const LOAD_RETRY_WINDOWS_MS = [15_000, 30_000, 60_000];
  /** Suelo de cada espera: ni reintentos inmediatos ni esperas nulas. */
  const LOAD_RETRY_MIN_MS = 1_000;

  function delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Recarga el dataset segun el origen activo (Supabase o semilla demo).
   *
   * `freshAfter` espera a la carga en vuelo y encadena otra detras. Lo necesitan
   * las escrituras: si el polling ya salio antes de guardar, engancharse a el
   * devolveria datos anteriores al cambio y el usuario no veria su propia
   * operacion.
   */
  async function reload(options: ReloadOptions = {}): Promise<void> {
    if (!live) {
      regenerate();
      return;
    }

    if (inFlight) {
      if (!options.freshAfter) return inFlight;
      await inFlight;
      // Otro caller pudo encadenar una recarga nueva mientras esperabamos
      // (dos acciones casi simultaneas): engancharse a la suya evita poner
      // dos cargas de todo el dataset en paralelo.
      if (inFlight) return inFlight;
    }

    // El esqueleto solo se muestra si aun no hay nada que pintar; si ya hay
    // datos en pantalla, la recarga se hace en silencio.
    const blocking = !isReady.value;
    if (blocking) isLoading.value = true;
    else isRefreshing.value = true;
    loadError.value = null;

    if (options.freshAfter) lastFreshReloadAt = Date.now();
    inFlight = (async () => {
      try {
        /**
         * Reintento del arranque en frio.
         *
         * Si 30 dispositivos entran a la vez, las ultimas cargas de la cola
         * expiran por `statement_timeout` aunque el trabajo sea poco. Se vuelve a
         * pedir dentro de una ventana amplia y aleatoria para que los30 no se
         * reintenten pegados, y el usuario no se quede con el error. Solo cuando
         * no hay nada en pantalla: un refresco en segundo plano se repite solo con
         * el siguiente sondeo o evento de Realtime. El primer intento sale tal
         * cual, sin esperas de mas.
         */
        let attempt = 0;
        for (;;) {
          attempt += 1;
          try {
            const next = await container.dataset.load();
            dataset.value = next;
            index.value = buildIndex(next);
            markOnline();
            // Copia local para operar sin red: se guarda en segundo plano y un
            // fallo de IndexedDB (cuota) no debe romper la carga.
            void persistSnapshot(next);
            break;
          } catch (error) {
            // Sin red la app no puede traer datos, pero tampoco debe quedarse
            // paralizada: hidrata el snapshot persistido y sigue operando con el
            // ultimo estado conocido. Solo si nunca hubo snapshot se muestra el
            // error (no hay nada que pintar).
            if (isNetworkFailure(error)) {
              markOffline();
              if (await hydrateSnapshot()) break;
              throw error;
            }
            const window = LOAD_RETRY_WINDOWS_MS[attempt - 1];
            if (!blocking || window === undefined) throw error;
            await delay(LOAD_RETRY_MIN_MS + Math.floor(Math.random() * window));
          }
        }
      } catch (error) {
        loadError.value = describeError(error);
      } finally {
        inFlight = null;
        isLoading.value = false;
        isRefreshing.value = false;
        isReady.value = true;
        // Una recarga disparada por una escritura ya incluye ese cambio: se
        // descarta la linea base para que el proximo sondeo no recargue otra vez
        // por un cambio propio que la pantalla ya refleja.
        if (options.freshAfter) changeMarker = null;
      }
    })();

    return inFlight;
  }

  const init = reload;

  /**
   * Devuelve el store a un estado limpio.
   *
   * Se invoca al cerrar sesion para que los datos del usuario anterior (ordenes,
   * pagos, clientes) no queden en memoria ni renderizados mientras se resuelve
   * la navegacion a /login.
   */
  function reset(): void {
    dataset.value = isLiveMode ? emptyDataset() : loadDemoDataset();
    index.value = buildIndex(dataset.value);
    branchId.value = null;
    presetId.value = '30d';
    customFrom.value = '';
    customTo.value = '';
    isLoading.value = false;
    isRefreshing.value = false;
    loadError.value = null;
    cachedAt.value = 0;
    // La cola, el snapshot y los numeros reservados pertenecen a la cuenta que
    // se va: el siguiente usuario no debe tropezarse con ellos.
    void clearUserData();
    // Un agrupado pendiente pertenece a la sesion anterior: no debe refrescar
    // datos cuando ya se esta cambiando de usuario.
    if (trailing) {
      clearTimeout(trailing);
      trailing = null;
    }
    trailingWaiters = [];
    windowStartAt = 0;
    // La huella pertenece a la sesion anterior: el proximo sondeo fija una nueva
    // sin disparar una recarga por datos que ya no estan en pantalla.
    changeMarker = null;
    // El siguiente login vuelve a empezar sin datos: el esqueleto tiene que
    // poder mostrarse de nuevo.
    isReady.value = false;
  }

  return {
    dataset,
    index,
    live,
    isLoading,
    isRefreshing,
    isReady,
    loadError,
    cachedAt,
    branches,
    activeBranch,
    branchId,
    presetId,
    customFrom,
    customTo,
    range,
    rangeDays,
    rangeLabel,
    kpis,
    kpiList,
    totals,
    kpi,
    selectBranch,
    selectPreset,
    setCustomRange,
    regenerate,
    reload,
    reloadCoalesced,
    checkForChanges,
    ownChangeCovered,
    init,
    reset,
  };
});