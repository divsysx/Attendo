import { AttendanceEngine } from '../engine/attendanceEngine';
import {
  AttendanceStart,
  ClassSession,
  Course,
  Percent,
  Semester,
  compareIsoDate,
  type IsoDate,
} from '../model';

export interface SemesterRecordCourseRow {
  readonly code: string;
  readonly name: string;
  readonly percent: Percent | null;
  readonly unitsHeld: number;
  readonly unitsAttended: number;
  readonly target: Percent;
  readonly meetsTarget: boolean;
  readonly sessionsHeld: number;
  readonly sessionsCancelled: number;
  readonly sessionsAwaitingReview: number;
}

export interface SemesterRecordSessionRow {
  readonly date: IsoDate;
  readonly courseCode: string;
  readonly startHour: number;
  readonly unitsPlanned: number;
  readonly unitsAttended: number;
  readonly statusLabel: string;
}

export interface SemesterRecordDoc {
  readonly title: string;
  readonly displayName: string | null;
  readonly semesterLabel: string;
  readonly academicYear: string;
  readonly dateRange: string;
  readonly exportedOn: IsoDate;
  readonly overallPercent: Percent | null;
  readonly overallUnitsAttended: number;
  readonly overallUnitsHeld: number;
  readonly target: Percent;
  readonly overallMeetsTarget: boolean;
  readonly section: string | null;
  readonly batch: string | null;
  readonly courses: readonly SemesterRecordCourseRow[];
  readonly sessions: readonly SemesterRecordSessionRow[];
}

export interface RenderSemesterRecordArgs {
  readonly semester: Semester;
  readonly courses: readonly Course[];
  readonly sessions: readonly ClassSession[];
  readonly overallTarget: Percent;
  readonly start: AttendanceStart;
  readonly today: IsoDate;
  readonly displayName: string | null;
  readonly section: string | null;
  readonly batch: string | null;
  readonly exportedOn: IsoDate;
}

function sessionStatusLabel(session: ClassSession, attended: number): string {
  if (session.status === 'CANCELLED') return 'Cancelled';
  if (session.status === 'SCHEDULED') return 'To mark';
  if (attended === session.unitsPlanned) {
    return session.unitsPlanned === 1 ? 'Present' : `All ${session.unitsPlanned}`;
  }
  if (attended === 0) return 'Missed';
  return `${attended} of ${session.unitsPlanned}`;
}

/**
 * Pure 1:1 port of Android `:core` `SemesterRecordRenderer`.
 */
export const SemesterRecordRenderer = {
  MIME_TYPE: 'application/pdf',

  suggestedFileName(semester: Semester, on: IsoDate): string {
    const type = semester.type.toLowerCase();
    const academic = semester.academicYear.replace(/–/g, '-');
    return `attendo-semester-${type}-${semester.year}-${academic}-${on}.pdf`;
  },

  render(args: RenderSemesterRecordArgs): SemesterRecordDoc {
    const stats = AttendanceEngine.semesterStats(
      args.semester,
      args.courses,
      args.sessions,
      args.overallTarget,
      args.start,
      args.today,
    );
    const window = args.start.windowIn(args.semester);
    const semesterCourseIds = new Set(
      args.courses
        .filter((c) => c.semesterId === null || c.semesterId === args.semester.id)
        .map((c) => c.id),
    );
    const courseById = new Map(args.courses.map((c) => [c.id, c]));

    const courseRows: SemesterRecordCourseRow[] = stats.perCourse
      .filter(
        (cs) =>
          !cs.course.archived ||
          cs.sessionsHeld > 0 ||
          cs.sessionsCancelled > 0 ||
          cs.sessionsAwaitingReview > 0,
      )
      .slice()
      .sort(
        (a, b) =>
          a.course.code.localeCompare(b.course.code) || a.course.name.localeCompare(b.course.name),
      )
      .map((cs) => ({
        code: cs.course.code,
        name: cs.course.name,
        percent: cs.percent,
        unitsHeld: cs.tally.unitsHeld,
        unitsAttended: cs.tally.unitsAttended,
        target: cs.target.target,
        meetsTarget: cs.target.meetsTarget,
        sessionsHeld: cs.sessionsHeld,
        sessionsCancelled: cs.sessionsCancelled,
        sessionsAwaitingReview: cs.sessionsAwaitingReview,
      }));

    const sessionRows: SemesterRecordSessionRow[] = args.sessions
      .filter((s) => semesterCourseIds.has(s.courseId) && window.containsDate(s.date))
      .slice()
      .sort((a, b) => compareIsoDate(a.date, b.date) || a.startHour - b.startHour)
      .map((s) => {
        const attended = s.status === 'HELD' ? s.unitsAttended : 0;
        return {
          date: s.date,
          courseCode: courseById.get(s.courseId)?.code ?? '—',
          startHour: s.startHour,
          unitsPlanned: s.unitsPlanned,
          unitsAttended: attended,
          statusLabel: sessionStatusLabel(s, attended),
        };
      });

    return {
      title: 'Attendo — Semester Record',
      displayName: args.displayName?.trim() || null,
      semesterLabel: args.semester.label,
      academicYear: args.semester.academicYear,
      dateRange: args.semester.rangeLabel,
      exportedOn: args.exportedOn,
      overallPercent: stats.percent,
      overallUnitsAttended: stats.tally.unitsAttended,
      overallUnitsHeld: stats.tally.unitsHeld,
      target: args.overallTarget,
      overallMeetsTarget: stats.target.meetsTarget,
      section: args.section?.trim() || null,
      batch: args.batch?.trim() || null,
      courses: courseRows,
      sessions: sessionRows,
    };
  },
} as const;
