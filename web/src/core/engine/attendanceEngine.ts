import {
  AcademicCalendar,
  AttendanceStart,
  AttendanceWindow,
  ClassSession,
  Course,
  type IsoDate,
  type LocalDateTimeParts,
  Percent,
  Semester,
  SessionPattern,
  compareIsoDate,
  dayOfWeekOf,
  maxIsoDate,
  minIsoDate,
} from '../model';

export class Tally {
  static readonly EMPTY = new Tally(0, 0);

  readonly unitsAttended: number;
  readonly unitsHeld: number;

  constructor(unitsAttended: number, unitsHeld: number) {
    if (unitsAttended < 0 || unitsHeld < 0) {
      throw new Error('tally cannot be negative');
    }
    if (unitsAttended > unitsHeld) {
      throw new Error(`attended (${unitsAttended}) cannot exceed held (${unitsHeld})`);
    }
    this.unitsAttended = unitsAttended;
    this.unitsHeld = unitsHeld;
  }

  get unitsMissed(): number {
    return this.unitsHeld - this.unitsAttended;
  }

  get percent(): Percent | null {
    return Percent.ofRatio(this.unitsAttended, this.unitsHeld);
  }

  get isEmpty(): boolean {
    return this.unitsHeld === 0;
  }

  plus(other: Tally): Tally {
    return new Tally(this.unitsAttended + other.unitsAttended, this.unitsHeld + other.unitsHeld);
  }
}

export interface TargetAdvice {
  readonly target: Percent;
  readonly current: Percent | null;
  readonly meetsTarget: boolean;
  readonly unitsCanSkip: number;
  readonly unitsMustAttend: number;
  readonly targetReachable: boolean;
}

export type TermTargetStatus =
  | 'NO_CLASSES_HELD'
  | 'NO_TARGET'
  | 'TERM_ENDED_MET'
  | 'TERM_ENDED_MISSED'
  | 'ON_TRACK'
  | 'CATCH_UP_POSSIBLE'
  | 'UNREACHABLE_IN_SCHEDULED_CLASSES';

export interface TermTargetAdvice {
  readonly advice: TargetAdvice;
  readonly remainingScheduledUnits: number;
  readonly termEnded: boolean;
  readonly status: TermTargetStatus;
  readonly shortfallUnits: number;
  readonly effectiveUnitsCanSkip: number;
}

export interface CourseStats {
  readonly course: Course;
  readonly tally: Tally;
  readonly sessionsHeld: number;
  readonly sessionsCancelled: number;
  readonly sessionsAwaitingReview: number;
  readonly sessionsPartial: number;
  readonly target: TargetAdvice;
  readonly percent: Percent | null;
  readonly isBelowTarget: boolean;
}

export interface OverallStats {
  readonly tally: Tally;
  readonly perCourse: readonly CourseStats[];
  readonly target: TargetAdvice;
  readonly percent: Percent | null;
  readonly coursesBelowTarget: readonly CourseStats[];
}

export type DayMark =
  | 'NO_CLASS'
  | 'NOT_COUNTED'
  | 'AWAITING_REVIEW'
  | 'ALL_CANCELLED'
  | 'FULL'
  | 'PARTIAL'
  | 'ABSENT';

export interface DayAttendance {
  readonly date: IsoDate;
  readonly mark: DayMark;
  readonly tally: Tally;
  readonly unitsAwaitingReview: number;
  readonly unitsCancelled: number;
  readonly sessions: readonly ClassSession[];
  readonly percent: Percent | null;
}

export interface RemainingScheduledUnitsParams {
  patterns: readonly SessionPattern[];
  sessions: Iterable<ClassSession>;
  today: IsoDate;
  calendar: AcademicCalendar;
  semester?: Semester | null;
  window?: AttendanceWindow;
  recurringSaturdays?: boolean;
}

const INT_MAX = 2_147_483_647;
const INT_MAX_BIGINT = BigInt(INT_MAX);

function ceilDivBigInt(numerator: bigint, divisor: bigint): bigint {
  return (numerator + divisor - 1n) / divisor;
}

function clampBigIntToInt(value: bigint): number {
  if (value <= 0n) return 0;
  if (value >= INT_MAX_BIGINT) return INT_MAX;
  return Number(value);
}

