const FIRST_START_HOUR = 8;
const LAST_END_HOUR = 18;
const MAX_UNITS_PER_SESSION = LAST_END_HOUR - FIRST_START_HOUR;

export const TimeGrid = {
  FIRST_START_HOUR,
  LAST_START_HOUR: LAST_END_HOUR - 1,
  LAST_END_HOUR,
  MAX_UNITS_PER_SESSION,
  startHours: Array.from({ length: MAX_UNITS_PER_SESSION }, (_, i) => FIRST_START_HOUR + i) as readonly number[],

  isValidStartHour(hour: number): boolean {
    return Number.isInteger(hour) && hour >= FIRST_START_HOUR && hour < LAST_END_HOUR;
  },

  fits(startHour: number, units: number): boolean {
    return (
      TimeGrid.isValidStartHour(startHour) &&
      Number.isInteger(units) &&
      units >= 1 &&
      startHour + units <= TimeGrid.LAST_END_HOUR
    );
  },

  validStartHours(units: number): number[] {
    return TimeGrid.startHours.filter((h) => TimeGrid.fits(h, units));
  },

  hourLabel(hour24: number): string {
    return `${clock12(hour24)} ${meridiem(hour24)}`;
  },

  slotLabel(startHour: number): string {
    return TimeGrid.rangeLabel(startHour, 1);
  },

  rangeLabel(startHour: number, units: number): string {
    if (!Number.isInteger(units) || units < 1) {
      throw new Error(`units must be >= 1, was ${units}`);
    }
    const endHour = startHour + units;
    const startMeridiem = meridiem(startHour);
    const endMeridiem = meridiem(endHour);
    if (startMeridiem === endMeridiem) {
      return `${clock12(startHour)}–${clock12(endHour)} ${endMeridiem}`;
    }
    return `${clock12(startHour)} ${startMeridiem}–${clock12(endHour)} ${endMeridiem}`;
  },

  unitLabel(sessionStartHour: number, unitIndex: number): string {
    return TimeGrid.slotLabel(sessionStartHour + unitIndex);
  },
} as const;

function clock12(hour24: number): number {
  const mod = ((hour24 % 12) + 12) % 12;
  return mod === 0 ? 12 : mod;
}

function meridiem(hour24: number): 'AM' | 'PM' {
  return hour24 < 12 ? 'AM' : 'PM';
}
