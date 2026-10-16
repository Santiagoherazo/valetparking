/**
 * Avisos flotantes (toasts) y respuesta haptica.
 *
 * Los banners dentro de la pagina quedaban fuera de pantalla despues de pulsar
 * un boton al final de una lista larga: el operador no sabia si la accion
 * habia salido bien. El toast aparece siempre sobre la barra inferior.
 */

import { reactive } from 'vue';

export type ToastKind = 'ok' | 'error' | 'info';

export interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
}

export const toasts = reactive<ToastItem[]>([]);
let seq = 0;

/** Vibracion corta segun el resultado; silenciosa si el dispositivo no la tiene. */
export function haptic(kind: 'tap' | 'success' | 'error' = 'tap'): void {
  try {
    const pattern = kind === 'tap' ? 8 : kind === 'success' ? [12, 40, 12] : [30, 60, 30];
    navigator.vibrate?.(pattern);
  } catch {
    /* sin vibracion */
  }
}

export function dismissToast(id: number): void {
  const index = toasts.findIndex((t) => t.id === id);
  if (index >= 0) toasts.splice(index, 1);
}

export function pushToast(kind: ToastKind, message: string, ms = kind === 'error' ? 6500 : 3200): void {
  if (!message) return;
  // Un mismo mensaje repetido no apila avisos.
  const dup = toasts.find((t) => t.message === message && t.kind === kind);
  if (dup) dismissToast(dup.id);
  const id = ++seq;
  toasts.push({ id, kind, message });
  if (toasts.length > 3) toasts.splice(0, toasts.length - 3);
  haptic(kind === 'ok' ? 'success' : kind === 'error' ? 'error' : 'tap');
  setTimeout(() => dismissToast(id), ms);
}
