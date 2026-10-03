import type { DemoShift } from '@/data/types';

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':');
  return Number(h) * 60 + Number(m);
}

/** Indica si el turno cubre la hora actual (soporta turnos que cruzan medianoche). */
export function isShiftActive(shift: DemoShift, now: Date = new Date()): boolean {
  if (!shift.isActive) return false;
  const minutes = now.getHours() * 60 + now.getMinutes();
  const start = toMinutes(shift.startTime);
  const end = toMinutes(shift.endTime);
  if (start === end) return true;
  if (start < end) return minutes >= start && minutes < end;
  return minutes >= start || minutes < end;
}

/** Turno activo a la hora actual, o null si ninguno cubre (brecha entre turnos). */
export function activeShift(shifts: DemoShift[], now: Date = new Date()): DemoShift | null {
  return shifts.filter((s) => s.isActive).find((s) => isShiftActive(s, now)) ?? null;
}
