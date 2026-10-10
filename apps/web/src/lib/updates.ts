/**
 * Deteccion de actualizaciones contra `app_releases`.
 *
 * La web y la app comparten la misma tabla de versiones: si se publica una
 * version mas nueva, la web ofrece recargar y Android ofrece descargar el APK.
 * El canal `web` lo publica el propio despliegue de Vercel.
 */

import { requireSupabase } from '@/lib/supabase';
import { APP_VERSION } from '@/version';

export type ReleasePlatform = 'web' | 'android' | 'ios';

export interface ReleaseInfo {
  platform: ReleasePlatform;
  version: string;
  buildNumber: number;
  minSupportedVersion: string | null;
  mandatory: boolean;
  downloadUrl: string | null;
  sizeBytes: number;
  releaseNotes: string | null;
  publishedAt: string;
}

/** Compara dos versiones `a.b.c` (o con sufijos numericos). */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((p) => Number.parseInt(p, 10) || 0);
  const pb = b.split('.').map((p) => Number.parseInt(p, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

export async function fetchLatestRelease(platform: ReleasePlatform): Promise<ReleaseInfo | null> {
  const { data, error } = await requireSupabase()
    .from('app_releases')
    .select(
      'platform, version, build_number, min_supported_version, mandatory, download_url, size_bytes, release_notes, published_at',
    )
    .eq('platform', platform)
    .eq('active', true)
    .order('published_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  return {
    platform: data.platform as ReleasePlatform,
    version: data.version as string,
    buildNumber: Number(data.build_number ?? 0),
    minSupportedVersion: (data.min_supported_version as string | null) ?? null,
    mandatory: Boolean(data.mandatory),
    downloadUrl: (data.download_url as string | null) ?? null,
    sizeBytes: Number(data.size_bytes ?? 0),
    releaseNotes: (data.release_notes as string | null) ?? null,
    publishedAt: data.published_at as string,
  };
}

export interface UpdateState {
  current: string;
  release: ReleaseInfo | null;
  available: boolean;
  mandatory: boolean;
  /** La version actual es menor que `min_supported_version`. */
  unsupported: boolean;
}

export async function checkForUpdate(
  platform: ReleasePlatform,
  currentVersion: string = APP_VERSION,
): Promise<UpdateState> {
  const release = await fetchLatestRelease(platform);
  const current = currentVersion;
  const available = release !== null && compareVersions(release.version, current) > 0;
  const unsupported =
    release?.minSupportedVersion != null &&
    compareVersions(current, release.minSupportedVersion) < 0;
  return {
    current,
    release,
    available,
    mandatory: Boolean(release?.mandatory) || unsupported,
    unsupported,
  };
}

/** Detecta si corremos dentro de la app nativa (Capacitor). */
export function isNativePlatform(): boolean {
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return Boolean(cap?.isNativePlatform?.());
}

export function isAndroid(): boolean {
  if (isNativePlatform()) {
    const cap = (window as unknown as { Capacitor?: { getPlatform?: () => string } }).Capacitor;
    return cap?.getPlatform?.() === 'android';
  }
  return /android/i.test(navigator.userAgent);
}

/**
 * Version nativa real del APK instalado.
 *
 * En la app nativa `APP_VERSION` es la del JS remoto (el ultimo desplegado de
 * la web), no la del APK instalado; por eso la comparacion de actualizaciones
 * hay que hacerla contra `App.getInfo()` de Capacitor. Devuelve `null` si no
 * corremos en nativo o si el plugin no esta disponible.
 */
export async function nativeAppVersion(): Promise<string | null> {
  if (!isNativePlatform()) return null;
  try {
    const { App } = await import('@capacitor/app');
    const info = await App.getInfo();
    return info.version || null;
  } catch {
    return null;
  }
}
