export type IsoDate = string;
export type IsoInstant = string;

export type DayOfWeek =
  | 'MONDAY'
  | 'TUESDAY'
  | 'WEDNESDAY'
  | 'THURSDAY'
  | 'FRIDAY'
  | 'SATURDAY'
  | 'SUNDAY';

export const ALL_DAYS_OF_WEEK: readonly DayOfWeek[] = [
  'MONDAY',
  'TUESDAY',
  'WEDNESDAY',
  'THURSDAY',
  'FRIDAY',
  'SATURDAY',
  'SUNDAY',
] as const;

export const DAY_OF_WEEK_VALUE: Readonly<Record<DayOfWeek, number>> = {
  MONDAY: 1,
  TUESDAY: 2,
  WEDNESDAY: 3,
  THURSDAY: 4,
  FRIDAY: 5,
  SATURDAY: 6,
  SUNDAY: 7,
};

const VALUE_TO_DAY_OF_WEEK: readonly DayOfWeek[] = [
  'MONDAY',
  'TUESDAY',
  'WEDNESDAY',
  'THURSDAY',
  'FRIDAY',
  'SATURDAY',
  'SUNDAY',
];

const MONTH_ABBREVS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

const DAY_SHORT_NAMES: Readonly<Record<DayOfWeek, string>> = {
  MONDAY: 'Mon',
  TUESDAY: 'Tue',
  WEDNESDAY: 'Wed',
  THURSDAY: 'Thu',
  FRIDAY: 'Fri',
  SATURDAY: 'Sat',
  SUNDAY: 'Sun',
};

export interface LocalDateTimeParts {
  readonly date: IsoDate;
  readonly hour: number;
  readonly minute: number;
  readonly second?: number;
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_INSTANT_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;

export const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number): number {
  switch (month) {
    case 1:
    case 3:
    case 5:
    case 7:
    case 8:
    case 10:
    case 12:
      return 31;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    case 2:
      return isLeapYear(year) ? 29 : 28;
    default:
      return 0;
  }
}

export function parseIsoDate(raw: string): IsoDate | null {
  const match = ISO_DATE_RE.exec(raw);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12) return null;
  const maxDay = daysInMonth(year, month);
  if (day < 1 || day > maxDay) return null;
  return raw;
}

export function requireIsoDate(raw: string): IsoDate {
  const parsed = parseIsoDate(raw);
  if (parsed === null) {
    throw new Error(`Invalid ISO date: ${raw}`);
  }
  return parsed;
}

export function dateParts(date: IsoDate): { year: number; month: number; day: number } {
  const valid = requireIsoDate(date);
  return {
    year: Number(valid.slice(0, 4)),
    month: Number(valid.slice(5, 7)),
    day: Number(valid.slice(8, 10)),
  };
}

export function formatIsoDate(year: number, month: number, day: number): IsoDate {
  const y = String(year).padStart(4, '0');
  const m = String(month).padStart(2, '0');
  const d = String(day).padStart(2, '0');
  return requireIsoDate(`${y}-${m}-${d}`);
}

