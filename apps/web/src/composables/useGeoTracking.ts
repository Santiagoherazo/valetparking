/**
 * Seguimiento GPS del valet con geocercas.
 *
 * Mientras el valet tiene un trabajo activo, se vigila su ubicacion y, cuando
 * cruza el radio de un parqueadero o de una estacion (punto de referencia de la
 * ruta), se registra ENTER/EXIT en `tracking_events` (lo que el banco ve como
 * bitacora). Asi la bitacora se actualiza sola: aunque el valet no marque
 * "iniciar ruta", al salir del parqueadero y al pasar por cada punto de
 * referencia el BANCO lo ve sin intervencion. Es "best-effort": ningun fallo de
 * red o de permiso debe interrumpir la operacion.
 */

import { onBeforeUnmount, ref } from 'vue';
import {
  recordTrackingEvent,
  type ParkingLotOption,
  type StationOption,
} from '@/core/operations';
import { haversineMeters, nearestGeofence, withinGeofence, type GeoPoint } from '@/lib/geo';

export interface GeoTrackingContext {
  /** Orden en curso (la bitacora del banco se filtra por orden). */
  orderId: () => string | null;
  branchId: () => string | null;
  userId: () => string | null;
  lots: () => ParkingLotOption[];
  stations: () => StationOption[];
}

/** No se evalua mas de una vez cada 10 s: el estado solo cambia al cruzar. */
const THROTTLE_MS = 10_000;

interface Fence extends GeoPoint {
  id: string;
  kind: 'lot' | 'station';
  radiusM: number;
}

/**
 * Un punto de referencia (parqueadero o estacion) con la distancia real del
 * valet y si esta dentro de su geocerca. Es lo que la interfaz usa para decir
 * "donde estas" dentro de los puntos de la aplicacion.
 */
export interface GeoPlace {
  id: string;
  kind: 'lot' | 'station';
  distanceM: number;
  inside: boolean;
}

export function useGeoTracking(context: GeoTrackingContext) {
  const supported = typeof navigator !== 'undefined' && 'geolocation' in navigator;
  const active = ref(false);
  const error = ref<string | null>(null);
  /** Parqueadero en el que esta el valet ahora (null si esta fuera). */
  const insideLotId = ref<string | null>(null);
  const lastDistanceM = ref<number | null>(null);
  /**
   * Todos los puntos de referencia con la distancia del valet y si esta
   * dentro. Se recalcula con cada lectura de GPS (cada 10 s como maximo).
   */
  const places = ref<GeoPlace[]>([]);

  let watchId: number | null = null;
  let lastEvalAt = 0;
  /** Geocercas (parqueadero o punto) en las que esta el valet ahora. */
  let insideFences = new Map<string, Fence>();

  function lotFences(): Fence[] {
    return context
      .lots()
      .filter(
        (lot): lot is ParkingLotOption & GeoPoint =>
          lot.isActive && lot.latitude != null && lot.longitude != null,
      )
      .map((lot) => ({
        id: lot.id,
        kind: 'lot' as const,
        radiusM: lot.radiusM,
        latitude: lot.latitude,
        longitude: lot.longitude,
      }));
  }

  function stationFences(): Fence[] {
    return context
      .stations()
      .filter(
        (station): station is StationOption & GeoPoint =>
          station.isActive && station.latitude != null && station.longitude != null,
      )
      .map((station) => ({
        id: station.id,
        kind: 'station' as const,
        radiusM: station.radiusM,
        latitude: station.latitude,
        longitude: station.longitude,
      }));
  }

  async function logEvent(
    eventType: 'ENTER' | 'EXIT',
    fence: Fence,
    point: GeoPoint,
    accuracyM: number | null,
  ): Promise<void> {
    // La bitacora cuelga de la orden: sin trabajo en curso solo se muestra la
    // posicion en pantalla, no se escribe el evento.
    if (!context.orderId()) return;
    const distanceM = Math.round(haversineMeters(point, fence));
    try {
      await recordTrackingEvent({
        orderId: context.orderId(),
        branchId: context.branchId(),
        userId: context.userId(),
        parkingLotId: fence.kind === 'lot' ? fence.id : null,
        stationId: fence.kind === 'station' ? fence.id : null,
        eventType,
        latitude: point.latitude,
        longitude: point.longitude,
        accuracyM,
        distanceM,
      });
    } catch {
      // Best-effort: la bitacora no debe romper la operacion del valet.
    }
  }

  function onPosition(position: GeolocationPosition): void {
    const now = Date.now();
    if (now - lastEvalAt < THROTTLE_MS) return;
    lastEvalAt = now;

    const point: GeoPoint = {
      latitude: position.coords.latitude,
      longitude: position.coords.longitude,
    };
    const accuracyM = Number.isFinite(position.coords.accuracy)
      ? position.coords.accuracy
      : null;

    // Geocercas activas ahora (parqueaderos + puntos de referencia), con la
    // distancia de cada una para poder decir "donde estas" en la interfaz.
    const nextInside = new Map<string, Fence>();
    const nextPlaces: GeoPlace[] = [];
    for (const fence of [...lotFences(), ...stationFences()]) {
      const { inside, distanceM } = withinGeofence(point, fence);
      const distance = Math.round(distanceM);
      nextPlaces.push({ id: fence.id, kind: fence.kind, distanceM: distance, inside });
      if (inside) nextInside.set(fence.id, fence);
    }
    nextPlaces.sort((a, b) => a.distanceM - b.distanceM);
    places.value = nextPlaces;

    // Distancia al parqueadero mas cercano (solo para la pista de UI).
    const nearestLot = nearestGeofence(point, lotFences());
    lastDistanceM.value = nearestLot ? Math.round(nearestLot.distanceM) : null;

    // Salidas: estaba dentro y ya no.
    for (const [id, fence] of insideFences) {
      if (!nextInside.has(id)) void logEvent('EXIT', fence, point, accuracyM);
    }
    // Entradas: no estaba y ahora si.
    for (const [id, fence] of nextInside) {
      if (!insideFences.has(id)) void logEvent('ENTER', fence, point, accuracyM);
    }
    insideFences = nextInside;

    const insideLot = [...nextInside.values()].find((fence) => fence.kind === 'lot');
    insideLotId.value = insideLot?.id ?? null;
  }

  function onError(err: GeolocationPositionError): void {
    error.value =
      err.code === err.PERMISSION_DENIED
        ? 'Permiso de ubicación denegado.'
        : 'No se pudo obtener la ubicación.';
  }

  function start(): void {
    if (!supported || active.value) return;
    if (lotFences().length + stationFences().length === 0) return;
    active.value = true;
    error.value = null;
    lastEvalAt = 0;
    insideFences = new Map();
    places.value = [];
    watchId = navigator.geolocation.watchPosition(onPosition, onError, {
      enableHighAccuracy: true,
      maximumAge: 15_000,
      timeout: 20_000,
    });
  }

  function stop(): void {
    if (watchId != null) {
      navigator.geolocation.clearWatch(watchId);
      watchId = null;
    }
    active.value = false;
    insideFences = new Map();
    insideLotId.value = null;
    places.value = [];
  }

  onBeforeUnmount(stop);

  return { supported, active, error, insideLotId, lastDistanceM, places, start, stop };
}
