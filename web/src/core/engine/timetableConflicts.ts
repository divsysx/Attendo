import {
  type DayOfWeek,
  RoomBooking,
  TimeGrid,
  dayOfWeekValue,
  dayShortName,
} from '../model';

export type ConflictKind = 'CLUBBED' | 'GENUINE';

export interface TimetableConflict {
  readonly dayOfWeek: DayOfWeek;
  readonly startHour: number;
  readonly endHour: number; // inclusive
  readonly kind: ConflictKind;
  readonly room: string | null;
  readonly faculty: string | null;
  readonly bookings: readonly RoomBooking[];
  readonly sections: readonly string[];
  readonly subjects: readonly string[];
  readonly repeated: readonly string[];
  readonly dayLabel: string;
  readonly slotLabel: string;
  readonly label: string;
}

function compareStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sameClassKey(b: RoomBooking): string {
  return JSON.stringify([b.dayOfWeek, b.room, b.subject, b.faculty, b.kind]);
}

function buildConflict(
  dayOfWeek: DayOfWeek,
  startHour: number,
  endHour: number,
  kind: ConflictKind,
  room: string | null,
  faculty: string | null,
  bookings: readonly RoomBooking[],
): TimetableConflict {
  const sections = Array.from(new Set(bookings.map((b) => b.section))).sort(compareStr);
  const subjects = Array.from(new Set(bookings.map((b) => b.subject))).sort(compareStr);
  const counts = new Map<string, number>();
  for (const b of bookings) {
    counts.set(b.section, (counts.get(b.section) ?? 0) + 1);
  }
  const repeated = Array.from(counts.entries())
    .filter(([, count]) => count > 1)
    .map(([section]) => section)
    .sort(compareStr);

  const dayLabel = dayShortName(dayOfWeek);
  const slotLabel =
    endHour === startHour
      ? TimeGrid.hourLabel(startHour)
      : `${TimeGrid.hourLabel(startHour)}–${TimeGrid.hourLabel(endHour + 1)}`;
  const what = room !== null ? `Room ${room}` : `Faculty ${faculty ?? ''}`;
  const repeatedPart = repeated.length > 0 ? ` — ${repeated.join(', ')} twice` : '';
  const label = `${dayLabel} ${slotLabel}, ${what}: ${subjects.join(' vs ')}${repeatedPart} (${sections.join(', ')})`;

  return {
    dayOfWeek,
    startHour,
    endHour,
    kind,
    room,
    faculty,
    bookings,
    sections,
    subjects,
    repeated,
    dayLabel,
    slotLabel,
    label,
  };
}

function bookingsEqual(a: readonly RoomBooking[], b: readonly RoomBooking[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!a[i]!.equals(b[i]!)) return false;
  }
  return true;
}

function conflictsIn(
  bookings: readonly RoomBooking[],
  isRoom: boolean,
  keyFn: (b: RoomBooking) => readonly string[],
): TimetableConflict[] {
  const byValue = new Map<string, RoomBooking[]>();
  for (const row of bookings) {
    for (const value of keyFn(row)) {
      const list = byValue.get(value);
      if (list) list.push(row);
      else byValue.set(value, [row]);
    }
  }

  const out: TimetableConflict[] = [];
  for (const [value, rows] of byValue.entries()) {
    const byCell = new Map<string, { day: DayOfWeek; hour: number; rows: RoomBooking[] }>();
    for (const row of rows) {
      for (const hour of row.occupiedHours) {
        const cellKey = `${row.dayOfWeek}|${hour}`;
        const existing = byCell.get(cellKey);
        if (existing) existing.rows.push(row);
        else byCell.set(cellKey, { day: row.dayOfWeek, hour, rows: [row] });
      }
    }

    const sortedCells = Array.from(byCell.values())
      .filter((cell) => cell.rows.length > 1)
      .sort((a, b) => dayOfWeekValue(a.day) - dayOfWeekValue(b.day) || a.hour - b.hour);

    for (const cell of sortedCells) {
      const covering = cell.rows.slice().sort((a, b) => compareStr(a.section, b.section));
      const oneClass = new Set(covering.map(sameClassKey)).size === 1;
      const onceEach = new Set(covering.map((b) => b.section)).size === covering.length;
      const kind: ConflictKind = oneClass && onceEach ? 'CLUBBED' : 'GENUINE';
      const room = isRoom ? value : null;
      const faculty = isRoom ? null : value;

      const prev = out[out.length - 1];
      if (
        prev !== undefined &&
        prev.dayOfWeek === cell.day &&
        prev.endHour === cell.hour - 1 &&
        prev.kind === kind &&
        prev.room === room &&
        prev.faculty === faculty &&
        bookingsEqual(prev.bookings, covering)
      ) {
        out[out.length - 1] = buildConflict(
          prev.dayOfWeek,
          prev.startHour,
          cell.hour,
          prev.kind,
          prev.room,
          prev.faculty,
          prev.bookings,
        );
      } else {
        out.push(buildConflict(cell.day, cell.hour, cell.hour, kind, room, faculty, covering));
      }
    }
  }

  return out;
}

export const TimetableConflicts = {
  facultyOf(booking: RoomBooking): string[] {
    if (booking.faculty === null) return [];
    return booking.faculty
      .split(/[/&]/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  },

  inUse(bookings: Iterable<RoomBooking>): TimetableConflict[] {
    const list = Array.from(bookings);
    const roomConflicts = conflictsIn(list, true, (row) => (row.room !== null ? [row.room] : []));
    const facultyConflicts = conflictsIn(list, false, TimetableConflicts.facultyOf).filter(
      (c) => new Set(c.bookings.map((b) => b.room)).size > 1,
    );
    return [...roomConflicts, ...facultyConflicts].sort(
      (a, b) =>
        dayOfWeekValue(a.dayOfWeek) - dayOfWeekValue(b.dayOfWeek) ||
        a.startHour - b.startHour ||
        compareStr(a.room ?? '', b.room ?? '') ||
        compareStr(a.faculty ?? '', b.faculty ?? ''),
    );
  },

  genuine(bookings: Iterable<RoomBooking>): TimetableConflict[] {
    return TimetableConflicts.inUse(bookings).filter((c) => c.kind === 'GENUINE');
  },
} as const;
