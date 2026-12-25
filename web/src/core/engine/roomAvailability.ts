import {
  type DayOfWeek,
  type LocalDateTimeParts,
  RoomBooking,
  TimeGrid,
  dayOfWeekOf,
  dayOfWeekValue,
  nextDayOfWeek,
} from '../model';

export interface SlotQuery {
  readonly dayOfWeek: DayOfWeek;
  readonly startHour: number;
}

export function createSlotQuery(dayOfWeek: DayOfWeek, startHour: number): SlotQuery {
  if (!TimeGrid.isValidStartHour(startHour)) {
    throw new Error(
      `${startHour} is outside the ${TimeGrid.FIRST_START_HOUR}-${TimeGrid.LAST_END_HOUR} grid`,
    );
  }
  return { dayOfWeek, startHour };
}

export interface BookingGroup {
  readonly booking: RoomBooking;
  readonly sections: readonly string[];
  readonly isShared: boolean;
  readonly sectionsLabel: string;
  readonly subtitle: string;
}

export interface RoomStatus {
  readonly room: string;
  readonly queriedFrom: number;
  readonly isFree: boolean;
  readonly bookings: readonly RoomBooking[];
  readonly freeUntilHour: number | null;
  readonly busyUntilHour: number | null;
  readonly freeHours: number;
  readonly busyHours: number;
  readonly groups: readonly BookingGroup[];
  readonly summary: string;
}

export interface FreeRun {
  readonly startHour: number;
  readonly endHour: number;
  readonly hours: number;
  readonly label: string;
}

export interface RoomWeek {
  readonly room: string;
  readonly freeByDay: ReadonlyMap<DayOfWeek, readonly FreeRun[]>;
  readonly bookingsByDay: ReadonlyMap<DayOfWeek, readonly RoomBooking[]>;
  readonly totalFreeHours: number;
  readonly isNeverBooked: boolean;
}

const MONDAY_TO_FRIDAY: readonly DayOfWeek[] = [
  'MONDAY',
  'TUESDAY',
  'WEDNESDAY',
  'THURSDAY',
  'FRIDAY',
];

const MONDAY_TO_SATURDAY: readonly DayOfWeek[] = [...MONDAY_TO_FRIDAY, 'SATURDAY'];

function compareStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function parseIntStrict(value: string | null): number | null {
  if (value === null || !/^-?\d+$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : null;
}

export function compareRoomOrder(a: string | null, b: string | null): number {
  const na = parseIntStrict(a);
  const nb = parseIntStrict(b);
  if (na !== null && nb !== null) return na - nb;
  if (na !== null) return -1;
  if (nb !== null) return 1;
  if (a === null) return b === null ? 0 : 1;
  if (b === null) return -1;
  return compareStr(a, b);
}

function occupiedHoursOf(bookings: readonly RoomBooking[]): Set<number> {
  const set = new Set<number>();
  for (const b of bookings) {
    for (let h = b.startHour; h < b.endHour; h++) set.add(h);
  }
  return set;
}

function freeRunsFrom(occupied: ReadonlySet<number>): FreeRun[] {
  const runs: FreeRun[] = [];
  let runStart: number | null = null;
  for (let hour = TimeGrid.FIRST_START_HOUR; hour <= TimeGrid.LAST_START_HOUR; hour++) {
    if (occupied.has(hour)) {
      if (runStart !== null) {
        const hours = hour - runStart;
        runs.push({
          startHour: runStart,
          endHour: hour,
          hours,
          label: TimeGrid.rangeLabel(runStart, hours),
        });
        runStart = null;
      }
    } else if (runStart === null) {
      runStart = hour;
    }
  }
  if (runStart !== null) {
    const hours = TimeGrid.LAST_END_HOUR - runStart;
    runs.push({
      startHour: runStart,
      endHour: TimeGrid.LAST_END_HOUR,
      hours,
      label: TimeGrid.rangeLabel(runStart, hours),
    });
  }
  return runs;
}

function statusOf(room: string, dayBookings: readonly RoomBooking[], hour: number): RoomStatus {
  const covering = dayBookings
    .filter((b) => b.occupiesHour(hour))
    .sort((a, b) => compareStr(a.section, b.section));
  const occupied = occupiedHoursOf(dayBookings);
  const isFree = covering.length === 0;
  let end = hour;
  while (end < TimeGrid.LAST_END_HOUR && occupied.has(end) !== isFree) {
    end++;
  }
  const freeUntilHour = isFree ? end : null;
  const busyUntilHour = isFree ? null : end;
  const freeHours = isFree && freeUntilHour !== null ? freeUntilHour - hour : 0;
  const busyHours = !isFree && busyUntilHour !== null ? busyUntilHour - hour : 0;

  let summary: string;
  if (isFree && freeUntilHour === TimeGrid.LAST_END_HOUR && hour === TimeGrid.FIRST_START_HOUR) {
    summary = 'Free all day';
  } else if (isFree && freeUntilHour === TimeGrid.LAST_END_HOUR) {
    summary = 'Free for the rest of the day';
  } else if (isFree && freeUntilHour !== null) {
    summary = `Free until ${TimeGrid.hourLabel(freeUntilHour)}`;
  } else if (busyUntilHour === TimeGrid.LAST_END_HOUR) {
    summary = 'Busy for the rest of the day';
  } else {
    summary = `Busy until ${TimeGrid.hourLabel(busyUntilHour!)}`;
  }

  return {
    room,
    queriedFrom: hour,
    isFree,
    bookings: covering,
    freeUntilHour,
    busyUntilHour,
    freeHours,
    busyHours,
    groups: RoomAvailability.groupBookings(covering),
    summary,
  };
}

export const RoomAvailability = {
  ROOM_ORDER: compareRoomOrder,

  daysInUse(bookings: Iterable<RoomBooking>): DayOfWeek[] {
    const set = new Set<DayOfWeek>();
    for (const b of bookings) set.add(b.dayOfWeek);
    return Array.from(set).sort((a, b) => dayOfWeekValue(a) - dayOfWeekValue(b));
  },

  rooms(bookings: Iterable<RoomBooking>): string[] {
    const set = new Set<string>();
    for (const b of bookings) {
      if (b.room !== null) set.add(b.room);
    }
    return Array.from(set).sort(compareRoomOrder);
  },

  bookingsAt(bookings: Iterable<RoomBooking>, query: SlotQuery): RoomBooking[] {
    return Array.from(bookings)
      .filter(
        (b) => b.occupiesARoom && b.dayOfWeek === query.dayOfWeek && b.occupiesHour(query.startHour),
      )
      .sort(
        (a, b) =>
          compareRoomOrder(a.room, b.room) ||
          compareStr(a.section, b.section) ||
          a.startHour - b.startHour,
      );
  },

  groupBookings(bookings: Iterable<RoomBooking>): BookingGroup[] {
    const map = new Map<string, RoomBooking[]>();
    for (const b of bookings) {
      const key = JSON.stringify([
        b.dayOfWeek,
        b.startHour,
        b.units,
        b.room,
        b.subject,
        b.faculty,
        b.kind,
        b.batch,
      ]);
      const list = map.get(key);
      if (list) list.push(b);
      else map.set(key, [b]);
    }
    const groups: BookingGroup[] = [];
    for (const rows of map.values()) {
      const first = rows[0]!;
      const sections = Array.from(new Set(rows.map((r) => r.section))).sort(compareStr);
      const sectionsLabel = sections.filter((s) => s.trim().length > 0).join(', ');
      const subtitleParts = [
        ...(sectionsLabel.length > 0 ? [sectionsLabel] : []),
        ...(first.faculty !== null ? [first.faculty] : []),
      ];
      groups.push({
        booking: first,
        sections,
        isShared: sections.length > 1,
        sectionsLabel,
        subtitle: subtitleParts.join(' · '),
      });
    }
    return groups.sort(
      (a, b) =>
        compareRoomOrder(a.booking.room, b.booking.room) ||
        a.booking.startHour - b.booking.startHour ||
        compareStr(a.booking.subject, b.booking.subject) ||
        compareStr(a.sectionsLabel, b.sectionsLabel),
    );
  },

  groupsAt(bookings: Iterable<RoomBooking>, query: SlotQuery): BookingGroup[] {
    return RoomAvailability.groupBookings(RoomAvailability.bookingsAt(bookings, query));
  },

  statusesAt(
    bookings: Iterable<RoomBooking>,
    query: SlotQuery,
    allRooms?: readonly string[],
  ): RoomStatus[] {
    const list = Array.from(bookings);
    const rooms = allRooms ?? RoomAvailability.rooms(list);
    const byRoom = new Map<string, RoomBooking[]>();
    for (const b of list) {
      if (!b.occupiesARoom || b.dayOfWeek !== query.dayOfWeek || b.room === null) continue;
      const arr = byRoom.get(b.room);
      if (arr) arr.push(b);
      else byRoom.set(b.room, [b]);
    }
    return rooms
      .map((room) => statusOf(room, byRoom.get(room) ?? [], query.startHour))
      .sort(
        (a, b) =>
          (a.isFree === b.isFree ? 0 : a.isFree ? -1 : 1) || compareRoomOrder(a.room, b.room),
      );
  },

  freeRoomsAt(
    bookings: Iterable<RoomBooking>,
    query: SlotQuery,
    allRooms?: readonly string[],
  ): RoomStatus[] {
    return RoomAvailability.statusesAt(bookings, query, allRooms)
      .filter((s) => s.isFree)
      .sort((a, b) => b.freeHours - a.freeHours || compareRoomOrder(a.room, b.room));
  },

  busyRoomsAt(
    bookings: Iterable<RoomBooking>,
    query: SlotQuery,
    allRooms?: readonly string[],
  ): RoomStatus[] {
    return RoomAvailability.statusesAt(bookings, query, allRooms).filter((s) => !s.isFree);
  },

  statusAt(bookings: Iterable<RoomBooking>, room: string, query: SlotQuery): RoomStatus {
    const dayBookings = Array.from(bookings).filter(
      (b) => b.dayOfWeek === query.dayOfWeek && b.room === room,
    );
    return statusOf(room, dayBookings, query.startHour);
  },

  freeRuns(bookings: Iterable<RoomBooking>, room: string, day: DayOfWeek): FreeRun[] {
    const filtered = Array.from(bookings).filter((b) => b.room === room && b.dayOfWeek === day);
    return freeRunsFrom(occupiedHoursOf(filtered));
  },

  weekdaysFor(bookings: Iterable<RoomBooking>): readonly DayOfWeek[] {
    for (const b of bookings) {
      if (b.dayOfWeek === 'SATURDAY') return MONDAY_TO_SATURDAY;
    }
    return MONDAY_TO_FRIDAY;
  },

  weekFor(
    bookings: Iterable<RoomBooking>,
    room: string,
    days?: readonly DayOfWeek[],
  ): RoomWeek {
    const list = Array.from(bookings);
    const activeDays = days ?? RoomAvailability.weekdaysFor(list);
    const byDay = new Map<DayOfWeek, RoomBooking[]>();
    for (const b of list) {
      if (b.room !== room) continue;
      const arr = byDay.get(b.dayOfWeek);
      if (arr) arr.push(b);
      else byDay.set(b.dayOfWeek, [b]);
    }
    const freeByDay = new Map<DayOfWeek, FreeRun[]>();
    const bookingsByDay = new Map<DayOfWeek, RoomBooking[]>();
    let totalFreeHours = 0;
    let isNeverBooked = true;

    for (const day of activeDays) {
      const dayBookings = (byDay.get(day) ?? []).slice().sort((a, b) => a.startHour - b.startHour);
      if (dayBookings.length > 0) isNeverBooked = false;
      const runs = freeRunsFrom(occupiedHoursOf(dayBookings));
      for (const r of runs) totalFreeHours += r.hours;
      freeByDay.set(day, runs);
      bookingsByDay.set(day, dayBookings);
    }

    return {
      room,
      freeByDay,
      bookingsByDay,
      totalFreeHours,
      isNeverBooked,
    };
  },

  allWeeks(bookings: Iterable<RoomBooking>, days?: readonly DayOfWeek[]): RoomWeek[] {
    const list = Array.from(bookings);
    const activeDays = days ?? RoomAvailability.weekdaysFor(list);
    return RoomAvailability.rooms(list).map((room) =>
      RoomAvailability.weekFor(list, room, activeDays),
    );
  },

  slotAt(dateTime: LocalDateTimeParts): SlotQuery | null {
    const day = dayOfWeekOf(dateTime.date);
    if (day === 'SUNDAY') return null;
    if (!TimeGrid.isValidStartHour(dateTime.hour)) return null;
    return createSlotQuery(day, dateTime.hour);
  },

  nextSlot(
    dateTime: LocalDateTimeParts,
    days: readonly DayOfWeek[] = MONDAY_TO_SATURDAY,
  ): SlotQuery {
    const current = RoomAvailability.slotAt(dateTime);
    if (current !== null && days.includes(current.dayOfWeek)) return current;
    const todayDow = dayOfWeekOf(dateTime.date);
    if (days.includes(todayDow) && dateTime.hour < TimeGrid.FIRST_START_HOUR) {
      return createSlotQuery(todayDow, TimeGrid.FIRST_START_HOUR);
    }
    let day = todayDow;
    for (let i = 0; i < 7; i++) {
      day = nextDayOfWeek(day, 1);
      if (days.includes(day)) return createSlotQuery(day, TimeGrid.FIRST_START_HOUR);
    }
    return createSlotQuery('MONDAY', TimeGrid.FIRST_START_HOUR);
  },

  sections(bookings: Iterable<RoomBooking>): string[] {
    const set = new Set<string>();
    for (const b of bookings) set.add(b.section);
    return Array.from(set).sort(compareStr);
  },

  forSection(bookings: Iterable<RoomBooking>, section: string): RoomBooking[] {
    return Array.from(bookings)
      .filter((b) => b.section === section)
      .sort((a, b) => dayOfWeekValue(a.dayOfWeek) - dayOfWeekValue(b.dayOfWeek) || a.startHour - b.startHour);
  },
} as const;
