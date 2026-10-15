/** Lo minimo para ubicar un turno en el reloj (sirve para DemoShift y ShiftRecord). */
export interface ShiftLike {
  startTime: string;
  endTime: string;
  isActive?: boolean;
}

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':');
  return Number(h) * 60 + Number(m);
}

/** Indica si el turno cubre la hora actual (soporta turnos que cruzan medianoche). */
export function isShiftActive(shift: ShiftLike, now: Date = new Date()): boolean {
  const start = toMinutes(shift.startTime);
  const end = toMinutes(shift.endTime);
  const minutes = now.getHours() * 60 + now.getMinutes();
  if (start === end) return true;
  return start < end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
}

/** El turno activo a la hora actual, si hay (los huecos entre turnos no tienen). */
export function activeShift<T extends ShiftLike>(shifts: T[], now: Date = new Date()): T | null {
  return shifts.find((shift) => shift.isActive !== false && isShiftActive(shift, now)) ?? null;
}

/**
 * Rango horario concreto del turno en la fecha de `now`. Si el turno cruza
 * medianoche (fin <= inicio, p.ej. 18:30–00:00) el fin cae al dia siguiente.
 */
export function shiftWindow(shift: ShiftLike, now: Date = new Date()): { from: Date; to: Date } {
  const [sh = 0, sm = 0] = shift.startTime.split(':').map(Number);
  const [eh = 0, em = 0] = shift.endTime.split(':').map(Number);
  const from = new Date(now);
  from.setHours(sh, sm, 0, 0);
  const to = new Date(now);
  to.setHours(eh, em, 0, 0);
  if (to <= from) to.setDate(to.getDate() + 1);
  return { from, to };
}
