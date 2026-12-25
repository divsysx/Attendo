import { AcademicCalendar } from './academicCalendar';
import { AttendanceWindow } from './attendanceWindow';
import {
  type IsoDate,
  compareIsoDate,
  dateParts,
  dayLabel,
  daysBetween,
  requireIsoDate,
} from './date';

export type SemesterTypeName = 'ODD' | 'EVEN';

export const SemesterType = {
  ODD: 'ODD' as const,
  EVEN: 'EVEN' as const,
  entries: ['ODD', 'EVEN'] as readonly SemesterTypeName[],

  label(type: SemesterTypeName): string {
    return type === 'ODD' ? 'Odd' : 'Even';
  },

  next(type: SemesterTypeName): SemesterTypeName {
    return type === 'ODD' ? 'EVEN' : 'ODD';
  },

  ordinal(type: SemesterTypeName): number {
    return type === 'ODD' ? 0 : 1;
  },

  /** ODD for July–December (7..12), EVEN for January–May (1..5), null for June (6). */
  forMonth(month: number): SemesterTypeName | null {
    if (month >= 7 && month <= 12) return 'ODD';
    if (month >= 1 && month <= 5) return 'EVEN';
    return null;
  },

  startingOn(date: IsoDate): SemesterTypeName {
    return SemesterType.forMonth(dateParts(date).month) ?? 'ODD';
  },
} as const;

export interface SemesterInit {
  id?: number;
  year: number;
  type: SemesterTypeName;
  startDate: IsoDate;
  endDate: IsoDate;
  archived?: boolean;
}

export class Semester {
  static readonly MIN_PLAUSIBLE_YEAR = 1900;
  static readonly MAX_PLAUSIBLE_YEAR = 2999;

  readonly id: number;
  readonly year: number;
  readonly type: SemesterTypeName;
  readonly startDate: IsoDate;
  readonly endDate: IsoDate;
  readonly archived: boolean;

  constructor(init: SemesterInit) {
    this.id = init.id ?? 0;
    this.year = init.year;
    this.type = init.type;
    this.startDate = requireIsoDate(init.startDate);
    this.endDate = requireIsoDate(init.endDate);
    this.archived = init.archived ?? false;

    if (
      !Number.isInteger(this.year) ||
      this.year < Semester.MIN_PLAUSIBLE_YEAR ||
      this.year > Semester.MAX_PLAUSIBLE_YEAR
    ) {
      throw new Error(`implausible academic year: ${this.year}`);
    }
    if (compareIsoDate(this.endDate, this.startDate) < 0) {
      throw new Error(
        `a semester cannot end (${this.endDate}) before it starts (${this.startDate})`,
      );
    }
  }

  get academicYearStart(): number {
    return this.type === 'ODD' ? this.year : this.year - 1;
  }

  /** "2026–27" */
  get academicYear(): string {
    const start = this.academicYearStart;
    return `${start}–${String((start + 1) % 100).padStart(2, '0')}`;
  }

  /** "Odd semester 2026–27" */
  get label(): string {
    return `${SemesterType.label(this.type)} semester ${this.academicYear}`;
  }

  /** "28 Jul 2026 – 15 Dec 2026" */
  get rangeLabel(): string {
    return `${dayLabel(this.startDate)} – ${dayLabel(this.endDate)}`;
  }

  get window(): AttendanceWindow {
    return new AttendanceWindow(this.startDate, this.endDate);
  }

  get weeks(): number {
    return Math.floor(daysBetween(this.startDate, this.endDate) / 7) + 1;
  }

  contains(date: IsoDate): boolean {
    return compareIsoDate(date, this.startDate) >= 0 && compareIsoDate(date, this.endDate) <= 0;
  }

  hasEndedBy(date: IsoDate): boolean {
    return compareIsoDate(date, this.endDate) > 0;
  }

  isSameTermAs(other: Semester): boolean {
    return this.year === other.year && this.type === other.type;
  }

  compareTermTo(other: Semester): number {
    if (this.academicYearStart !== other.academicYearStart) {
      return this.academicYearStart - other.academicYearStart;
    }
    return SemesterType.ordinal(this.type) - SemesterType.ordinal(other.type);
  }

  isAfterTerm(other: Semester): boolean {
    return this.compareTermTo(other) > 0;
  }

  calendarWith(
    holidays: ReadonlySet<IsoDate> = new Set(),
    workingSaturdays: ReadonlySet<IsoDate> = new Set(),
  ): AcademicCalendar {
    const filteredHolidays = new Set<IsoDate>();
    for (const d of holidays) {
      if (this.contains(d)) filteredHolidays.add(d);
    }
    const filteredSats = new Set<IsoDate>();
    for (const d of workingSaturdays) {
      if (this.contains(d)) filteredSats.add(d);
    }
    return new AcademicCalendar({
      termStart: this.startDate,
      termEnd: this.endDate,
      holidays: filteredHolidays,
      workingSaturdays: filteredSats,
    });
  }

  following(startsOn: IsoDate, endsOn: IsoDate): Semester {
    return new Semester({
      year: dateParts(startsOn).year,
      type: SemesterType.next(this.type),
      startDate: startsOn,
      endDate: endsOn,
    });
  }

  copy(overrides: Partial<SemesterInit>): Semester {
    return new Semester({
      id: overrides.id ?? this.id,
      year: overrides.year ?? this.year,
      type: overrides.type ?? this.type,
      startDate: overrides.startDate ?? this.startDate,
      endDate: overrides.endDate ?? this.endDate,
      archived: overrides.archived ?? this.archived,
    });
  }

  static spanning(startDate: IsoDate, endDate: IsoDate, archived = false): Semester {
    return new Semester({
      year: dateParts(startDate).year,
      type: SemesterType.startingOn(startDate),
      startDate,
      endDate,
      archived,
    });
  }

  static of(calendar: AcademicCalendar, archived = false): Semester {
    return Semester.spanning(calendar.termStart, calendar.termEnd, archived);
  }

  static dayLabel(date: IsoDate): string {
    return dayLabel(date);
  }
}
