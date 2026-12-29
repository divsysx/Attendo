import { AcademicCalendar, type IsoDate, type TimetableBundle } from '../core';
import type {
  AttendoDb, CourseRecord, PatternRecord, SemesterRecord, SessionRecord, SettingsRecord,
} from './db';

export const DEFAULT_SETTINGS: SettingsRecord = {
  id: 'singleton',
  overallTargetBp: 7500,
  defaultTargetBp: 7500,
  termStart: AcademicCalendar.DEFAULT_2026_27.termStart,
  termEnd: AcademicCalendar.DEFAULT_2026_27.termEnd,
  holidays: [],
  workingSaturdays: [],
  section: null,
  batch: null,
  displayName: null,
  attendanceBasis: 'UNIVERSITY',
  joinedOn: null,
  clientUpdatedAt: null,
  activeSemesterId: null,
};

export function initialSettings(bundle: TimetableBundle | null): SettingsRecord {
  const hint = bundle?.termHint;
  return hint
    ? { ...DEFAULT_SETTINGS, termStart: hint.startDate, termEnd: hint.endDate }
    : DEFAULT_SETTINGS;
}

/** The same fallback as a portable backup. An archived term is never a fallback. */
export function activeSemesterOf(terms: SemesterRecord[], preferred?: number | null) {
  let latest: SemesterRecord | null = null;
  for (const term of terms) {
    if (term.archived || term.id === undefined) continue;
    if (term.id === preferred) return term;
    if (!latest || term.startDate > latest.startDate) latest = term;
  }
  return latest;
}

/** Join once, before projecting a day, calculating totals or accepting an edit.
 * A real null semester is legacy data. An unresolved foreign key is not. */
export function attendanceScope(
  terms: SemesterRecord[],
  courses: CourseRecord[],
  patterns: PatternRecord[],
  settings?: SettingsRecord,
) {
  const semester = activeSemesterOf(terms, settings?.activeSemesterId);
  const byTerm = new Map(terms.map(t => [t.id, t]));
  const byCourse = new Map(courses.map(c => [c.id, c]));
  const byPattern = new Map(patterns.map(p => [p.id, p]));
  const current = courses.filter(c => c.id !== undefined &&
    (c.semesterId === null ? !!semester || !terms.length : c.semesterId === semester?.id));
  const active = current.filter(c => !c.archived);
  const ids = new Set(active.map(c => c.id!));
  const from = semester?.startDate ?? settings?.termStart;
  const to = semester?.endDate ?? settings?.termEnd;
  const inTerm = (date: IsoDate) => (!from || date >= from) && (!to || date <= to);
  const activePatterns = patterns.filter(p => ids.has(p.courseId) && p.id !== undefined &&
    (!to || p.effectiveFrom <= to) && (!from || !p.effectiveTo || p.effectiveTo >= from));

  function invalidDraft(s: SessionRecord): boolean {
    if (s.status !== 'SCHEDULED') return false;
    const c = byCourse.get(s.courseId);
    if (!c) return true;
    const term = c.semesterId === null ? semester : byTerm.get(c.semesterId);
    if (c.archived || term?.archived) return true;
    if (term && (s.date < term.startDate || s.date > term.endDate)) return true;
    if (c.semesterId === null && !term && !terms.length && !inTerm(s.date)) return true;
    if (s.patternId === null || s.patternId < 0) return false;
    const p = byPattern.get(s.patternId);
    return !p || p.courseId !== s.courseId || s.date < p.effectiveFrom ||
      (p.effectiveTo !== null && s.date > p.effectiveTo);
  }

  function includes(s: SessionRecord): boolean {
    if (!ids.has(s.courseId) || !inTerm(s.date) || invalidDraft(s)) return false;
    // Reviewed history can outlive a retired pattern but cannot borrow another course's slot.
    const pattern = s.patternId === null ? undefined : byPattern.get(s.patternId);
    return !pattern || pattern.courseId === s.courseId;
  }

  const resolvedCourses = courses.filter(c => c.semesterId === null || byTerm.has(c.semesterId));
  // A rollover retires drafts, but reviewed history can still have unacknowledged edits.
  function syncIncludes(s: SessionRecord): boolean {
    if (s.status === 'SCHEDULED') return includes(s);
    const course = byCourse.get(s.courseId);
    if (!course || (course.semesterId !== null && !byTerm.has(course.semesterId))) return false;
    const pattern = s.patternId === null ? undefined : byPattern.get(s.patternId);
    return !pattern || pattern.courseId === s.courseId;
  }

  return {
    semester, current, active, ids, patterns: activePatterns, inTerm, includes, syncIncludes, invalidDraft,
    byCourse, resolvedCourses,
  };
}

