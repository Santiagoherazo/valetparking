/**
 * Preferencia de tema (claro / oscuro / sistema).
 *
 * - La preferencia se guarda en localStorage (`vp-theme`) y se aplica como
 *   `data-theme` en <html>; los colores salen de `styles/tokens.css`.
 * - `resolved` es el tema efectivo ('light' | 'dark'). Es un ref a proposito:
 *   las graficas (ECharts no lee variables CSS) dependen de el y se redibujan
 *   solas al cambiar de tema.
 * - El script inline de `index.html` aplica el tema antes de pintar para evitar
 *   el parpadeo; aqui se mantiene la misma clave y logica.
 */

import { ref, readonly } from 'vue';

export type ThemePreference = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'vp-theme';
const DEFAULT_PREFERENCE: ThemePreference = 'light';

/** Color de la barra de estado del telefono por tema (coincide con --bg). */
const BAR_COLOR: Record<ResolvedTheme, string> = { light: '#f1f2f5', dark: '#0f1217' };

const preference = ref<ThemePreference>(DEFAULT_PREFERENCE);
const resolved = ref<ResolvedTheme>('light');

let media: MediaQueryList | null = null;
let started = false;

function isPreference(value: unknown): value is ThemePreference {
  return value === 'light' || value === 'dark' || value === 'system';
}

function readStored(): ThemePreference {
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    return isPreference(raw) ? raw : DEFAULT_PREFERENCE;
  } catch {
    return DEFAULT_PREFERENCE;
  }
}

function resolve(pref: ThemePreference): ResolvedTheme {
  if (pref === 'system') return media?.matches ? 'dark' : 'light';
  return pref;
}

function apply(): void {
  const next = resolve(preference.value);
  resolved.value = next;
  const root = document.documentElement;
  root.dataset.theme = next;
  root.style.colorScheme = next;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', BAR_COLOR[next]);
}

/** Arranca el tema: llamar una vez antes de montar la app. */
export function initTheme(): void {
  if (started) return;
  started = true;
  media = window.matchMedia('(prefers-color-scheme: dark)');
  preference.value = readStored();
  apply();
  // Con "sistema" el cambio del SO se refleja al momento.
  media.addEventListener('change', () => {
    if (preference.value === 'system') apply();
  });
}

export function setThemePreference(next: ThemePreference): void {
  preference.value = next;
  try {
    localStorage.setItem(THEME_STORAGE_KEY, next);
  } catch {
    /* almacenamiento bloqueado: el tema vale solo para esta sesion */
  }
  apply();
}

/** Alterna entre claro y oscuro (atajo del boton de la barra superior). */
export function toggleTheme(): void {
  setThemePreference(resolved.value === 'dark' ? 'light' : 'dark');
}

export function useTheme() {
  return {
    preference: readonly(preference),
    resolved: readonly(resolved),
    setThemePreference,
    toggleTheme,
  };
}

/** Lectura reactiva para modulos que no son componentes (graficas). */
export function currentTheme(): ResolvedTheme {
  return resolved.value;
}
