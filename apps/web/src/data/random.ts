/**
 * Generador pseudoaleatorio determinista.
 *
 * La demo debe verse igual en cada carga: se usa una semilla fija en lugar de
 * Math.random(). Las marcas de tiempo si se anclan a "ahora", asi el tablero
 * siempre muestra operacion vigente.
 */

export class Rng {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  /** mulberry32: rapido, sin estado global y con buena distribucion. */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Entero en [min, max] inclusive. */
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }

  /** Decimal en [min, max). */
  float(min: number, max: number): number {
    return min + this.next() * (max - min);
  }

  bool(probabilityTrue = 0.5): boolean {
    return this.next() < probabilityTrue;
  }

  pick<T>(items: readonly T[]): T {
    if (items.length === 0) throw new Error('Rng.pick: lista vacia');
    return items[Math.floor(this.next() * items.length)] as T;
  }

  /**
   * Eleccion ponderada. `weights` debe alinearse con `items`.
   *
   * Las entradas de peso nulo o negativo se saltan: elegirlas sesgaria la
   * distribucion, que es justo lo que se usa para recortar el pico de llegadas
   * a las horas que todia no ocurrieron.
   */
  weighted<T>(items: readonly T[], weights: readonly number[]): T {
    let total = 0;
    for (const w of weights) if (w > 0) total += w;
    if (total <= 0) throw new Error('Rng.weighted: la suma de pesos debe ser positiva');

    let roll = this.next() * total;
    for (let i = 0; i < items.length; i += 1) {
      const w = weights[i] ?? 0;
      if (w <= 0) continue;
      roll -= w;
      if (roll < 0) return items[i] as T;
    }

    // Respaldo por precision de coma flotante: ultimo peso positivo.
    for (let i = items.length - 1; i >= 0; i -= 1) {
      if ((weights[i] ?? 0) > 0) return items[i] as T;
    }
    throw new Error('Rng.weighted: no hay pesos positivos');
  }

  /** Toma `count` elementos distintos. */
  sample<T>(items: readonly T[], count: number): T[] {
    const pool = [...items];
    const out: T[] = [];
    const n = Math.min(count, pool.length);
    for (let i = 0; i < n; i += 1) {
      const idx = Math.floor(this.next() * pool.length);
      out.push(pool.splice(idx, 1)[0] as T);
    }
    return out;
  }

  /** Normal aproximada por suma de uniformes (Box-Muller). */
  gaussian(mean = 0, stdDev = 1): number {
    const u = Math.max(this.next(), 1e-9);
    const v = this.next();
    return mean + stdDev * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
}

/** Redondeo monetario a 2 decimales, igual que numeric(12,2) en Postgres. */
export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}
