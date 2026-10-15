/**
 * Numeracion de ordenes sin red: un "cork" de numeros reservados.
 *
 * `orders.order_number` es unico y lo emite la base con `next_order_number()`
 * (contador diario atomico). Sin red no se puede llamar a la funcion, asi que
 * mientras hay conexion se reservan bloques (`reserve_order_numbers`) y se
 * guardan en el dispositivo. Cada orden nueva consume un numero de ese cork:
 * online u offline pasan por el mismo camino y no hay colisiones entre cajeros.
 *
 * Si el cork se agota estando sin red, la orden entra con un numero
 * provisional (unico) y se renumera a uno real al sincronizar (lo hace
 * `lib/offline/sync.ts` marcando `needsRenumber`).
 */

import { markOffline, markOnline, isNetworkFailure } from '@/lib/offline/connectivity';
import { kvGet, kvSet } from '@/lib/offline/db';
import { requireSupabase } from '@/lib/supabase';

const CORK_KEY = 'cork.v2';
const BATCH = 20;
const REFILL_AT = 5;

interface Cork {
  /** Fecha del dia (YYYY-MM-DD) a la que pertenecen los numeros. */
  day: string;
  numbers: string[];
}

let corkCache: Cork | null = null;

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

async function loadCork(): Promise<Cork | null> {
  if (!corkCache) corkCache = (await kvGet<Cork>(CORK_KEY)) ?? null;
  return corkCache;
}

/** Si el cork es de otro dia o quedo corto, se invalida. */
function corkUsable(cork: Cork | null): cork is Cork {
  return cork !== null && cork.day === today() && cork.numbers.length > 0;
}

/** Numero real del cork (o `null` si no hay y hay que reservar/provisional). */
export function takeOrderNumber(): string | null {
  if (!corkUsable(corkCache)) return null;
  const number = corkCache.numbers.shift() as string;
  // Guarda el avance sin esperar: la proxima reserva reescribe el cork igual.
  void kvSet(CORK_KEY, corkCache);
  return number;
}

/** Numero provisional unico para operar sin cork. */
export function provisionalOrderNumber(): string {
  const rand = crypto.randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase();
  return `ORD-PEN-${rand}`;
}

/**
 * Reserva un bloque de numeros nuevos para el dia, si hace falta.
 *
 * Se llama estando online (arranque, cada orden) y solo cuando el cork bajo
 * pasa el umbral. Con BATCH=20 y REFILL_AT=5, cada dispositivo mantiene entre
 * 5 y 20 numeros en reserva: suficiente para un corte de minutos entero.
 */
export async function ensureCork(): Promise<void> {
  try {
    const cork = await loadCork();
    if (!corkUsable(cork) || cork.numbers.length <= REFILL_AT) {
      const { data, error } = await requireSupabase().rpc('reserve_order_numbers', {
        batch: BATCH,
      });
      if (error) throw error as unknown;
      // Conserva los numeros que aun quedan del cork del dia y añade el bloque
      // nuevo: reemplazar el bloque entero tiraria numeros ya reservados y
      // dejaria huecos en la numeracion.
      const leftover = cork && cork.day === today() ? cork.numbers : [];
      const numbers = [...new Set([...leftover, ...((data as string[]) ?? [])])];
      const fresh: Cork = { day: today(), numbers };
      if (fresh.numbers.length > 0) {
        corkCache = fresh;
        void kvSet(CORK_KEY, fresh);
      }
      markOnline();
    } else {
      markOnline();
    }
  } catch (error) {
    // Sin red no se reserva; el cork guardado (si queda) sigue sirviendo y la
    // siguiente conexion rellena. No es un fallo de flujo: las ordenes se
    // numeran igual (provisional o cork).
    if (isNetworkFailure(error)) markOffline();
  }
}

/** Numero para una orden nueva: real del cork, o provisional si no hay. */
export interface NewOrderNumber {
  number: string;
  /** `true` si el numero es provisional y hay que renumeralo al sincronizar. */
  provisional: boolean;
}

export function orderNumberForNewOrder(): NewOrderNumber {
  const real = takeOrderNumber();
  return real ? { number: real, provisional: false } : { number: provisionalOrderNumber(), provisional: true };
}