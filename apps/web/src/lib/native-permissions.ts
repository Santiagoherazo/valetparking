/**
 * Permisos del sistema al abrir la app nativa (Capacitor / Android).
 *
 * Objetivo: que la app se comporte como una nativa y pida lo que necesita al
 * entrar (notificaciones y camara), en orden y de a uno, sin repetir el dialogo
 * en cada arranque. Cada permiso se pide UNA vez por instalacion; si el usuario
 * lo niega, la app explica como activarlo en Ajustes (Android ya no vuelve a
 * mostrar el dialogo tras dos negativas).
 *
 * La camara se pide con `getUserMedia`: el WebView de Capacitor traduce esa
 * solicitud al permiso CAMERA de Android (declarado en el AndroidManifest).
 */

import { isNativePlatform } from '@/lib/updates';
import { requestNativeNotificationPermission, type PushPermission } from '@/lib/notifications';

const ASKED_KEY = 'vp-native-permissions-asked';

export type CameraPermission = 'granted' | 'denied' | 'default' | 'unavailable';

interface Asked {
  notifications?: boolean;
  camera?: boolean;
}

function readAsked(): Asked {
  try {
    return JSON.parse(localStorage.getItem(ASKED_KEY) ?? '{}') as Asked;
  } catch {
    return {};
  }
}

function markAsked(key: keyof Asked): void {
  try {
    localStorage.setItem(ASKED_KEY, JSON.stringify({ ...readAsked(), [key]: true }));
  } catch {
    /* sin persistencia: se volvera a preguntar */
  }
}

/** Estado actual del permiso de camara, sin mostrar ningun dialogo. */
export async function cameraPermission(): Promise<CameraPermission> {
  if (!navigator.mediaDevices?.getUserMedia) return 'unavailable';
  try {
    const status = await navigator.permissions.query({ name: 'camera' as PermissionName });
    return status.state === 'prompt' ? 'default' : status.state;
  } catch {
    return 'default';
  }
}

/** Muestra el dialogo de camara si esta sin decidir. Libera la camara al acabar. */
export async function requestCameraPermission(): Promise<CameraPermission> {
  const current = await cameraPermission();
  if (current !== 'default') return current;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    stream.getTracks().forEach((track) => track.stop());
    return 'granted';
  } catch (cause) {
    const name = (cause as { name?: string })?.name ?? '';
    return name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : 'unavailable';
  }
}

export interface LaunchPermissionResult {
  notifications: PushPermission;
  camera: CameraPermission;
}

let launching: Promise<LaunchPermissionResult> | null = null;

/**
 * Pide al entrar los permisos que aun no se han pedido, en orden:
 * notificaciones y luego camara. Es idempotente (una sola ejecucion a la vez) y
 * no hace nada fuera de la app nativa: en el navegador el permiso lo pide un
 * gesto del usuario.
 */
export function requestLaunchPermissions(): Promise<LaunchPermissionResult> {
  if (!isNativePlatform()) {
    return Promise.resolve({ notifications: 'unsupported', camera: 'unavailable' });
  }
  launching ??= (async () => {
    const asked = readAsked();
    let notifications: PushPermission = 'default';
    let camera: CameraPermission = await cameraPermission();

    if (!asked.notifications) {
      notifications = await requestNativeNotificationPermission();
      markAsked('notifications');
    }
    if (!asked.camera) {
      camera = await requestCameraPermission();
      markAsked('camera');
    }
    return { notifications, camera };
  })().finally(() => {
    launching = null;
  });
  return launching;
}
