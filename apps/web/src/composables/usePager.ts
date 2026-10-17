/**
 * Paginacion simple para listas del panel.
 *
 * Parte una lista reactiva en trozos de `perPage` (por defecto 3, que es lo que
 * cabe comodo en la tarjeta del telefono) y expone la pagina actual, el total y
 * los movimientos. Si la lista encoge (por un cambio en vivo) la pagina se
 * recorta para no quedar en blanco.
 */
import { computed, ref, watch } from 'vue';

export function usePager<T>(source: { value: readonly T[] }, perPage = 3) {
  const page = ref(1);

  const pageCount = computed(() => Math.max(1, Math.ceil(source.value.length / perPage)));

  const paged = computed<T[]>(() => {
    const start = (page.value - 1) * perPage;
    return source.value.slice(start, start + perPage);
  });

  watch(pageCount, (count) => {
    if (page.value > count) page.value = count;
  });

  function next(): void {
    if (page.value < pageCount.value) page.value += 1;
  }

  function prev(): void {
    if (page.value > 1) page.value -= 1;
  }

  return { page, pageCount, paged, next, prev };
}
