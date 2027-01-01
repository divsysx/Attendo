import type { RoomBooking } from './roomBooking';
import {
  type IsoDate,
  addDays,
  compareIsoDate,
  dayOfWeekOf,
  nextOrSameDayOfWeek,
  requireIsoDate,
} from './date';

export interface AcademicCalendarInit {
  termStart: IsoDate;
  termEnd: IsoDate;
  holidays?: ReadonlySet<IsoDate> | readonly IsoDate[];
  workingSaturdays?: ReadonlySet<IsoDate> | readonly IsoDate[];
  recurringSaturdayFrom?: IsoDate | null;
}

export class AcademicCalendar {
  static readonly DEFAULT_2026_27 = new AcademicCalendar({
    termStart: '2027-01-01',
    termEnd: '2027-04-30',
  });

  readonly termStart: IsoDate;
  readonly termEnd: IsoDate;
  readonly holidays: ReadonlySet<IsoDate>;
  readonly workingSaturdays: ReadonlySet<IsoDate>;
  readonly recurringSaturdayFrom: IsoDate | null;

  constructor(init: AcademicCalendarInit) {
    this.termStart = requireIsoDate(init.termStart);
    this.termEnd = requireIsoDate(init.termEnd);
    if (compareIsoDate(this.termEnd, this.termStart) < 0) {
      throw new Error(`termEnd ${this.termEnd} precedes termStart ${this.termStart}`);
    }
    this.holidays = new Set(init.holidays ? Array.from(init.holidays, requireIsoDate) : []);
    this.recurringSaturdayFrom = init.recurringSaturdayFrom ?? null;
    this.workingSaturdays = new Set(
      init.workingSaturdays ? Array.from(init.workingSaturdays, requireIsoDate) : [],
    );
  }

  isWithinTerm(date: IsoDate): boolean {
    return compareIsoDate(date, this.termStart) >= 0 && compareIsoDate(date, this.termEnd) <= 0;
  }

  isWorkingDay(date: IsoDate): boolean {
    if (this.holidays.has(date)) return false;
    const dow = dayOfWeekOf(date);
    if (dow === 'SUNDAY') return false;
    if (dow === 'SATURDAY') return this.workingSaturdays.has(date);
    return true;
  }

  isTeachingDay(date: IsoDate): boolean {
    return this.isWithinTerm(date) && this.isWorkingDay(date);
  }

  teachingDaysBetween(from: IsoDate, to: IsoDate): IsoDate[] {
    if (compareIsoDate(to, from) < 0) return [];
    const result: IsoDate[] = [];
    let current = from;
    while (compareIsoDate(current, to) <= 0) {
      if (this.isTeachingDay(current)) {
        result.push(current);
      }
      current = addDays(current, 1);
    }
    return result;
  }

  saturdaysInTerm(): IsoDate[] {
    const result: IsoDate[] = [];
    let current = nextOrSameDayOfWeek(this.termStart, 'SATURDAY');
    while (compareIsoDate(current, this.termEnd) <= 0) {
      result.push(current);
      current = addDays(current, 7);
    }
    return result;
  }

  withEverySaturdayWorking(from: IsoDate = this.recurringSaturdayFrom ?? this.termStart): AcademicCalendar {
    return this.copy({
      workingSaturdays: [...this.workingSaturdays, ...this.saturdaysInTerm().filter(date => date >= from)],
      recurringSaturdayFrom: from,
    });
  }

  // Old generated drafts can arrive from another device. Keep reviewed and ad-hoc history.
  includesSession(session: { status: string; patternId: number | null; date: IsoDate }): boolean {
    return session.status !== 'SCHEDULED' || session.patternId === null ||
      dayOfWeekOf(session.date) !== 'SATURDAY' || this.isTeachingDay(session.date);
  }

  copy(overrides: Partial<AcademicCalendarInit>): AcademicCalendar {
    return new AcademicCalendar({
      termStart: overrides.termStart ?? this.termStart,
      termEnd: overrides.termEnd ?? this.termEnd,
      holidays: overrides.holidays ?? this.holidays,
      workingSaturdays: overrides.workingSaturdays ?? this.workingSaturdays,
      recurringSaturdayFrom: overrides.recurringSaturdayFrom === undefined
        ? this.recurringSaturdayFrom : overrides.recurringSaturdayFrom,
    });
  }
}

export const RecurringSaturdays = {
  sectionsOf(bookings: readonly RoomBooking[]): ReadonlySet<string> {
    return new Set(bookings.filter(b => b.dayOfWeek === 'SATURDAY').map(b => b.section.trim()).filter(Boolean));
  },

  appliesTo(section: string | null | undefined, sections?: ReadonlySet<string> | null): boolean {
    const name = section?.trim();
    return Boolean(name && sections?.has(name));
  },
} as const;