export function scopeTables(db: AttendoDb) {
  return [db.semesters, db.courses, db.patterns, db.settings];
}

export async function readScope(db: AttendoDb) {
  return attendanceScope(...await Promise.all([
    db.semesters.toArray(), db.courses.toArray(), db.patterns.toArray(), db.settings.get('singleton'),
  ]));
}

/** Bind legacy rows while the selected semester is known, before a later
 * rollover can change the meaning of a null semester. */
export async function adoptLegacyCourses(
  db: AttendoDb,
  scope: ReturnType<typeof attendanceScope>,
  nextTimestamp: () => Promise<number>,
) {
  const semesterId = scope.semester?.id;
  const orphans = scope.current.filter(c => c.semesterId === null);
  if (!semesterId || !orphans.length) return 0;
  const ts = orphans.reduce((t, c) => Math.max(t, (c.clientUpdatedAt ?? 0) + 1), await nextTimestamp());
  await db.courses.bulkPut(orphans.map(c => ({ ...c, semesterId, clientUpdatedAt: ts })));
  await db.syncState.update('singleton', { lastWriteMillis: ts });
  return orphans.length;
}

/** Run inside the same transaction as rollover, restore or generation. Never
 * delete a reviewed record, including marks outside the current date window. */
export async function pruneDrafts(db: AttendoDb, now: number) {
  const scope = await readScope(db);
  const rows = await db.sessions.toArray();
  // Older clients could materialize a slot more than once. A reviewed row
  // always owns that slot. Ad-hoc classes have no such uniqueness rule.
  const occupied = new Set<string>();
  const invalid: SessionRecord[] = [];
  for (const row of rows) {
    if (row.status !== 'SCHEDULED' && row.patternId !== null && row.patternId > 0) {
      occupied.add(`${row.courseId}|${row.patternId}|${row.date}`);
    }
  }
  for (const row of rows) {
    if (row.status !== 'SCHEDULED') continue;
    if (scope.invalidDraft(row)) {
      invalid.push(row);
    } else if (row.patternId !== null && row.patternId > 0) {
      const key = `${row.courseId}|${row.patternId}|${row.date}`;
      if (occupied.has(key)) invalid.push(row);
      occupied.add(key);
    }
  }
  if (!invalid.length) return 0;
  const state = await db.syncState.get('singleton');
  const removed = new Set(invalid.map(s => s.id!));
  const retained = new Set(rows.filter(s => !removed.has(s.id!)).map(s => s.cloudId));
  let ts = Math.max(now, (state?.lastWriteMillis ?? 0) + 1);
  for (const s of invalid) {
    const course = scope.byCourse.get(s.courseId);
    if (!s.cloudId || !course?.cloudId || retained.has(s.cloudId)) continue;
    // Retire only the version actually seen. Stamping an automatic cleanup
    // with today's clock could erase a later Android mark we haven't pulled yet.
    const version = s.clientUpdatedAt === null ? ts : s.clientUpdatedAt + 1;
    ts = Math.max(ts, version);
    await db.syncTombstones.put({
      cloudId: s.cloudId, table: 'sessions', userId: state?.ownerUserId ?? '',
      parentCloudId: course.cloudId, deletedAtMs: version, clientUpdatedAt: version,
    });
  }
  await db.sessions.bulkDelete([...removed]);
  for (const row of rows) {
    if (removed.has(row.id!)) continue;
    const to = row.movedToSessionId !== null && removed.has(row.movedToSessionId);
    const from = row.movedFromSessionId !== null && removed.has(row.movedFromSessionId);
    if (to || from) {
      ts = Math.max(ts, (row.clientUpdatedAt ?? 0) + 1);
      await db.sessions.update(row.id!, {
        ...(to && { movedToSessionId: null }), ...(from && { movedFromSessionId: null }),
        clientUpdatedAt: ts,
      });
    }
  }
  if (state) await db.syncState.update('singleton', { lastWriteMillis: ts });
  return invalid.length;
}
