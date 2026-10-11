/**
 * Reloj reactivo.
 *
 * Las duraciones ("permanencia") y los tiempos relativos ("hace 5 min") se
 * calculaban contra un `new Date()` capturado una sola vez al montar, asi que
 * se quedaban congelados hasta que otra cosa re-renderizara la vista. `useNow`
 * avanza cada `intervalMs` y se detiene al desmontar.
 */

import { onBeforeUnmount, onMounted, ref, type Ref } from 'vue';

export function useNow(intervalMs = 30_000): Ref<Date> {
  const now = ref(new Date());
  let timer: ReturnType<typeof setInterval> | undefined;

  onMounted(() => {
    timer = setInterval(() => {
      now.value = new Date();
    }, intervalMs);
  });

  onBeforeUnmount(() => {
    if (timer) clearInterval(timer);
  });

  return now;
}
