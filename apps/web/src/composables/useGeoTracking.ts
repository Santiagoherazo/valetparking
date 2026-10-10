/**
 * Seguimiento GPS del valet con geocercas.
 *
 * Mientras el valet tiene un traslado activo, se vigila su ubicacion y, cuando
 * cruza el radio de un parqueadero, se registra ENTER/EXIT en `tracking_events`
 * (lo que el banco ve como bitacora). Es "best-effort": ningun fallo de red o
 * de permiso debe interrumpir la operacion.
 */

import { onBeforeUnmount, ref } from 'vue';
import { recordTrackingEvent, type ParkingLotOption } from '@/core/operations';
import { haversineMeters, nearestGeofence, type GeoPoint } from '@/lib/geo';

export interface GeoTrackingContext {
  /** Orden en curso (la bitacora del banco se filtra por orden). */
  orderId: () => string | null;
  branchId: () => string | null;
  userId: () => string | null;
  lots: () => ParkingLotOption[];
}

/** No se evalua mas de una vez cada 10 s: el estado solo cambia al cruzar. */
const THROTTLE_MS = 10_000;

export function useGeoTracking(context: GeoTrackingContext) {
  const supported = typeof navigator !== 'undefined' && 'geolocation' in navigator;
  const active = ref(false);
  const error = ref<string | null>(null);
  /** Parqueadero en el que esta el valet ahora (null si esta fuera). */
  const insideLotId = ref<string | null>(null);
  const lastDistanceM = ref<number | null>(null);

  let watchId: number | null = null;
  let lastEvalAt = 0;
  let inside = false;

  function fencesWithCoords(): Array<ParkingLotOption & GeoPoint> {
    return context
      .lots()
      .filter(
        (lot): lot is ParkingLotOption & GeoPoint =>
          lot.isActive && lot.latitude != null && lot.longitude != null,
      );
  }

  async function logEvent(
    eventType: 'ENTER' | 'EXIT',
    parkingLotId: string,
    point: GeoPoint,
    accuracyM: number | null,
  ): Promise<void> {
    const lot = context.lots().find((l) => l.id === parkingLotId);
    const distanceM =
      lot?.latitude != null && lot?.longitude != null
        ? Math.round(
            haversineMeters(point, { latitude: lot.latitude, longitude: lot.longitude }),
          )
        : null;
    try {
      await recordTrackingEvent({
        orderId: context.orderId(),
        branchId: context.branchId(),
        userId: context.userId(),
        parkingLotId,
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
    const nearest = nearestGeofence(point, fencesWithCoords());
    if (!nearest) return;
    lastDistanceM.value = Math.round(nearest.distanceM);
    const accuracyM = Number.isFinite(position.coords.accuracy)
      ? position.coords.accuracy
      : null;

    if (nearest.inside) {
      if (!inside || insideLotId.value !== nearest.fence.id) {
        if (inside && insideLotId.value) {
          void logEvent('EXIT', insideLotId.value, point, accuracyM);
        }
        inside = true;
        insideLotId.value = nearest.fence.id;
        void logEvent('ENTER', nearest.fence.id, point, accuracyM);
      }
    } else if (inside && insideLotId.value) {
      const exited = insideLotId.value;
      inside = false;
      insideLotId.value = null;
      void logEvent('EXIT', exited, point, accuracyM);
    }
  }

  function onError(err: GeolocationPositionError): void {
    error.value =
      err.code === err.PERMISSION_DENIED
        ? 'Permiso de ubicación denegado.'
        : 'No se pudo obtener la ubicación.';
  }

  function start(): void {
    if (!supported || active.value) return;
    if (fencesWithCoords().length === 0) return;
    active.value = true;
    error.value = null;
    lastEvalAt = 0;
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
    inside = false;
    insideLotId.value = null;
  }

  onBeforeUnmount(stop);

  return { supported, active, error, insideLotId, lastDistanceM, start, stop };
}