export const AttendanceEngine = {
  INT_MAX,

  tallyOf(
    sessions: Iterable<ClassSession>,
    window: AttendanceWindow = AttendanceWindow.OPEN,
  ): Tally {
    let attended = 0;
    let held = 0;
    for (const session of sessions) {
      if (!session.countsTowardAttendance) continue;
      if (!window.containsDate(session.date)) continue;
      attended += session.unitsAttended;
      held += session.unitsPlanned;
    }
    return new Tally(attended, held);
  },

  courseStats(
    course: Course,
    sessions: Iterable<ClassSession>,
    window: AttendanceWindow = AttendanceWindow.OPEN,
    today: IsoDate | null = null,
  ): CourseStats {
    const own: ClassSession[] = [];
    for (const s of sessions) {
      if (s.courseId === course.id && window.containsDate(s.date)) {
        own.push(s);
      }
    }
    const tally = AttendanceEngine.tallyOf(own);
    let held = 0;
    let cancelled = 0;
    let awaiting = 0;
    let partial = 0;

    for (const session of own) {
      if (session.status === 'HELD') {
        held++;
        const attended = session.unitsAttended;
        if (attended > 0 && attended < session.unitsPlanned) partial++;
      } else if (session.status === 'CANCELLED') {
        cancelled++;
      } else {
        if (today === null || session.isReviewableOn(today)) awaiting++;
      }
    }

    const target = AttendanceEngine.advise(tally, course.targetPercent);
    return {
      course,
      tally,
      sessionsHeld: held,
      sessionsCancelled: cancelled,
      sessionsAwaitingReview: awaiting,
      sessionsPartial: partial,
      target,
      percent: tally.percent,
      isBelowTarget: !target.meetsTarget,
    };
  },

  overallStats(
    courses: readonly Course[],
    sessions: Iterable<ClassSession>,
    overallTarget: Percent = Percent.DEFAULT_TARGET,
    window: AttendanceWindow = AttendanceWindow.OPEN,
    today: IsoDate | null = null,
  ): OverallStats {
    const byCourse = new Map<number, ClassSession[]>();
    for (const s of sessions) {
      const list = byCourse.get(s.courseId);
      if (list) list.push(s);
      else byCourse.set(s.courseId, [s]);
    }
    const perCourse = courses.map((course) =>
      AttendanceEngine.courseStats(course, byCourse.get(course.id) ?? [], window, today),
    );
    let total = Tally.EMPTY;
    for (const stats of perCourse) {
      total = total.plus(stats.tally);
    }
    return {
      tally: total,
      perCourse,
      target: AttendanceEngine.advise(total, overallTarget),
      percent: total.percent,
      coursesBelowTarget: perCourse.filter((c) => c.isBelowTarget),
    };
  },

  semesterStats(
    semester: Semester,
    courses: readonly Course[],
    sessions: Iterable<ClassSession>,
    overallTarget: Percent = Percent.DEFAULT_TARGET,
    start: AttendanceStart = new AttendanceStart(),
    today: IsoDate | null = null,
  ): OverallStats {
    return AttendanceEngine.overallStats(
      courses.filter((c) => c.isIn(semester)),
      sessions,
      overallTarget,
      start.windowIn(semester),
      today,
    );
  },

  /**
   * Exact BigInt cross-multiplication threshold guidance (`attended * 10000 >= targetBp * held`).
   */
  advise(tally: Tally, target: Percent): TargetAdvice {
    const attended = BigInt(tally.unitsAttended);
    const held = BigInt(tally.unitsHeld);
    const targetBp = BigInt(target.basisPoints);
    const full = BigInt(Percent.BP_FULL);

    const surplus = attended * full - targetBp * held;
    const meets = surplus >= 0n;

    let canSkip: number;
    if (targetBp === 0n) {
      canSkip = INT_MAX;
    } else if (!meets) {
      canSkip = 0;
    } else {
      canSkip = clampBigIntToInt(surplus / targetBp);
    }

    let mustAttend: number;
    if (meets || targetBp >= full) {
      mustAttend = 0;
    } else {
      mustAttend = clampBigIntToInt(ceilDivBigInt(-surplus, full - targetBp));
    }

    return {
      target,
      current: tally.percent,
      meetsTarget: meets,
      unitsCanSkip: canSkip,
      unitsMustAttend: mustAttend,
      targetReachable: targetBp < full || meets,
    };
  },

  projectIfAllAttended(tally: Tally, upcomingUnits: number): Percent | null {
    return Percent.ofRatio(tally.unitsAttended + upcomingUnits, tally.unitsHeld + upcomingUnits);
  },

  projectIfAllMissed(tally: Tally, upcomingUnits: number): Percent | null {
    return Percent.ofRatio(tally.unitsAttended, tally.unitsHeld + upcomingUnits);
  },

  effectiveTermEnd(calendar: AcademicCalendar, semester: Semester | null = null): IsoDate {
    return semester !== null ? minIsoDate(semester.endDate, calendar.termEnd) : calendar.termEnd;
  },

  remainingScheduledUnits(params: RemainingScheduledUnitsParams): number {
    const {
      patterns,
      sessions,
      today,
      calendar,
      semester = null,
      window = AttendanceWindow.OPEN,
      recurringSaturdays = false,
    } = params;

    const effectiveCalendar = recurringSaturdays ? calendar.withEverySaturdayWorking() : calendar;
    const termEnd = AttendanceEngine.effectiveTermEnd(effectiveCalendar, semester);
    const end = window.to !== null ? minIsoDate(termEnd, window.to) : termEnd;
    const start = window.from !== null ? maxIsoDate(today, window.from) : today;
    if (compareIsoDate(start, end) > 0) return 0;

    const occupied = new Set<string>();
    let units = 0;
    for (const session of sessions) {
      if (session.patternId !== null) {
        occupied.add(`${session.patternId}|${session.date}`);
      }
      if (
        session.status === 'SCHEDULED' &&
        compareIsoDate(session.date, start) >= 0 &&
        compareIsoDate(session.date, end) <= 0
      ) {
        units += session.unitsPlanned;
      }
    }

    if (patterns.length > 0) {
      const patternsByDay = new Map<string, SessionPattern[]>();
      for (const p of patterns) {
        const list = patternsByDay.get(p.dayOfWeek);
        if (list) list.push(p);
        else patternsByDay.set(p.dayOfWeek, [p]);
      }
      for (const date of effectiveCalendar.teachingDaysBetween(start, end)) {
        const dayPatterns = patternsByDay.get(dayOfWeekOf(date));
        if (!dayPatterns) continue;
        for (const pattern of dayPatterns) {
          if (!pattern.isEffectiveOn(date)) continue;
          if (occupied.has(`${pattern.id}|${date}`)) continue;
          units += pattern.units;
        }
      }
    }

    return units;
  },

  adviseForTermFromAdvice(
    advice: TargetAdvice,
    remainingScheduledUnits: number,
    termEnded: boolean,
  ): TermTargetAdvice {
    if (remainingScheduledUnits < 0) {
      throw new Error(`remainingScheduledUnits cannot be negative: ${remainingScheduledUnits}`);
    }

    let status: TermTargetStatus;
    if (advice.current === null) {
      status = 'NO_CLASSES_HELD';
    } else if (advice.target.basisPoints === 0) {
      status = 'NO_TARGET';
    } else if (termEnded) {
      status = advice.meetsTarget ? 'TERM_ENDED_MET' : 'TERM_ENDED_MISSED';
    } else if (advice.meetsTarget) {
      status = 'ON_TRACK';
    } else if (!advice.targetReachable) {
      status = 'UNREACHABLE_IN_SCHEDULED_CLASSES';
    } else if (advice.unitsMustAttend <= remainingScheduledUnits) {
      status = 'CATCH_UP_POSSIBLE';
    } else {
      status = 'UNREACHABLE_IN_SCHEDULED_CLASSES';
    }

    const shortfallUnits =
      !termEnded &&
      !advice.meetsTarget &&
      advice.targetReachable &&
      advice.unitsMustAttend > remainingScheduledUnits
        ? advice.unitsMustAttend - remainingScheduledUnits
        : 0;

    let effectiveUnitsCanSkip: number;
    if (advice.current === null) {
      effectiveUnitsCanSkip = 0;
    } else if (advice.unitsCanSkip === INT_MAX) {
      effectiveUnitsCanSkip = INT_MAX;
    } else if (termEnded || !advice.meetsTarget) {
      effectiveUnitsCanSkip = 0;
    } else {
      effectiveUnitsCanSkip = Math.min(advice.unitsCanSkip, remainingScheduledUnits);
    }

    return {
      advice,
      remainingScheduledUnits,
      termEnded,
      status,
      shortfallUnits,
      effectiveUnitsCanSkip,
    };
  },

  adviseForTerm(
    tally: Tally,
    target: Percent,
    remainingScheduledUnits: number,
    today: IsoDate,
    termEnd: IsoDate,
  ): TermTargetAdvice {
    return AttendanceEngine.adviseForTermFromAdvice(
      AttendanceEngine.advise(tally, target),
      remainingScheduledUnits,
      compareIsoDate(today, termEnd) > 0,
    );
  },

  dayAttendance(
    date: IsoDate,
    sessions: Iterable<ClassSession>,
    window: AttendanceWindow = AttendanceWindow.OPEN,
    today: IsoDate | null = null,
  ): DayAttendance {
    const onDate = Array.from(sessions)
      .filter((s) => s.date === date)
      .sort((a, b) => a.startHour - b.startHour);

    if (onDate.length > 0 && !window.containsDate(date)) {
      return {
        date,
        mark: 'NOT_COUNTED',
        tally: Tally.EMPTY,
        unitsAwaitingReview: 0,
        unitsCancelled: 0,
        sessions: onDate,
        percent: null,
      };
    }

    const tally = AttendanceEngine.tallyOf(onDate);
    let awaiting = 0;
    let cancelled = 0;
    for (const session of onDate) {
      if (session.status === 'SCHEDULED') awaiting += session.unitsPlanned;
      else if (session.status === 'CANCELLED') cancelled += session.unitsPlanned;
    }

    const isFuture = today !== null && compareIsoDate(date, today) > 0;
    let mark: DayMark;
    if (onDate.length === 0) {
      mark = 'NO_CLASS';
    } else if (tally.unitsHeld > 0) {
      if (tally.unitsAttended === tally.unitsHeld) mark = 'FULL';
      else if (tally.unitsAttended === 0) mark = 'ABSENT';
      else mark = 'PARTIAL';
    } else if (awaiting > 0) {
      mark = isFuture ? 'NO_CLASS' : 'AWAITING_REVIEW';
    } else {
      mark = 'ALL_CANCELLED';
    }

    return {
      date,
      mark,
      tally,
      unitsAwaitingReview: awaiting,
      unitsCancelled: cancelled,
      sessions: onDate,
      percent: tally.percent,
    };
  },

  calendarMarks(
    sessions: Iterable<ClassSession>,
    from: IsoDate,
    to: IsoDate,
    window: AttendanceWindow = AttendanceWindow.OPEN,
    today: IsoDate | null = null,
  ): Map<IsoDate, DayAttendance> {
    const grouped = new Map<IsoDate, ClassSession[]>();
    for (const s of sessions) {
      if (compareIsoDate(s.date, from) < 0 || compareIsoDate(s.date, to) > 0) continue;
      const list = grouped.get(s.date);
      if (list) list.push(s);
      else grouped.set(s.date, [s]);
    }
    const sortedDates = Array.from(grouped.keys()).sort(compareIsoDate);
    const result = new Map<IsoDate, DayAttendance>();
    for (const date of sortedDates) {
      result.set(date, AttendanceEngine.dayAttendance(date, grouped.get(date) ?? [], window, today));
    }
    return result;
  },

  sessionsAwaitingReview(
    sessions: Iterable<ClassSession>,
    today: IsoDate,
    window: AttendanceWindow = AttendanceWindow.OPEN,
  ): ClassSession[] {
    return Array.from(sessions)
      .filter((s) => s.isReviewableOn(today) && window.containsDate(s.date))
      .sort((a, b) => compareIsoDate(a.date, b.date) || a.startHour - b.startHour);
  },

  daysAwaitingReview(
    sessions: Iterable<ClassSession>,
    now: LocalDateTimeParts,
    window: AttendanceWindow = AttendanceWindow.OPEN,
  ): IsoDate[] {
    const dates = new Set<IsoDate>();
    for (const s of sessions) {
      if (s.isBacklogEligibleOn(now) && window.containsDate(s.date)) {
        dates.add(s.date);
      }
    }
    return Array.from(dates).sort(compareIsoDate);
  },
} as const;
