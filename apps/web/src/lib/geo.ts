/**
 * Utilidades de geolocalizacion para las geocercas de los parqueaderos.
 *
 * Todo se calcula en el cliente con el semiverseno: los parqueaderos son pocos
 * (unos por sede) y asi no hace falta nada en la base.
 */

export interface GeoPoint {
  latitude: number;
  longitude: number;
}

export interface Geofence extends GeoPoint {
  radiusM: number;
}

const EARTH_RADIUS_M = 6_371_000;

/** Distancia (metros) entre dos puntos por la formula del semiverseno. */
export function haversineMeters(a: GeoPoint, b: GeoPoint): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.latitude - a.latitude);
  const dLng = toRad(b.longitude - a.longitude);
  const lat1 = toRad(a.latitude);
  const lat2 = toRad(b.latitude);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** El punto esta dentro del radio de la geocerca? Devuelve tambien la distancia. */
export function withinGeofence(
  point: GeoPoint,
  fence: Geofence,
): { inside: boolean; distanceM: number } {
  const distanceM = haversineMeters(point, fence);
  return { inside: distanceM <= fence.radiusM, distanceM };
}

/** La geocerca mas cercana al punto (para saber en que parqueadero esta). */
export function nearestGeofence<T extends Geofence>(
  point: GeoPoint,
  fences: readonly T[],
): { fence: T; distanceM: number; inside: boolean } | null {
  let best: { fence: T; distanceM: number; inside: boolean } | null = null;
  for (const fence of fences) {
    const { inside, distanceM } = withinGeofence(point, fence);
    if (!best || distanceM < best.distanceM) best = { fence, distanceM, inside };
  }
  return best;
}
