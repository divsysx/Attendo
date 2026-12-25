import type { ClassSession } from './classSession';
import {
  type IsoDate,
  compareIsoDate,
  dayLabel,
  maxIsoDate,
  minIsoDate,
  requireIsoDate,
} from './date';
import type { Semester } from './semester';

export class AttendanceWindow {
  static readonly OPEN = new AttendanceWindow(null, null);

  readonly from: IsoDate | null;
  readonly to: IsoDate | null;

  constructor(from: IsoDate | null = null, to: IsoDate | null = null) {
    this.from = from === null ? null : requireIsoDate(from);
    this.to = to === null ? null : requireIsoDate(to);
    if (this.from !== null && this.to !== null && compareIsoDate(this.to, this.from) < 0) {
      throw new Error(
        `an attendance window cannot end (${this.to}) before it starts (${this.from})`,
      );
    }
  }

  get isOpen(): boolean {
    return this.from === null && this.to === null;
  }

  containsDate(date: IsoDate): boolean {
    return (
      (this.from === null || compareIsoDate(date, this.from) >= 0) &&
      (this.to === null || compareIsoDate(date, this.to) <= 0)
    );
  }

  containsSession(session: ClassSession): boolean {
    return this.containsDate(session.date);
  }

  filter(sessions: Iterable<ClassSession>): ClassSession[] {
    if (this.isOpen) return Array.from(sessions);
    const out: ClassSession[] = [];
    for (const s of sessions) {
      if (this.containsDate(s.date)) out.push(s);
    }
    return out;
  }

  intersect(other: AttendanceWindow): AttendanceWindow {
    const start =
      this.from !== null && other.from !== null
        ? maxIsoDate(this.from, other.from)
        : (this.from ?? other.from);
    const end =
      this.to !== null && other.to !== null
        ? minIsoDate(this.to, other.to)
        : (this.to ?? other.to);
    if (start !== null && end !== null && compareIsoDate(end, start) < 0) {
      return new AttendanceWindow(start, start);
    }
    return new AttendanceWindow(start, end);
  }

  get label(): string {
    if (this.from !== null && this.to !== null) {
      return `${dayLabel(this.from)} – ${dayLabel(this.to)}`;
    }
    if (this.from !== null) return `from ${dayLabel(this.from)}`;
    if (this.to !== null) return `up to ${dayLabel(this.to)}`;
    return 'all dates';
  }

  static since(from: IsoDate): AttendanceWindow {
    return new AttendanceWindow(from, null);
  }

  static until(to: IsoDate): AttendanceWindow {
    return new AttendanceWindow(null, to);
  }
}

export type AttendanceBasisName = 'UNIVERSITY' | 'PERSONAL';

export const AttendanceBasis = {
  UNIVERSITY: 'UNIVERSITY' as const,
  PERSONAL: 'PERSONAL' as const,
  entries: ['UNIVERSITY', 'PERSONAL'] as readonly AttendanceBasisName[],

  label(basis: AttendanceBasisName): string {
    return basis === 'UNIVERSITY' ? 'Semester start' : 'My joining date';
  },

  explanation(basis: AttendanceBasisName): string {
    return basis === 'UNIVERSITY'
      ? 'Counts every class since the semester began. This is the figure the university uses.'
      : 'Counts only classes from the day you joined. The earlier ones stay in your history.';
  },
} as const;

export class AttendanceStart {
  readonly basis: AttendanceBasisName;
  readonly joinedOn: IsoDate | null;

  constructor(basis: AttendanceBasisName = 'UNIVERSITY', joinedOn: IsoDate | null = null) {
    this.basis = basis;
    this.joinedOn = joinedOn === null ? null : requireIsoDate(joinedOn);
  }

  get isIncomplete(): boolean {
    return this.basis === 'PERSONAL' && this.joinedOn === null;
  }

  effectiveFrom(semesterStart: IsoDate | null): IsoDate | null {
    if (this.basis === 'UNIVERSITY') return semesterStart;
    if (this.joinedOn === null) return semesterStart;
    if (semesterStart === null) return this.joinedOn;
    return maxIsoDate(this.joinedOn, semesterStart);
  }

  windowIn(semester: Semester | null): AttendanceWindow {
    const term = semester ? semester.window : AttendanceWindow.OPEN;
    const start = this.effectiveFrom(semester ? semester.startDate : null);
    if (start === null) return term;
    return term.intersect(AttendanceWindow.since(start));
  }

  get label(): string {
    if (this.basis === 'UNIVERSITY') return AttendanceBasis.label(this.basis);
    if (this.joinedOn === null) return `${AttendanceBasis.label(this.basis)} (not set)`;
    return `${AttendanceBasis.label(this.basis)} (${dayLabel(this.joinedOn)})`;
  }
}
