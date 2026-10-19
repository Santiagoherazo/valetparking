/**
 * Paginacion simple para listas del panel.
 *
 * Parte una lista reactiva en trozos de `perPage` (por defecto 3, que es lo que
 * cabe comodo en la tarjeta del telefono) y expone la pagina actual, el total y
 * los movimientos. Si la lista encoge (por un cambio en vivo) la pagina se
 * recorta para no quedar en blanco.
 *
 * Con `top` se le pasa el contenedor de la lista: al cambiar de pagina la vista
 * vuelve a su inicio, para no quedar mirando el final de la lista anterior.
 */
import { computed, nextTick, ref, watch } from 'vue';

export interface PagerOptions {
  /**
   * Inicio de la lista: a donde vuelve la vista en cada cambio de pagina y cuyo
   * alto se reserva mientras se pagina.
   */
  top?: () => HTMLElement | null;
}

export function usePager<T>(
  source: { value: readonly T[] },
  perPage = 3,
  options: PagerOptions = {},
) {
  const page = ref(1);

  const pageCount = computed(() => Math.max(1, Math.ceil(source.value.length / perPage)));

  const paged = computed<T[]>(() => {
    const start = (page.value - 1) * perPage;
    return source.value.slice(start, start + perPage);
  });

  watch(pageCount, (count) => {
    if (page.value > count) page.value = count;
  });

  /** Si la lista cambia por otra razon (busqueda, datos en vivo), suelta el alto. */
  watch(source, () => {
    const el = options.top?.();
    if (el) el.style.minHeight = '';
  });

  /**
   * Deja el alto de la lista en el de la pagina que se esta viendo: si la pagina
   * nueva trae menos filas el documento no encoge, asi que el navegador si puede
   * subir al inicio de la lista (y el paginador no salta de sitio).
   */
  function holdHeight(): void {
    const el = options.top?.();
    if (!el) return;
    const seen = Number.parseFloat(el.style.minHeight || '0');
    const height = el.getBoundingClientRect().height;
    if (height > seen) el.style.minHeight = `${Math.ceil(height)}px`;
  }

  /** Sube la vista al inicio de la lista, ya con la pagina nueva pintada. */
  function revealTop(): void {
    const el = options.top?.();
    if (!el) return;
    void nextTick(() => el.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }

  function go(step: number): void {
    holdHeight();
    if (step > 0 && page.value < pageCount.value) page.value += 1;
    if (step < 0 && page.value > 1) page.value -= 1;
    revealTop();
  }

  function next(): void {
    go(1);
  }

  function prev(): void {
    go(-1);
  }

  return { page, pageCount, paged, next, prev };
}