export function toEpochDay(date: IsoDate): number {
  const { year, month, day } = dateParts(date);
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

export function fromEpochDay(epochDay: number): IsoDate {
  const dt = new Date(epochDay * 86_400_000);
  return formatIsoDate(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

export function addDays(date: IsoDate, deltaDays: number): IsoDate {
  return fromEpochDay(toEpochDay(date) + deltaDays);
}

export function daysBetween(from: IsoDate, to: IsoDate): number {
  return toEpochDay(to) - toEpochDay(from);
}

export function compareIsoDate(a: IsoDate, b: IsoDate): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function minIsoDate(a: IsoDate, b: IsoDate): IsoDate {
  return a <= b ? a : b;
}

export function maxIsoDate(a: IsoDate, b: IsoDate): IsoDate {
  return a >= b ? a : b;
}

export function dayOfWeekOf(date: IsoDate): DayOfWeek {
  const { year, month, day } = dateParts(date);
  const utcDay = new Date(Date.UTC(year, month - 1, day)).getUTCDay(); // 0=Sun..6=Sat
  const isoIndex = utcDay === 0 ? 6 : utcDay - 1;
  return VALUE_TO_DAY_OF_WEEK[isoIndex]!;
}

export function dayOfWeekValue(day: DayOfWeek): number {
  return DAY_OF_WEEK_VALUE[day];
}

export function nextDayOfWeek(day: DayOfWeek, steps = 1): DayOfWeek {
  const current = DAY_OF_WEEK_VALUE[day] - 1;
  const next = (((current + steps) % 7) + 7) % 7;
  return VALUE_TO_DAY_OF_WEEK[next]!;
}

export function nextOrSameDayOfWeek(date: IsoDate, target: DayOfWeek): IsoDate {
  const currentVal = DAY_OF_WEEK_VALUE[dayOfWeekOf(date)];
  const targetVal = DAY_OF_WEEK_VALUE[target];
  const diff = (targetVal - currentVal + 7) % 7;
  return addDays(date, diff);
}

/** "28 Jul 2026" */
export function dayLabel(date: IsoDate): string {
  const { year, month, day } = dateParts(date);
  return `${day} ${MONTH_ABBREVS[month - 1]} ${year}`;
}

/** "Mon", "Tue", ... */
export function dayShortName(day: DayOfWeek): string {
  return DAY_SHORT_NAMES[day];
}

/**
 * Strictly parses an ISO-8601 instant (requires time & timezone offset or 'Z')
 * into epoch milliseconds, or null if malformed.
 */
export function parseIsoInstantMs(raw: string): number | null {
  const match = ISO_INSTANT_RE.exec(raw);
  if (!match) return null;
  const datePart = `${match[1]}-${match[2]}-${match[3]}`;
  if (parseIsoDate(datePart) === null) return null;
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (hour > 23 || minute > 59 || second > 59) return null;

  const fracRaw = match[7] ?? '';
  const millis = fracRaw.length > 0 ? Number(fracRaw.slice(0, 3).padEnd(3, '0')) : 0;

  let offsetMs = 0;
  const tz = match[8]!;
  if (tz !== 'Z') {
    const sign = tz[0] === '+' ? 1 : -1;
    const tzH = Number(tz.slice(1, 3));
    const tzM = Number(tz.slice(4, 6));
    if (tzH > 18 || tzM > 59) return null;
    offsetMs = sign * (tzH * 60 + tzM) * 60_000;
  }

  const { year, month, day } = dateParts(datePart);
  const utcMs = Date.UTC(year, month - 1, day, hour, minute, second, millis) - offsetMs;
  return Number.isFinite(utcMs) ? utcMs : null;
}

export function formatIsoInstant(epochMs: number): IsoInstant {
  const iso = new Date(epochMs).toISOString();
  return iso.endsWith('.000Z') ? `${iso.slice(0, -5)}Z` : iso;
}

export function istDateTimeFromEpochMs(epochMs: number): LocalDateTimeParts {
  const shifted = new Date(epochMs + IST_OFFSET_MS);
  const date = formatIsoDate(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth() + 1,
    shifted.getUTCDate(),
  );
  return {
    date,
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    second: shifted.getUTCSeconds(),
  };
}

export function istDateFromEpochMs(epochMs: number): IsoDate {
  return istDateTimeFromEpochMs(epochMs).date;
}

export function epochMsFromIstLocal(
  date: IsoDate,
  hour: number,
  minute: number,
  second = 0,
): number {
  const { year, month, day } = dateParts(date);
  return Date.UTC(year, month - 1, day, hour, minute, second, 0) - IST_OFFSET_MS;
}

export function compareLocalDateTime(a: LocalDateTimeParts, b: LocalDateTimeParts): number {
  const dateCmp = compareIsoDate(a.date, b.date);
  if (dateCmp !== 0) return dateCmp;
  if (a.hour !== b.hour) return a.hour - b.hour;
  if (a.minute !== b.minute) return a.minute - b.minute;
  return (a.second ?? 0) - (b.second ?? 0);
}
