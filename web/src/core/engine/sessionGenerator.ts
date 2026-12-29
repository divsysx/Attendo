import {
  AcademicCalendar,
  ClassSession,
  type IsoDate,
  type SessionKindName,
  SessionPattern,
  UnitMask,
  compareIsoDate,
  dayOfWeekOf,
  maxIsoDate,
  minIsoDate,
} from '../model';

export class SessionDraft {
  readonly courseId: number;
  readonly patternId: number;
  readonly date: IsoDate;
  readonly startHour: number;
  readonly unitsPlanned: number;
  readonly kind: SessionKindName;
  readonly room: string | null;

  constructor(init: {
    courseId: number;
    patternId: number;
    date: IsoDate;
    startHour: number;
    unitsPlanned: number;
    kind: SessionKindName;
    room: string | null;
  }) {
    this.courseId = init.courseId;
    this.patternId = init.patternId;
    this.date = init.date;
    this.startHour = init.startHour;
    this.unitsPlanned = init.unitsPlanned;
    this.kind = init.kind;
    this.room = init.room;
  }

  toSession(): ClassSession {
    return new ClassSession({
      courseId: this.courseId,
      patternId: this.patternId,
      date: this.date,
      startHour: this.startHour,
      unitsPlanned: this.unitsPlanned,
      unitsMask: UnitMask.allPresent(this.unitsPlanned),
      status: 'SCHEDULED',
      kind: this.kind,
      room: this.room,
    });
  }
}

export interface DayPlan {
  readonly date: IsoDate;
  readonly stored: readonly ClassSession[];
  readonly missing: readonly SessionDraft[];
  readonly isTeachingDay: boolean;
  readonly hasAnything: boolean;
  readonly awaitingReview: readonly ClassSession[];
  readonly isFullyReviewed: boolean;
  readonly unitsPendingApproval: number;
}

function repeatsARetiredClass(
  pattern: SessionPattern,
  date: IsoDate,
  existing: readonly ClassSession[],
  patternsById: ReadonlyMap<number, SessionPattern>,
): boolean {
  const opensAt = pattern.effectiveFrom;
  return existing.some((session) => {
    if (session.courseId !== pattern.courseId || session.date !== date) return false;
    if (session.status === 'SCHEDULED') return false;
    const closed =
      session.patternId !== null ? (patternsById.get(session.patternId)?.effectiveTo ?? null) : null;
    if (closed === null) return false;
    return compareIsoDate(date, closed) > 0 && compareIsoDate(opensAt, closed) > 0;
  });
}

export const SessionGenerator = {
  draftsFor(
    patterns: readonly SessionPattern[],
    existing: Iterable<ClassSession>,
    from: IsoDate,
    to: IsoDate,
    calendar: AcademicCalendar,
    activeCourseIds?: ReadonlySet<number>,
  ): SessionDraft[] {
    if (patterns.length === 0) return [];

    const start = maxIsoDate(from, calendar.termStart);
    const end = minIsoDate(to, calendar.termEnd);
    if (compareIsoDate(end, start) < 0) return [];

    const existingList = Array.from(existing).filter(s => !activeCourseIds || activeCourseIds.has(s.courseId));
    const occupied = new Set<string>();
    for (const session of existingList) {
      if (session.patternId !== null) {
        occupied.add(`${session.patternId}|${session.date}`);
      }
    }

    const patternsById = new Map<number, SessionPattern>();
    const patternsByDay = new Map<string, SessionPattern[]>();
    for (const p of patterns) {
      if (activeCourseIds && !activeCourseIds.has(p.courseId)) continue;
      patternsById.set(p.id, p);
      const list = patternsByDay.get(p.dayOfWeek);
      if (list) list.push(p);
      else patternsByDay.set(p.dayOfWeek, [p]);
    }

    const drafts: SessionDraft[] = [];
    for (const date of calendar.teachingDaysBetween(start, end)) {
      const dayPatterns = patternsByDay.get(dayOfWeekOf(date));
      if (!dayPatterns) continue;
      for (const pattern of dayPatterns) {
        if (!pattern.isEffectiveOn(date)) continue;
        if (occupied.has(`${pattern.id}|${date}`)) continue;
        if (repeatsARetiredClass(pattern, date, existingList, patternsById)) continue;
        drafts.push(
          new SessionDraft({
            courseId: pattern.courseId,
            patternId: pattern.id,
            date,
            startHour: pattern.startHour,
            unitsPlanned: pattern.units,
            kind: pattern.kind,
            room: pattern.room,
          }),
        );
      }
    }

    return drafts.sort((a, b) => compareIsoDate(a.date, b.date) || a.startHour - b.startHour);
  },

  dayPlan(
    date: IsoDate,
    patterns: readonly SessionPattern[],
    existing: Iterable<ClassSession>,
    calendar: AcademicCalendar,
    activeCourseIds?: ReadonlySet<number>,
  ): DayPlan {
    const stored = Array.from(existing)
      .filter(s => s.date === date && calendar.isWithinTerm(date) && calendar.includesSession(s) &&
        (!activeCourseIds || activeCourseIds.has(s.courseId)))
      .sort((a, b) => a.startHour - b.startHour);
    const missing = SessionGenerator.draftsFor(patterns, stored, date, date, calendar, activeCourseIds);
    const awaitingReview = stored.filter((s) => s.isAwaitingReview);
    const unitsPendingApproval =
      awaitingReview.reduce((sum, s) => sum + s.unitsPlanned, 0) +
      missing.reduce((sum, d) => sum + d.unitsPlanned, 0);

    return {
      date,
      stored,
      missing,
      isTeachingDay: calendar.isTeachingDay(date),
      hasAnything: stored.length > 0 || missing.length > 0,
      awaitingReview,
      isFullyReviewed: missing.length === 0 && awaitingReview.length === 0,
      unitsPendingApproval,
    };
  },
} as const;
