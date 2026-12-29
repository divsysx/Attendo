import {
  AcademicCalendar,
  Course,
  type IsoDate,
  SessionPattern,
  compareIsoDate,
  maxIsoDate,
} from '../model';
import { SectionSeeder, type SeedProposal } from './sectionSeeder';
import type { TimetableBundle } from '../codec/timetableBundle';

export interface TimetableCutover {
  readonly sequence: number;
  readonly effectiveFrom: IsoDate;
  readonly renames: Readonly<Record<string, string>>;
  readonly introduced: ReadonlySet<string>;
}

export interface CourseChange {
  readonly courseId: number;
  readonly fromCode: string;
  readonly toCode: string;
  readonly toName: string;
  readonly retired: readonly SessionPattern[];
  readonly added: readonly SessionPattern[];
  readonly discontinued: boolean;
  readonly renamed: boolean;
  readonly isEmpty: boolean;
}

export interface MigrationPlan {
  readonly effectiveFrom: IsoDate;
  readonly changes: readonly CourseChange[];
  readonly newlyAvailable: readonly string[];
  readonly isEmpty: boolean;
  readonly retiredCount: number;
  readonly addedCount: number;
  readonly renamedCount: number;
  readonly discontinuedCount: number;
  readonly summary: string;
}

function compareStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sameSlotAs(a: SessionPattern, b: SessionPattern): boolean {
  return (
    a.dayOfWeek === b.dayOfWeek &&
    a.startHour === b.startHour &&
    a.units === b.units &&
    a.kind === b.kind &&
    (a.room?.trim() ?? '') === (b.room?.trim() ?? '')
  );
}

function plural(count: number): string {
  return count === 1 ? '' : 's';
}

const EFFECTIVE_FROM: IsoDate = '2026-09-17';

const RENAMED: Readonly<Record<string, string>> = {
  SFL: 'FIT INDIA',
};

const INTRODUCED: ReadonlySet<string> = new Set([
  'DADV',
  'DE',
  'ECA-A',
  'ECA-B',
  'EF-1',
  'FL',
  'FMB',
  'MLDL',
]);

const DEFAULT_CUTOVER: TimetableCutover = {
  sequence: 1,
  effectiveFrom: EFFECTIVE_FROM,
  renames: RENAMED,
  introduced: INTRODUCED,
};

