import {
  AttendanceWindow,
  type IsoDate,
  Semester,
  compareIsoDate,
  dayOfWeekOf,
  dayShortName,
} from '../model';
import type { BackupSnapshot } from './backupCodec';

const FORMULA_TRIGGERS = new Set(['=', '+', '-', '@', '\t', '\r']);

function compareStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function escapeField(value: string): string {
  const safe = value.length > 0 && FORMULA_TRIGGERS.has(value[0]!) ? `'${value}` : value;
  if (
    safe.includes(',') ||
    safe.includes('"') ||
    safe.includes('\n') ||
    safe.includes('\r')
  ) {
    return `"${safe.replaceAll('"', '""')}"`;
  }
  return safe;
}

export const AttendanceCsv = {
  MIME_TYPE: 'text/csv',
  UTF8_BOM: '\uFEFF',
  HEADER:
    'date,day,course_code,course_name,kind,start_hour,slot,' +
    'hours_planned,hours_attended,percent,status,cancellation_reason,origin,room,note,instructor',

  suggestedFileName(on: IsoDate): string {
    return `attendo-attendance-${on}.csv`;
  },

  exportForSemester(
    snapshot: BackupSnapshot,
    semester: Semester,
    window: AttendanceWindow,
  ): string {
    const activeCourses = snapshot.courses.filter(
      (course) => !course.archived && (course.semesterId === null || course.semesterId === semester.id),
    );
    const activeIds = new Set(activeCourses.map((c) => c.id));
    const scopedSessions = snapshot.sessions.filter(
      (session) => activeIds.has(session.courseId) && session.date >= semester.startDate &&
        session.date <= semester.endDate && window.containsDate(session.date),
    );
    return AttendanceCsv.export(
      snapshot.copy({
        courses: activeCourses,
        sessions: scopedSessions,
      }),
    );
  },

  export(snapshot: BackupSnapshot): string {
    const courses = new Map(snapshot.courses.map((c) => [c.id, c]));
    const rows = snapshot.sessions
      .slice()
      .sort(
        (a, b) =>
          compareIsoDate(a.date, b.date) ||
          a.startHour - b.startHour ||
          compareStr(courses.get(a.courseId)?.code ?? '', courses.get(b.courseId)?.code ?? ''),
      );

    let out = `${AttendanceCsv.UTF8_BOM}${AttendanceCsv.HEADER}\n`;
    for (const session of rows) {
      const course = courses.get(session.courseId);
      const fields = [
        session.date,
        dayShortName(dayOfWeekOf(session.date)),
        course?.code ?? '',
        course?.name ?? '',
        session.kind.toLowerCase(),
        String(session.startHour),
        session.slotLabel,
        String(session.unitsPlanned),
        session.status === 'HELD' ? String(session.unitsAttended) : '',
        session.sessionPercent?.format(2) ?? '',
        session.status.toLowerCase(),
        session.cancellationReason ? session.cancellationReason.toLowerCase() : '',
        session.origin.toLowerCase(),
        session.room ?? '',
        session.note ?? '',
        course?.instructor ?? '',
      ];
      out += `${fields.map(escapeField).join(',')}\n`;
    }
    return out;
  },
} as const;
