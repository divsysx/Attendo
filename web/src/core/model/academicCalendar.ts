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
}

export class AcademicCalendar {
  static readonly DEFAULT_2026_27 = new AcademicCalendar({
    termStart: '2026-07-28',
    termEnd: '2026-11-20',
  });

  readonly termStart: IsoDate;
  readonly termEnd: IsoDate;
  readonly holidays: ReadonlySet<IsoDate>;
  readonly workingSaturdays: ReadonlySet<IsoDate>;

  constructor(init: AcademicCalendarInit) {
    this.termStart = requireIsoDate(init.termStart);
    this.termEnd = requireIsoDate(init.termEnd);
    if (compareIsoDate(this.termEnd, this.termStart) < 0) {
      throw new Error(`termEnd ${this.termEnd} precedes termStart ${this.termStart}`);
    }
    this.holidays = new Set(init.holidays ? Array.from(init.holidays, requireIsoDate) : []);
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

  withEverySaturdayWorking(): AcademicCalendar {
    const merged = new Set(this.workingSaturdays);
    for (const sat of this.saturdaysInTerm()) {
      merged.add(sat);
    }
    return this.copy({ workingSaturdays: merged });
  }

  copy(overrides: Partial<AcademicCalendarInit>): AcademicCalendar {
    return new AcademicCalendar({
      termStart: overrides.termStart ?? this.termStart,
      termEnd: overrides.termEnd ?? this.termEnd,
      holidays: overrides.holidays ?? this.holidays,
      workingSaturdays: overrides.workingSaturdays ?? this.workingSaturdays,
    });
  }
}

const FIRST_YEAR_PREFIX = '1st Yr ';

const NAMED_SECTIONS: ReadonlySet<string> = new Set([
  '4th Yr EE',
  '4th Yr ECE-A',
  '4th Yr ECE-B',
]);

export const RecurringSaturdays = {
  namedSections: NAMED_SECTIONS,

  DEFAULT_SECTIONS: new Set<string>([
    '1st Yr CSE-A',
    '1st Yr CSE-B',
    '1st Yr ECE-A',
    '1st Yr ECE-B',
    '1st Yr EE-A',
    '1st Yr EE-B',
    '4th Yr ECE-A',
    '4th Yr ECE-B',
    '4th Yr EE',
  ]) as ReadonlySet<string>,

  appliesTo(section: string | null | undefined, overrideSections?: ReadonlySet<string> | null): boolean {
    const name = (section ?? '').trim();
    if (name.length === 0) return false;
    if (overrideSections !== undefined && overrideSections !== null) {
      return overrideSections.has(name);
    }
    return name.startsWith(FIRST_YEAR_PREFIX) || NAMED_SECTIONS.has(name);
  },
} as const;