export const TimetableMigration = {
  saturdayCutover(
    timetable: Pick<TimetableBundle, 'saturdayEffectiveFrom' | 'saturdayTransitions'>,
    section: string,
  ): IsoDate | undefined {
    return timetable.saturdayEffectiveFrom?.get(section.trim()) ?? timetable.saturdayTransitions?.get(section.trim());
  },

  calendarForSection(
    calendar: AcademicCalendar,
    section: string | null,
    timetable: Pick<TimetableBundle, 'bookings' | 'subjects' | 'stemExceptions' | 'migrations' |
      'saturdayEffectiveFrom' | 'saturdayTransitions'> | null,
  ): AcademicCalendar {
    const name = section?.trim();
    if (!name || !timetable) return calendar;
    let first: IsoDate | null = null;
    for (const slot of timetable.bookings) {
      if (slot.dayOfWeek !== 'SATURDAY' || slot.section.trim() !== name) continue;
      const code = SectionSeeder.baseCode(slot.subject, timetable.subjects, timetable.stemExceptions);
      const start = TimetableMigration.effectiveFromFor(code, calendar.termStart, timetable.migrations);
      if (first === null || start < first) first = start;
    }
    if (first === null) return calendar;
    const transition = TimetableMigration.saturdayCutover(timetable, name);
    return calendar.withEverySaturdayWorking(transition ? maxIsoDate(first, transition) : first);
  },

  EFFECTIVE_FROM,
  RENAMED,
  INTRODUCED,
  DEFAULT_CUTOVER,

  plan(
    courses: readonly Course[],
    patterns: readonly SessionPattern[],
    incoming: readonly SeedProposal[],
    effectiveFrom: IsoDate = EFFECTIVE_FROM,
    renames: Readonly<Record<string, string>> = RENAMED,
  ): MigrationPlan {
    const active = courses.filter(
      (course) =>
        !course.archived && patterns.some((p) => p.courseId === course.id && p.isOpenEnded),
    );
    const byCode = new Map<string, SeedProposal>();
    for (const proposal of incoming) {
      byCode.set(proposal.course.code.trim().toUpperCase(), proposal);
    }

    const changes: CourseChange[] = [];
    for (const course of active) {
      const code = TimetableMigration.renamed(course.code, renames);
      const proposal = byCode.get(code.trim().toUpperCase());
      const live = patterns.filter((p) => p.courseId === course.id && p.isOpenEnded);

      if (!proposal) {
        if (live.length === 0) continue;
        const isRenamed = code !== course.code;
        changes.push({
          courseId: course.id,
          fromCode: course.code,
          toCode: code,
          toName: course.name,
          retired: live,
          added: [],
          discontinued: true,
          renamed: isRenamed,
          isEmpty: live.length === 0 && !isRenamed,
        });
      } else {
        const wanted = proposal.patterns.map((p) => p.copy({ courseId: course.id }));
        const added = wanted
          .filter((want) => !live.some((have) => sameSlotAs(have, want)))
          .map((p) => p.copy({ effectiveFrom: maxIsoDate(effectiveFrom, p.effectiveFrom) }));
        const retired = live.filter((have) => !wanted.some((want) => sameSlotAs(have, want)));
        const isRenamed = proposal.course.code !== course.code;
        const isEmpty = retired.length === 0 && added.length === 0 && !isRenamed;
        if (!isEmpty) {
          changes.push({
            courseId: course.id,
            fromCode: course.code,
            toCode: proposal.course.code,
            toName: proposal.course.name,
            retired,
            added,
            discontinued: false,
            renamed: isRenamed,
            isEmpty,
          });
        }
      }
    }

    changes.sort((a, b) => compareStr(a.toCode, b.toCode));

    const tracked = new Set(
      active.map((c) => TimetableMigration.renamed(c.code, renames).trim().toUpperCase()),
    );
    const newlyAvailable = Array.from(
      new Set(
        incoming
          .map((p) => p.course.code)
          .filter((code) => !tracked.has(code.trim().toUpperCase())),
      ),
    ).sort(compareStr);

    const retiredCount = changes.reduce((sum, c) => sum + c.retired.length, 0);
    const addedCount = changes.reduce((sum, c) => sum + c.added.length, 0);
    const renamedCount = changes.filter((c) => c.renamed).length;
    const discontinuedCount = changes.filter((c) => c.discontinued).length;

    const summaryParts: string[] = [];
    if (retiredCount > 0) summaryParts.push(`${retiredCount} slot${plural(retiredCount)} replaced`);
    if (addedCount > 0) summaryParts.push(`${addedCount} added`);
    if (renamedCount > 0) {
      summaryParts.push(`${renamedCount} subject${plural(renamedCount)} renamed`);
    }
    if (discontinuedCount > 0) summaryParts.push(`${discontinuedCount} no longer taught`);

    return {
      effectiveFrom,
      changes,
      newlyAvailable,
      isEmpty: changes.every((c) => c.isEmpty),
      retiredCount,
      addedCount,
      renamedCount,
      discontinuedCount,
      summary: summaryParts.length > 0 ? summaryParts.join(', ') : 'nothing changed',
    };
  },

  introduces(code: string): boolean {
    const upper = code.trim().toUpperCase();
    if (INTRODUCED.has(upper)) return true;
    for (const intro of INTRODUCED) {
      if (upper.startsWith(`${intro} `)) return true;
    }
    return false;
  },

  effectiveFromFor(
    code: string,
    termStart: IsoDate,
    cutovers: readonly TimetableCutover[] = [DEFAULT_CUTOVER],
  ): IsoDate {
    const upper = code.trim().toUpperCase();
    let latest: IsoDate | null = null;
    for (const cutover of cutovers) {
      let matched = false;
      for (const raw of cutover.introduced) {
        const intro = raw.trim().toUpperCase();
        if (upper === intro || upper.startsWith(`${intro} `)) {
          matched = true;
          break;
        }
      }
      if (matched) {
        if (latest === null || compareIsoDate(cutover.effectiveFrom, latest) > 0) {
          latest = cutover.effectiveFrom;
        }
      }
    }
    return latest !== null ? maxIsoDate(termStart, latest) : termStart;
  },

  composeRenames(cutovers: readonly TimetableCutover[]): Record<string, string> {
    const result: Record<string, string> = {};
    const ordered = cutovers.slice().sort((a, b) => a.sequence - b.sequence);
    for (const cutover of ordered) {
      for (const [existingFrom, existingTo] of Object.entries(result)) {
        const chained = cutover.renames[existingTo];
        if (chained !== undefined) {
          result[existingFrom] = chained;
        }
      }
      for (const [from, to] of Object.entries(cutover.renames)) {
        result[from] = to;
      }
    }
    return result;
  },

  renamed(code: string, renames: Readonly<Record<string, string>> = RENAMED): string {
    const trimmed = code.trim();
    const upper = trimmed.toUpperCase();
    for (const [from, to] of Object.entries(renames)) {
      const cleanFrom = from.trim();
      const upperFrom = cleanFrom.toUpperCase();
      if (upper === upperFrom) return to;
      if (upper.startsWith(`${upperFrom} `)) {
        return to + trimmed.slice(cleanFrom.length);
      }
    }
    return code;
  },
} as const;
