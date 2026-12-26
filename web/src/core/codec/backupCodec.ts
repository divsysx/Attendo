import {
  ALL_DAYS_OF_WEEK,
  AcademicCalendar,
  AttendanceBasis,
  type AttendanceBasisName,
  AttendanceStart,
  CANCELLATION_REASONS,
  type CancellationReason,
  ClassSession,
  Course,
  type DayOfWeek,
  type IsoDate,
  type IsoInstant,
  Percent,
  SESSION_STATUSES,
  Semester,
  SemesterType,
  type SemesterTypeName,
  SessionKind,
  type SessionKindName,
  SessionPattern,
  type SessionStatus,
  TimeGrid,
  UnitMask,
  compareIsoDate,
  dayOfWeekValue,
  parseIsoDate,
  parseIsoInstantMs,
} from '../model';
import { CanonicalJson, type RawJsonValue, jsToRawJson, parseRawJson } from './canonicalJson';

// ---- Problems & Messages ----------------------------------------------------

export type BackupProblem =
  | { readonly kind: 'NotJson'; readonly detail: string; readonly message: string }
  | { readonly kind: 'NotABackup'; readonly detail: string; readonly message: string }
  | {
      readonly kind: 'UnsupportedFormatVersion';
      readonly found: number;
      readonly supportedMin: number;
      readonly supportedMax: number;
      readonly message: string;
    }
  | {
      readonly kind: 'ChecksumMismatch';
      readonly expected: string;
      readonly actual: string;
      readonly message: string;
    }
  | {
      readonly kind: 'UnknownChecksumAlgorithm';
      readonly algorithm: string;
      readonly message: string;
    }
  | {
      readonly kind: 'MalformedField';
      readonly path: string;
      readonly detail: string;
      readonly message: string;
    }
  | {
      readonly kind: 'DanglingReference';
      readonly from: string;
      readonly ref: string;
      readonly message: string;
    }
  | {
      readonly kind: 'DuplicateReference';
      readonly refKind: string;
      readonly ref: string;
      readonly message: string;
    }
  | {
      readonly kind: 'InvalidValue';
      readonly path: string;
      readonly detail: string;
      readonly message: string;
    }
  | {
      readonly kind: 'BrokenReschedule';
      readonly ref: string;
      readonly detail: string;
      readonly message: string;
    };

const Problem = {
  notJson(detail: string): BackupProblem {
    return {
      kind: 'NotJson',
      detail,
      message: `This file is not a valid Attendo backup — it could not be read as JSON. ${detail}`,
    };
  },
  notABackup(detail: string): BackupProblem {
    return {
      kind: 'NotABackup',
      detail,
      message: `This file is valid JSON but not an Attendo backup. ${detail}`,
    };
  },
  unsupportedFormatVersion(
    found: number,
    supportedMin: number,
    supportedMax: number,
  ): BackupProblem {
    const message =
      found > supportedMax
        ? `This backup was made by a newer version of Attendo (format ${found}; this build reads up to ${supportedMax}). Update the app and try again.`
        : `This backup uses format version ${found}, which this build no longer reads (the oldest supported is ${supportedMin}).`;
    return { kind: 'UnsupportedFormatVersion', found, supportedMin, supportedMax, message };
  },
  checksumMismatch(expected: string, actual: string): BackupProblem {
    return {
      kind: 'ChecksumMismatch',
      expected,
      actual,
      message:
        'This backup is damaged — its contents do not match its checksum, so part of the file is missing or has been altered. Use another copy.',
    };
  },
  unknownChecksumAlgorithm(algorithm: string): BackupProblem {
    return {
      kind: 'UnknownChecksumAlgorithm',
      algorithm,
      message: `This backup records its checksum as "${algorithm}", which this build cannot verify. Update the app and try again.`,
    };
  },
  malformedField(path: string, detail: string): BackupProblem {
    return {
      kind: 'MalformedField',
      path,
      detail,
      message: `This backup is incomplete or malformed at ${path}: ${detail}`,
    };
  },
  danglingReference(from: string, ref: string): BackupProblem {
    return {
      kind: 'DanglingReference',
      from,
      ref,
      message: `This backup is internally inconsistent: ${from} refers to "${ref}", which is not in the file.`,
    };
  },
  duplicateReference(refKind: string, ref: string): BackupProblem {
    return {
      kind: 'DuplicateReference',
      refKind,
      ref,
      message: `This backup is internally inconsistent: two ${refKind}s both use the reference "${ref}".`,
    };
  },
  invalidValue(path: string, detail: string): BackupProblem {
    return {
      kind: 'InvalidValue',
      path,
      detail,
      message: `This backup contains data Attendo cannot accept at ${path}: ${detail}`,
    };
  },
  brokenReschedule(ref: string, detail: string): BackupProblem {
    return {
      kind: 'BrokenReschedule',
      ref,
      detail,
      message: `This backup has a rescheduled class whose records do not agree (${ref}): ${detail}`,
    };
  },
};

export const BackupMessages = {
  NOT_A_BACKUP: "That file isn't a valid Attendo backup.",
  CHOOSE_A_BACKUP: 'Choose an Attendo backup (.json) and try again.',

  message(problem: BackupProblem): string {
    switch (problem.kind) {
      case 'NotJson':
      case 'NotABackup':
        return BackupMessages.NOT_A_BACKUP;
      case 'UnsupportedFormatVersion':
        return problem.found > problem.supportedMax
          ? 'This backup was saved by a newer version of Attendo.'
          : 'This backup is too old for this version of Attendo.';
      case 'UnknownChecksumAlgorithm':
        return 'This backup was saved by a newer version of Attendo.';
      case 'ChecksumMismatch':
        return 'This backup is damaged. Some data is missing or has changed.';
      case 'MalformedField':
        return "This backup is incomplete and can't be restored safely.";
      case 'DanglingReference':
      case 'DuplicateReference':
        return 'This backup contains conflicting records.';
      case 'InvalidValue':
        return 'This backup contains invalid data.';
      case 'BrokenReschedule':
        return 'A moved class has conflicting records in this backup.';
    }
  },

  hint(problem: BackupProblem): string {
    switch (problem.kind) {
      case 'NotJson':
      case 'NotABackup':
        return BackupMessages.CHOOSE_A_BACKUP;
      case 'UnsupportedFormatVersion':
        return problem.found > problem.supportedMax
          ? 'Update Attendo, then import it again.'
          : 'Choose a backup from a newer version of Attendo.';
      case 'UnknownChecksumAlgorithm':
        return 'Update Attendo, then import it again.';
      case 'ChecksumMismatch':
        return 'Try another copy of the backup.';
      case 'MalformedField':
      case 'DanglingReference':
      case 'DuplicateReference':
      case 'InvalidValue':
      case 'BrokenReschedule':
        return 'Export a fresh backup from the original app.';
    }
  },

  diagnostics(problems: readonly BackupProblem[]): string {
    return problems.map((p) => p.message).join(' | ');
  },
} as const;

// ---- Snapshot, Meta, Summary, ReadResult ------------------------------------

export interface BackupPreferencesInit {
  overallTarget?: Percent;
  courseTarget?: Percent;
  section?: string | null;
  batch?: string | null;
  displayName?: string | null;
  attendanceStart?: AttendanceStart;
}

export class BackupPreferences {
  readonly overallTarget: Percent;
  readonly courseTarget: Percent;
  readonly section: string | null;
  readonly batch: string | null;
  readonly displayName: string | null;
  readonly attendanceStart: AttendanceStart;

  constructor(init: BackupPreferencesInit = {}) {
    this.overallTarget = init.overallTarget ?? Percent.DEFAULT_TARGET;
    this.courseTarget = init.courseTarget ?? Percent.DEFAULT_TARGET;
    this.section = init.section ?? null;
    this.batch = init.batch ?? null;
    this.displayName = init.displayName ?? null;
    this.attendanceStart = init.attendanceStart ?? new AttendanceStart();
  }
}

export interface BackupSnapshotInit {
  courses?: readonly Course[];
  patterns?: readonly SessionPattern[];
  sessions?: readonly ClassSession[];
  calendar?: AcademicCalendar;
  preferences?: BackupPreferences;
  semesters?: readonly Semester[];
}

function compareStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export class BackupSnapshot {
  readonly courses: readonly Course[];
  readonly patterns: readonly SessionPattern[];
  readonly sessions: readonly ClassSession[];
  readonly calendar: AcademicCalendar;
  readonly preferences: BackupPreferences;
  readonly semesters: readonly Semester[];

  constructor(init: BackupSnapshotInit = {}) {
    this.courses = init.courses ?? [];
    this.patterns = init.patterns ?? [];
    this.sessions = init.sessions ?? [];
    this.calendar = init.calendar ?? AcademicCalendar.DEFAULT_2026_27;
    this.preferences = init.preferences ?? new BackupPreferences();
    this.semesters = init.semesters ?? [];
  }

  get isEmpty(): boolean {
    return this.courses.length === 0 && this.patterns.length === 0 && this.sessions.length === 0;
  }

  get currentSemester(): Semester | null {
    let best: Semester | null = null;
    for (const s of this.semesters) {
      if (s.archived) continue;
      if (best === null || compareIsoDate(s.startDate, best.startDate) > 0) best = s;
    }
    return best;
  }

  copy(overrides: Partial<BackupSnapshotInit>): BackupSnapshot {
    return new BackupSnapshot({
      courses: overrides.courses ?? this.courses,
      patterns: overrides.patterns ?? this.patterns,
      sessions: overrides.sessions ?? this.sessions,
      calendar: overrides.calendar ?? this.calendar,
      preferences: overrides.preferences ?? this.preferences,
      semesters: overrides.semesters ?? this.semesters,
    });
  }

  normalised(): BackupSnapshot {
    const orderedSemesters = this.semesters
      .slice()
      .sort(
        (a, b) =>
          compareIsoDate(a.startDate, b.startDate) ||
          a.year - b.year ||
          SemesterType.ordinal(a.type) - SemesterType.ordinal(b.type) ||
          a.id - b.id,
      );
    const semesterIds = new Map<number, number>();
    orderedSemesters.forEach((s, i) => semesterIds.set(s.id, i + 1));

    const orderedCourses = this.courses
      .slice()
      .sort((a, b) => compareStr(a.code, b.code) || compareStr(a.name, b.name) || a.id - b.id);
    const courseIds = new Map<number, number>();
    orderedCourses.forEach((c, i) => courseIds.set(c.id, i + 1));

    const orderedPatterns = this.patterns
      .slice()
      .sort(
        (a, b) =>
          (courseIds.get(a.courseId) ?? Number.MAX_SAFE_INTEGER) -
            (courseIds.get(b.courseId) ?? Number.MAX_SAFE_INTEGER) ||
          dayOfWeekValue(a.dayOfWeek) - dayOfWeekValue(b.dayOfWeek) ||
          a.startHour - b.startHour ||
          a.units - b.units ||
          compareIsoDate(a.effectiveFrom, b.effectiveFrom) ||
          compareStr(a.effectiveTo ?? '', b.effectiveTo ?? '') ||
          a.id - b.id,
      );
    const patternIds = new Map<number, number>();
    orderedPatterns.forEach((p, i) => patternIds.set(p.id, i + 1));

    // Orphan patternIds get deterministic ids past the end of real patterns
    const orphanPatternIds = Array.from(
      new Set(
        this.sessions
          .map((s) => s.patternId)
          .filter((id): id is number => id !== null && !patternIds.has(id)),
      ),
    ).sort((a, b) => a - b);
    orphanPatternIds.forEach((orphan, idx) => {
      patternIds.set(orphan, orderedPatterns.length + 1 + idx);
    });

    const orderedSessions = this.sessions
      .slice()
      .sort(
        (a, b) =>
          compareIsoDate(a.date, b.date) ||
          a.startHour - b.startHour ||
          (courseIds.get(a.courseId) ?? Number.MAX_SAFE_INTEGER) -
            (courseIds.get(b.courseId) ?? Number.MAX_SAFE_INTEGER) ||
          (a.patternId !== null
            ? (patternIds.get(a.patternId) ?? Number.MAX_SAFE_INTEGER)
            : Number.MAX_SAFE_INTEGER) -
            (b.patternId !== null
              ? (patternIds.get(b.patternId) ?? Number.MAX_SAFE_INTEGER)
              : Number.MAX_SAFE_INTEGER) ||
          a.id - b.id,
      );
    const sessionIds = new Map<number, number>();
    orderedSessions.forEach((s, i) => sessionIds.set(s.id, i + 1));

    const remappedSessions = orderedSessions.map((session, i) =>
      session.copy({
        id: i + 1,
        courseId: courseIds.get(session.courseId) ?? 0,
        patternId: session.patternId !== null ? (patternIds.get(session.patternId) ?? null) : null,
        movedToSessionId:
          session.movedToSessionId !== null
            ? (sessionIds.get(session.movedToSessionId) ?? null)
            : null,
        movedFromSessionId:
          session.movedFromSessionId !== null
            ? (sessionIds.get(session.movedFromSessionId) ?? null)
            : null,
      }),
    );

    const sessionsById = new Map<number, ClassSession>();
    for (const s of remappedSessions) sessionsById.set(s.id, s);

    const symmetricSessions = remappedSessions.map((session) => {
      const validMovedTo =
        session.movedToSessionId !== null &&
        session.status === 'CANCELLED' &&
        sessionsById.get(session.movedToSessionId)?.movedFromSessionId === session.id
          ? session.movedToSessionId
          : null;
      const validMovedFrom =
        session.movedFromSessionId !== null &&
        sessionsById.get(session.movedFromSessionId)?.status === 'CANCELLED' &&
        sessionsById.get(session.movedFromSessionId)?.movedToSessionId === session.id
          ? session.movedFromSessionId
          : null;
      if (
        validMovedTo === session.movedToSessionId &&
        validMovedFrom === session.movedFromSessionId
      ) {
        return session;
      }
      return session.copy({ movedToSessionId: validMovedTo, movedFromSessionId: validMovedFrom });
    });

    return this.copy({
      semesters: orderedSemesters.map((s, i) => s.copy({ id: i + 1 })),
      courses: orderedCourses.map((c, i) =>
        c.copy({
          id: i + 1,
          semesterId: c.semesterId !== null ? (semesterIds.get(c.semesterId) ?? null) : null,
        }),
      ),
      patterns: orderedPatterns.map((p, i) =>
        p.copy({ id: i + 1, courseId: courseIds.get(p.courseId) ?? 0 }),
      ),
      sessions: symmetricSessions,
    });
  }
}

export interface BackupMeta {
  readonly formatVersion: number;
  readonly appVersionName: string;
  readonly appVersionCode: number;
  readonly exportedAt: IsoInstant;
  readonly originalFormatVersion: number;
}

export interface BackupSummary {
  readonly exportedAt: IsoInstant;
  readonly appVersionName: string;
  readonly formatVersion: number;
  readonly courses: number;
  readonly archivedCourses: number;
  readonly patterns: number;
  readonly retiredPatterns: number;
  readonly sessions: number;
  readonly reviewedSessions: number;
  readonly cancelledSessions: number;
  readonly adhocSessions: number;
  readonly rescheduledSessions: number;
  readonly unitsHeld: number;
  readonly unitsAttended: number;
  readonly firstSession: IsoDate | null;
  readonly lastSession: IsoDate | null;
  readonly termStart: IsoDate;
  readonly termEnd: IsoDate;
  readonly holidays: number;
  readonly workingSaturdays: number;
  readonly section: string | null;
  readonly batch: string | null;
  readonly displayName: string | null;
  readonly semesters: number;
  readonly archivedSemesters: number;
  readonly currentSemester: string | null;
  readonly attendanceStart: AttendanceStart;
  readonly writtenBy: string;
  readonly overallPercent: Percent | null;
  readonly isEmpty: boolean;
}

export interface Backup {
  readonly meta: BackupMeta;
  readonly snapshot: BackupSnapshot;
  readonly summary: BackupSummary;
}

export type BackupReadResult =
  | { readonly ok: true; readonly backup: Backup }
  | {
      readonly ok: false;
      readonly problems: readonly BackupProblem[];
      readonly message: string;
      readonly userMessage: string;
      readonly userHint: string;
      readonly diagnostics: string;
    };

function buildSummary(meta: BackupMeta, snapshot: BackupSnapshot): BackupSummary {
  const held = snapshot.sessions.filter((s) => s.status === 'HELD');
  const unitsHeld = held.reduce((sum, s) => sum + s.unitsPlanned, 0);
  const unitsAttended = held.reduce((sum, s) => sum + s.unitsAttended, 0);
  const sortedDates = snapshot.sessions.map((s) => s.date).sort(compareIsoDate);
  const displayName = snapshot.preferences.displayName;
  return {
    exportedAt: meta.exportedAt,
    appVersionName: meta.appVersionName,
    formatVersion: meta.originalFormatVersion,
    courses: snapshot.courses.length,
    archivedCourses: snapshot.courses.filter((c) => c.archived).length,
    patterns: snapshot.patterns.length,
    retiredPatterns: snapshot.patterns.filter((p) => p.effectiveTo !== null).length,
    sessions: snapshot.sessions.length,
    reviewedSessions: snapshot.sessions.filter((s) => !s.isAwaitingReview).length,
    cancelledSessions: snapshot.sessions.filter((s) => s.isCancelled).length,
    adhocSessions: snapshot.sessions.filter((s) => s.patternId === null).length,
    rescheduledSessions: snapshot.sessions.filter((s) => s.wasRescheduledAway).length,
    unitsHeld,
    unitsAttended,
    firstSession: sortedDates[0] ?? null,
    lastSession: sortedDates[sortedDates.length - 1] ?? null,
    termStart: snapshot.calendar.termStart,
    termEnd: snapshot.calendar.termEnd,
    holidays: snapshot.calendar.holidays.size,
    workingSaturdays: snapshot.calendar.workingSaturdays.size,
    section: snapshot.preferences.section,
    batch: snapshot.preferences.batch,
    displayName,
    semesters: snapshot.semesters.length,
    archivedSemesters: snapshot.semesters.filter((s) => s.archived).length,
    currentSemester: snapshot.currentSemester?.label ?? null,
    attendanceStart: snapshot.preferences.attendanceStart,
    writtenBy:
      displayName !== null && displayName.trim().length > 0 ? displayName : BackupCodec.APP_NAME,
    overallPercent: Percent.ofRatio(unitsAttended, unitsHeld),
    isEmpty: snapshot.isEmpty,
  };
}

function failOne(problem: BackupProblem): BackupReadResult {
  return failMany([problem]);
}

function failMany(problems: readonly BackupProblem[]): BackupReadResult {
  if (problems.length === 0) {
    throw new Error('a failed read must carry at least one problem');
  }
  const first = problems[0]!;
  return {
    ok: false,
    problems,
    message: first.message,
    userMessage: BackupMessages.message(first),
    userHint: BackupMessages.hint(first),
    diagnostics: BackupMessages.diagnostics(problems),
  };
}

// ---- WebCrypto SHA-256 Checksum ---------------------------------------------

const CHECKSUM_ALGORITHM = 'SHA-256';

async function sha256Hex(canonical: string): Promise<string> {
  const bytes = new TextEncoder().encode(canonical);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  const view = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < view.length; i++) {
    hex += view[i]!.toString(16).padStart(2, '0');
  }
  return hex;
}

// ---- Migrations (v1 -> v2) --------------------------------------------------

const OLDEST_SUPPORTED_VERSION = 1;
const CURRENT_FORMAT_VERSION = 2;
const V1_SEMESTER_REF = 'm1';

function migrateV1ToV2(payload: ReadonlyMap<string, RawJsonValue>): Map<string, RawJsonValue> {
  const existing = payload.get('semesters');
  if (existing && existing.kind === 'array' && existing.items.length > 0) {
    return new Map(payload);
  }

  const out = new Map(payload);
  const calendarNode = payload.get('calendar');
  let derived: Semester | null = null;
  if (calendarNode && calendarNode.kind === 'object') {
    const startNode = calendarNode.entries.get('termStart');
    const endNode = calendarNode.entries.get('termEnd');
    if (startNode?.kind === 'string' && endNode?.kind === 'string') {
      const start = parseIsoDate(startNode.value);
      const end = parseIsoDate(endNode.value);
      if (start !== null && end !== null) {
        try {
          derived = Semester.spanning(start, end);
        } catch {
          derived = null;
        }
      }
    }
  }

  if (derived === null) {
    out.set('semesters', { kind: 'array', items: [] });
    return out;
  }

  const semWire = jsToRawJson({
    ref: V1_SEMESTER_REF,
    year: derived.year,
    type: derived.type,
    startDate: derived.startDate,
    endDate: derived.endDate,
    archived: derived.archived,
  });
  out.set('semesters', { kind: 'array', items: [semWire] });

  const coursesNode = payload.get('courses');
  if (coursesNode && coursesNode.kind === 'array') {
    const linked = coursesNode.items.map((item): RawJsonValue => {
      if (item.kind !== 'object') return item;
      const archivedNode = item.entries.get('archived');
      const archived = archivedNode?.kind === 'boolean' ? archivedNode.value : false;
      const existingRef = item.entries.get('semesterRef');
      const hasRef = existingRef !== undefined && existingRef.kind !== 'null';
      if (archived || hasRef) return item;
      const nextEntries = new Map(item.entries);
      nextEntries.set('semesterRef', { kind: 'string', value: V1_SEMESTER_REF });
      return { kind: 'object', entries: nextEntries };
    });
    out.set('courses', { kind: 'array', items: linked });
  }
  return out;
}

// ---- Strict RawJson readers -------------------------------------------------

function getReqString(
  obj: ReadonlyMap<string, RawJsonValue>,
  key: string,
  path: string,
): string {
  const v = obj.get(key);
  if (!v || v.kind !== 'string') {
    throw new Error(`Expected string at ${path}.${key}`);
  }
  return v.value;
}

function getOptString(
  obj: ReadonlyMap<string, RawJsonValue>,
  key: string,
  path: string,
): string | null {
  const v = obj.get(key);
  if (!v || v.kind === 'null') return null;
  if (v.kind !== 'string') {
    throw new Error(`Expected string or null at ${path}.${key}`);
  }
  return v.value;
}

function getReqInt(obj: ReadonlyMap<string, RawJsonValue>, key: string, path: string): number {
  const v = obj.get(key);
  if (!v || v.kind !== 'number' || !Number.isInteger(v.value)) {
    throw new Error(`Expected integer at ${path}.${key}`);
  }
  return v.value;
}

function getOptInt(
  obj: ReadonlyMap<string, RawJsonValue>,
  key: string,
  def: number,
  path: string,
): number {
  const v = obj.get(key);
  if (!v) return def;
  if (v.kind !== 'number' || !Number.isInteger(v.value)) {
    throw new Error(`Expected integer at ${path}.${key}`);
  }
  return v.value;
}

function getOptBool(
  obj: ReadonlyMap<string, RawJsonValue>,
  key: string,
  def: boolean,
  path: string,
): boolean {
  const v = obj.get(key);
  if (!v) return def;
  if (v.kind !== 'boolean') {
    throw new Error(`Expected boolean at ${path}.${key}`);
  }
  return v.value;
}

function getReqObj(
  obj: ReadonlyMap<string, RawJsonValue>,
  key: string,
  path: string,
): ReadonlyMap<string, RawJsonValue> {
  const v = obj.get(key);
  if (!v || v.kind !== 'object') {
    throw new Error(`Expected object at ${path}.${key}`);
  }
  return v.entries;
}

function getReqArray(
  obj: ReadonlyMap<string, RawJsonValue>,
  key: string,
  path: string,
): readonly RawJsonValue[] {
  const v = obj.get(key);
  if (!v || v.kind !== 'array') {
    throw new Error(`Expected array at ${path}.${key}`);
  }
  return v.items;
}

function getOptStringArray(
  obj: ReadonlyMap<string, RawJsonValue>,
  key: string,
  path: string,
): string[] {
  const v = obj.get(key);
  if (!v) return [];
  if (v.kind !== 'array') throw new Error(`Expected array at ${path}.${key}`);
  return v.items.map((item, idx) => {
    if (item.kind !== 'string') throw new Error(`Expected string at ${path}.${key}[${idx}]`);
    return item.value;
  });
}

function getOptIntArray(
  obj: ReadonlyMap<string, RawJsonValue>,
  key: string,
  path: string,
): number[] {
  const v = obj.get(key);
  if (!v) return [];
  if (v.kind !== 'array') throw new Error(`Expected array at ${path}.${key}`);
  return v.items.map((item, idx) => {
    if (item.kind !== 'number' || !Number.isInteger(item.value)) {
      throw new Error(`Expected integer at ${path}.${key}[${idx}]`);
    }
    return item.value;
  });
}

interface WirePayload {
  preferences: {
    overallTargetBasisPoints: number;
    courseTargetBasisPoints: number;
    section: string | null;
    batch: string | null;
    displayName: string | null;
    attendanceBasis: string | null;
    joinedOn: string | null;
  };
  calendar: {
    termStart: string;
    termEnd: string;
    holidays: string[];
    workingSaturdays: string[];
  };
  semesters: Array<{
    ref: string;
    year: number;
    type: string;
    startDate: string;
    endDate: string;
    archived: boolean;
  }>;
  courses: Array<{
    ref: string;
    name: string;
    code: string;
    targetBasisPoints: number;
    colorArgb: number;
    archived: boolean;
    semesterRef: string | null;
    instructor: string | null;
  }>;
  patterns: Array<{
    ref: string;
    courseRef: string;
    dayOfWeek: string;
    startHour: number;
    units: number;
    kind: string;
    room: string | null;
    effectiveFrom: string;
    effectiveTo: string | null;
  }>;
  sessions: Array<{
    ref: string;
    courseRef: string;
    patternRef: string | null;
    date: string;
    startHour: number;
    unitsPlanned: number;
    attendedUnits: number[];
    status: string;
    cancellationReason: string | null;
    kind: string;
    room: string | null;
    note: string | null;
    approvedAt: string | null;
    lastEditedAt: string | null;
    movedToRef: string | null;
    movedFromRef: string | null;
  }>;
}

function decodeWirePayload(obj: ReadonlyMap<string, RawJsonValue>): WirePayload {
  const prefObj = getReqObj(obj, 'preferences', 'payload');
  const calObj = getReqObj(obj, 'calendar', 'payload');
  const semNode = obj.get('semesters');
  const semItems = semNode === undefined ? [] : getReqArray(obj, 'semesters', 'payload');
  const courseItems = getReqArray(obj, 'courses', 'payload');
  const patternItems = getReqArray(obj, 'patterns', 'payload');
  const sessionItems = getReqArray(obj, 'sessions', 'payload');

  return {
    preferences: {
      overallTargetBasisPoints: getReqInt(prefObj, 'overallTargetBasisPoints', 'preferences'),
      courseTargetBasisPoints: getReqInt(prefObj, 'courseTargetBasisPoints', 'preferences'),
      section: getOptString(prefObj, 'section', 'preferences'),
      batch: getOptString(prefObj, 'batch', 'preferences'),
      displayName: getOptString(prefObj, 'displayName', 'preferences'),
      attendanceBasis: getOptString(prefObj, 'attendanceBasis', 'preferences'),
      joinedOn: getOptString(prefObj, 'joinedOn', 'preferences'),
    },
    calendar: {
      termStart: getReqString(calObj, 'termStart', 'calendar'),
      termEnd: getReqString(calObj, 'termEnd', 'calendar'),
      holidays: getOptStringArray(calObj, 'holidays', 'calendar'),
      workingSaturdays: getOptStringArray(calObj, 'workingSaturdays', 'calendar'),
    },
    semesters: semItems.map((item, i) => {
      if (item.kind !== 'object') throw new Error(`Expected object at semesters[${i}]`);
      const m = item.entries;
      const p = `semesters[${i}]`;
      return {
        ref: getReqString(m, 'ref', p),
        year: getReqInt(m, 'year', p),
        type: getReqString(m, 'type', p),
        startDate: getReqString(m, 'startDate', p),
        endDate: getReqString(m, 'endDate', p),
        archived: getOptBool(m, 'archived', false, p),
      };
    }),
    courses: courseItems.map((item, i) => {
      if (item.kind !== 'object') throw new Error(`Expected object at courses[${i}]`);
      const m = item.entries;
      const p = `courses[${i}]`;
      return {
        ref: getReqString(m, 'ref', p),
        name: getReqString(m, 'name', p),
        code: getReqString(m, 'code', p),
        targetBasisPoints: getReqInt(m, 'targetBasisPoints', p),
        colorArgb: getOptInt(m, 'colorArgb', 0, p),
        archived: getOptBool(m, 'archived', false, p),
        semesterRef: getOptString(m, 'semesterRef', p),
        instructor: getOptString(m, 'instructor', p),
      };
    }),
    patterns: patternItems.map((item, i) => {
      if (item.kind !== 'object') throw new Error(`Expected object at patterns[${i}]`);
      const m = item.entries;
      const p = `patterns[${i}]`;
      return {
        ref: getReqString(m, 'ref', p),
        courseRef: getReqString(m, 'courseRef', p),
        dayOfWeek: getReqString(m, 'dayOfWeek', p),
        startHour: getReqInt(m, 'startHour', p),
        units: getReqInt(m, 'units', p),
        kind: getReqString(m, 'kind', p),
        room: getOptString(m, 'room', p),
        effectiveFrom: getReqString(m, 'effectiveFrom', p),
        effectiveTo: getOptString(m, 'effectiveTo', p),
      };
    }),
    sessions: sessionItems.map((item, i) => {
      if (item.kind !== 'object') throw new Error(`Expected object at sessions[${i}]`);
      const m = item.entries;
      const p = `sessions[${i}]`;
      return {
        ref: getReqString(m, 'ref', p),
        courseRef: getReqString(m, 'courseRef', p),
        patternRef: getOptString(m, 'patternRef', p),
        date: getReqString(m, 'date', p),
        startHour: getReqInt(m, 'startHour', p),
        unitsPlanned: getReqInt(m, 'unitsPlanned', p),
        attendedUnits: getOptIntArray(m, 'attendedUnits', p),
        status: getReqString(m, 'status', p),
        cancellationReason: getOptString(m, 'cancellationReason', p),
        kind: getReqString(m, 'kind', p),
        room: getOptString(m, 'room', p),
        note: getOptString(m, 'note', p),
        approvedAt: getOptString(m, 'approvedAt', p),
        lastEditedAt: getOptString(m, 'lastEditedAt', p),
        movedToRef: getOptString(m, 'movedToRef', p),
        movedFromRef: getOptString(m, 'movedFromRef', p),
      };
    }),
  };
}

// ---- WireReader -------------------------------------------------------------

class WireReader {
  readonly problems: BackupProblem[] = [];

  identify(refs: readonly string[], kind: string): Map<string, number> {
    const ids = new Map<string, number>();
    for (const ref of refs) {
      if (ref.trim().length === 0) {
        this.problems.push(Problem.malformedField(`${kind}.ref`, 'A ref is blank.'));
      } else if (ids.has(ref)) {
        this.problems.push(Problem.duplicateReference(kind, ref));
      } else {
        ids.set(ref, ids.size + 1);
      }
    }
    return ids;
  }

  calendar(wire: WirePayload['calendar']): AcademicCalendar | null {
    const start = this.date(wire.termStart, 'calendar.termStart');
    if (start === null) return null;
    const end = this.date(wire.termEnd, 'calendar.termEnd');
    if (end === null) return null;
    if (compareIsoDate(end, start) < 0) {
      this.problems.push(
        Problem.invalidValue(
          'calendar.termEnd',
          `the term ends (${end}) before it starts (${start}).`,
        ),
      );
      return null;
    }
    const holidays = this.dates(wire.holidays, 'calendar.holidays');
    if (holidays === null) return null;
    const saturdays = this.dates(wire.workingSaturdays, 'calendar.workingSaturdays');
    if (saturdays === null) return null;
    return new AcademicCalendar({
      termStart: start,
      termEnd: end,
      holidays,
      workingSaturdays: saturdays,
    });
  }

  preferences(wire: WirePayload['preferences']): BackupPreferences | null {
    const overall = this.percent(
      wire.overallTargetBasisPoints,
      'preferences.overallTargetBasisPoints',
    );
    const course = this.percent(
      wire.courseTargetBasisPoints,
      'preferences.courseTargetBasisPoints',
    );
    if (overall === null || course === null) return null;

    let basis: AttendanceBasisName = 'UNIVERSITY';
    if (wire.attendanceBasis !== null) {
      const parsed = this.enumVal(
        wire.attendanceBasis,
        AttendanceBasis.entries,
        'preferences.attendanceBasis',
      );
      if (parsed === null) return null;
      basis = parsed;
    }

    let joinedOn: IsoDate | null = null;
    if (wire.joinedOn !== null && wire.joinedOn.trim().length > 0) {
      const parsed = this.date(wire.joinedOn, 'preferences.joinedOn');
      if (parsed === null) return null;
      joinedOn = parsed;
    }

    const section = wire.section && wire.section.trim().length > 0 ? wire.section : null;
    const batch = wire.batch && wire.batch.trim().length > 0 ? wire.batch : null;
    const displayName =
      wire.displayName && wire.displayName.trim().length > 0 ? wire.displayName.trim() : null;

    return new BackupPreferences({
      overallTarget: overall,
      courseTarget: course,
      section,
      batch,
      displayName,
      attendanceStart: new AttendanceStart(basis, joinedOn),
    });
  }

  semester(
    wire: WirePayload['semesters'][number],
    semesterIds: ReadonlyMap<string, number>,
  ): Semester | null {
    const at = `semesters[${wire.ref}]`;
    const id = semesterIds.get(wire.ref);
    if (id === undefined) return null;
    const type = this.enumVal<SemesterTypeName>(wire.type, SemesterType.entries, `${at}.type`);
    if (type === null) return null;
    const start = this.date(wire.startDate, `${at}.startDate`);
    if (start === null) return null;
    const end = this.date(wire.endDate, `${at}.endDate`);
    if (end === null) return null;
    if (compareIsoDate(end, start) < 0) {
      this.problems.push(
        Problem.invalidValue(
          `${at}.endDate`,
          `the semester ends (${end}) before it starts (${start}).`,
        ),
      );
      return null;
    }
    if (wire.year < Semester.MIN_PLAUSIBLE_YEAR || wire.year > Semester.MAX_PLAUSIBLE_YEAR) {
      this.problems.push(
        Problem.invalidValue(
          `${at}.year`,
          `${wire.year} is not an academic year between ${Semester.MIN_PLAUSIBLE_YEAR} and ${Semester.MAX_PLAUSIBLE_YEAR}.`,
        ),
      );
      return null;
    }
    return new Semester({
      id,
      year: wire.year,
      type,
      startDate: start,
      endDate: end,
      archived: wire.archived,
    });
  }

  checkSemesterTerms(semesters: WirePayload['semesters']): void {
    const seen = new Set<string>();
    for (const wire of semesters) {
      const key = `${wire.year}|${wire.type}`;
      if (seen.has(key)) {
        this.problems.push(
          Problem.invalidValue(
            `semesters[${wire.ref}]`,
            `the ${wire.type.toLowerCase()} semester of ${wire.year} appears more than once; a term can only have one.`,
          ),
        );
      } else {
        seen.add(key);
      }
    }
  }

  course(
    wire: WirePayload['courses'][number],
    courseIds: ReadonlyMap<string, number>,
    semesterIds: ReadonlyMap<string, number>,
  ): Course | null {
    const at = `courses[${wire.ref}]`;
    const id = courseIds.get(wire.ref);
    if (id === undefined) return null;
    const target = this.percent(wire.targetBasisPoints, `${at}.targetBasisPoints`);
    if (target === null) return null;
    let semesterId: number | null = null;
    if (wire.semesterRef !== null) {
      const resolved = this.reference(wire.semesterRef, semesterIds, `${at}.semesterRef`);
      if (resolved === null) return null;
      semesterId = resolved;
    }
    if (wire.name.trim().length === 0) {
      this.problems.push(Problem.invalidValue(`${at}.name`, 'a course must have a name.'));
      return null;
    }
    if (wire.code.trim().length === 0) {
      this.problems.push(Problem.invalidValue(`${at}.code`, 'a course must have a code.'));
      return null;
    }
    return new Course({
      id,
      name: wire.name,
      code: wire.code,
      instructor: wire.instructor?.trim() ? wire.instructor.trim().slice(0, 120) : null,
      targetPercent: target,
      colorArgb: wire.colorArgb,
      archived: wire.archived,
      semesterId,
    });
  }

  pattern(
    wire: WirePayload['patterns'][number],
    patternIds: ReadonlyMap<string, number>,
    courseIds: ReadonlyMap<string, number>,
  ): SessionPattern | null {
    const at = `patterns[${wire.ref}]`;
    const id = patternIds.get(wire.ref);
    if (id === undefined) return null;
    const courseId = this.reference(wire.courseRef, courseIds, `${at}.courseRef`);
    if (courseId === null) return null;
    const day = this.enumVal<DayOfWeek>(wire.dayOfWeek, ALL_DAYS_OF_WEEK, `${at}.dayOfWeek`);
    if (day === null) return null;
    const kind = this.enumVal<SessionKindName>(wire.kind, SessionKind.entries, `${at}.kind`);
    if (kind === null) return null;
    const from = this.date(wire.effectiveFrom, `${at}.effectiveFrom`);
    if (from === null) return null;
    let to: IsoDate | null = null;
    if (wire.effectiveTo !== null) {
      const parsed = this.date(wire.effectiveTo, `${at}.effectiveTo`);
      if (parsed === null) return null;
      to = parsed;
    }
    if (!this.slotFits(wire.startHour, wire.units, at, 'units')) return null;
    if (to !== null && compareIsoDate(to, from) < 0) {
      this.problems.push(
        Problem.invalidValue(
          `${at}.effectiveTo`,
          `the slot is retired on ${to}, before it starts on ${from}.`,
        ),
      );
      return null;
    }
    return new SessionPattern({
      id,
      courseId,
      dayOfWeek: day,
      startHour: wire.startHour,
      units: wire.units,
      kind,
      room: wire.room && wire.room.trim().length > 0 ? wire.room : null,
      effectiveFrom: from,
      effectiveTo: to,
    });
  }

  session(
    wire: WirePayload['sessions'][number],
    sessionIds: ReadonlyMap<string, number>,
    patternIds: ReadonlyMap<string, number>,
    courseIds: ReadonlyMap<string, number>,
  ): ClassSession | null {
    const at = `sessions[${wire.ref}]`;
    const id = sessionIds.get(wire.ref);
    if (id === undefined) return null;
    const courseId = this.reference(wire.courseRef, courseIds, `${at}.courseRef`);
    if (courseId === null) return null;
    const patternId = wire.patternRef !== null ? (patternIds.get(wire.patternRef) ?? null) : null;
    const status = this.enumVal<SessionStatus>(wire.status, SESSION_STATUSES, `${at}.status`);
    if (status === null) return null;
    const kind = this.enumVal<SessionKindName>(wire.kind, SessionKind.entries, `${at}.kind`);
    if (kind === null) return null;
    const date = this.date(wire.date, `${at}.date`);
    if (date === null) return null;
    const approvedAt = this.instant(wire.approvedAt, `${at}.approvedAt`);
    const lastEditedAt = this.instant(wire.lastEditedAt, `${at}.lastEditedAt`);
    let reason: CancellationReason | null = null;
    if (wire.cancellationReason !== null) {
      const parsed = this.enumVal<CancellationReason>(
        wire.cancellationReason,
        CANCELLATION_REASONS,
        `${at}.cancellationReason`,
      );
      if (parsed === null) return null;
      reason = parsed;
    }

    if (!this.slotFits(wire.startHour, wire.unitsPlanned, at, 'unitsPlanned')) return null;

    if (reason !== null && status !== 'CANCELLED') {
      this.problems.push(
        Problem.invalidValue(
          `${at}.cancellationReason`,
          `a class that is ${status} cannot have a cancellation reason (${reason}).`,
        ),
      );
      return null;
    }

    const stray = wire.attendedUnits.filter((u) => u < 0 || u >= wire.unitsPlanned);
    if (stray.length > 0) {
      this.problems.push(
        Problem.invalidValue(
          `${at}.attendedUnits`,
          `hour ${stray.join(', ')} is outside the ${wire.unitsPlanned} hour(s) this class was planned for.`,
        ),
      );
      return null;
    }

    let movedTo: number | null = null;
    if (wire.movedToRef !== null) {
      const resolved = this.reference(wire.movedToRef, sessionIds, `${at}.movedToRef`);
      if (resolved === null) return null;
      movedTo = resolved;
    }
    let movedFrom: number | null = null;
    if (wire.movedFromRef !== null) {
      const resolved = this.reference(wire.movedFromRef, sessionIds, `${at}.movedFromRef`);
      if (resolved === null) return null;
      movedFrom = resolved;
    }

    return new ClassSession({
      id,
      courseId,
      patternId,
      date,
      startHour: wire.startHour,
      unitsPlanned: wire.unitsPlanned,
      unitsMask: UnitMask.of(...wire.attendedUnits),
      status,
      cancellationReason: reason,
      kind,
      room: wire.room && wire.room.trim().length > 0 ? wire.room : null,
      note: wire.note && wire.note.trim().length > 0 ? wire.note : null,
      approvedAt,
      lastEditedAt,
      movedToSessionId: movedTo,
      movedFromSessionId: movedFrom,
    });
  }

  checkReschedules(sessions: WirePayload['sessions']): void {
    const byRef = new Map<string, WirePayload['sessions'][number]>();
    for (const s of sessions) byRef.set(s.ref, s);

    for (const session of sessions) {
      if (session.movedToRef !== null) {
        const target = byRef.get(session.movedToRef);
        if (target) {
          if (target.movedFromRef !== session.ref) {
            this.problems.push(
              Problem.brokenReschedule(
                session.ref,
                `it says it moved to "${session.movedToRef}", but that class does not point back at it (${target.movedFromRef ?? 'nothing'}).`,
              ),
            );
          }
          if (session.status !== 'CANCELLED') {
            this.problems.push(
              Problem.brokenReschedule(
                session.ref,
                `it was moved to "${session.movedToRef}" but is recorded as ${session.status} rather than cancelled, which would count the class twice.`,
              ),
            );
          }
        }
      }
      if (session.movedFromRef !== null) {
        const origin = byRef.get(session.movedFromRef);
        if (origin && origin.movedToRef !== session.ref) {
          this.problems.push(
            Problem.brokenReschedule(
              session.ref,
              `it says it replaced "${session.movedFromRef}", but that class points at ${origin.movedToRef ?? 'nothing'} instead.`,
            ),
          );
        }
      }
    }
  }

  private reference(ref: string, ids: ReadonlyMap<string, number>, path: string): number | null {
    const id = ids.get(ref);
    if (id === undefined) {
      this.problems.push(Problem.danglingReference(path, ref));
      return null;
    }
    return id;
  }

  private date(raw: string, path: string): IsoDate | null {
    const parsed = parseIsoDate(raw);
    if (parsed === null) {
      this.problems.push(Problem.malformedField(path, `"${raw}" is not a date in YYYY-MM-DD form.`));
    }
    return parsed;
  }

  private dates(raw: readonly string[], path: string): IsoDate[] | null {
    const out: IsoDate[] = [];
    let ok = true;
    raw.forEach((text, idx) => {
      const parsed = this.date(text, `${path}[${idx}]`);
      if (parsed === null) ok = false;
      else out.push(parsed);
    });
    return ok ? out : null;
  }

  private instant(raw: string | null, path: string): IsoInstant | null {
    if (raw === null) return null;
    if (parseIsoInstantMs(raw) === null) {
      this.problems.push(Problem.malformedField(path, `"${raw}" is not an ISO-8601 instant.`));
      return null;
    }
    return raw;
  }

  private enumVal<T extends string>(raw: string, values: readonly T[], path: string): T | null {
    if ((values as readonly string[]).includes(raw)) return raw as T;
    this.problems.push(
      Problem.malformedField(path, `"${raw}" is not one of ${values.join(', ')}.`),
    );
    return null;
  }

  private percent(basisPoints: number, path: string): Percent | null {
    if (basisPoints >= 0 && basisPoints <= Percent.BP_FULL) {
      return Percent.ofBasisPoints(basisPoints);
    }
    this.problems.push(
      Problem.invalidValue(
        path,
        `${basisPoints} basis points is not a percentage between 0 and ${Percent.BP_FULL}.`,
      ),
    );
    return null;
  }

  private slotFits(startHour: number, units: number, at: string, field: string): boolean {
    if (units < 1) {
      this.problems.push(
        Problem.invalidValue(`${at}.${field}`, 'a class must last at least an hour.'),
      );
      return false;
    }
    if (units > UnitMask.MAX_UNITS) {
      this.problems.push(
        Problem.invalidValue(
          `${at}.${field}`,
          `${units} hours is longer than the ${UnitMask.MAX_UNITS} a class can be.`,
        ),
      );
      return false;
    }
    if (!TimeGrid.fits(startHour, units)) {
      this.problems.push(
        Problem.invalidValue(
          `${at}.startHour`,
          `a ${units}-hour class starting at ${startHour} does not fit the ${TimeGrid.FIRST_START_HOUR}–${TimeGrid.LAST_END_HOUR} teaching day.`,
        ),
      );
      return false;
    }
    return true;
  }
}

// ---- BackupCodec ------------------------------------------------------------

export const BackupCodec = {
  FORMAT_VERSION: CURRENT_FORMAT_VERSION,
  OLDEST_SUPPORTED_VERSION,
  APP_NAME: 'Attendo',
  MIME_TYPE: 'application/json',
  FILE_EXTENSION: 'json',

  suggestedFileName(on: IsoDate): string {
    return `attendo-backup-${on}.json`;
  },

  async encode(
    snapshot: BackupSnapshot,
    appVersionName: string,
    appVersionCode: number,
    exportedAt: IsoInstant,
    pretty = true,
  ): Promise<string> {
    const s = snapshot.normalised();
    const payloadObj = {
      preferences: {
        overallTargetBasisPoints: s.preferences.overallTarget.basisPoints,
        courseTargetBasisPoints: s.preferences.courseTarget.basisPoints,
        section: s.preferences.section,
        batch: s.preferences.batch,
        displayName: s.preferences.displayName,
        attendanceBasis: s.preferences.attendanceStart.basis,
        joinedOn: s.preferences.attendanceStart.joinedOn,
      },
      calendar: {
        termStart: s.calendar.termStart,
        termEnd: s.calendar.termEnd,
        holidays: Array.from(s.calendar.holidays).sort(compareIsoDate),
        workingSaturdays: Array.from(s.calendar.workingSaturdays).sort(compareIsoDate),
      },
      semesters: s.semesters.map((sem) => ({
        ref: `m${sem.id}`,
        year: sem.year,
        type: sem.type,
        startDate: sem.startDate,
        endDate: sem.endDate,
        archived: sem.archived,
      })),
      courses: s.courses.map((c) => ({
        ref: `c${c.id}`,
        name: c.name,
        code: c.code,
        targetBasisPoints: c.targetPercent.basisPoints,
        colorArgb: c.colorArgb,
        archived: c.archived,
        semesterRef: c.semesterId !== null ? `m${c.semesterId}` : null,
        instructor: c.instructor ?? null,
      })),
      patterns: s.patterns.map((p) => ({
        ref: `p${p.id}`,
        courseRef: `c${p.courseId}`,
        dayOfWeek: p.dayOfWeek,
        startHour: p.startHour,
        units: p.units,
        kind: p.kind,
        room: p.room,
        effectiveFrom: p.effectiveFrom,
        effectiveTo: p.effectiveTo,
      })),
      sessions: s.sessions.map((sess) => ({
        ref: `s${sess.id}`,
        courseRef: `c${sess.courseId}`,
        patternRef: sess.patternId !== null ? `p${sess.patternId}` : null,
        date: sess.date,
        startHour: sess.startHour,
        unitsPlanned: sess.unitsPlanned,
        attendedUnits: sess.unitsMask.attendedIndices(sess.unitsPlanned),
        status: sess.status,
        cancellationReason: sess.cancellationReason,
        kind: sess.kind,
        room: sess.room,
        note: sess.note,
        approvedAt: sess.approvedAt,
        lastEditedAt: sess.lastEditedAt,
        movedToRef: sess.movedToSessionId !== null ? `s${sess.movedToSessionId}` : null,
        movedFromRef: sess.movedFromSessionId !== null ? `s${sess.movedFromSessionId}` : null,
      })),
    };

    const canonicalPayload = CanonicalJson.stringifyValue(payloadObj);
    const checksumValue = await sha256Hex(canonicalPayload);

    const envelope = {
      formatVersion: CURRENT_FORMAT_VERSION,
      app: {
        name: BackupCodec.APP_NAME,
        versionName: appVersionName,
        versionCode: appVersionCode,
      },
      exportedAt,
      checksum: {
        algorithm: CHECKSUM_ALGORITHM,
        value: checksumValue,
      },
      payload: payloadObj,
    };

    return pretty ? JSON.stringify(envelope, null, 2) : JSON.stringify(envelope);
  },

  async decode(text: string): Promise<BackupReadResult> {
    let root: RawJsonValue;
    try {
      root = parseRawJson(text);
    } catch (err) {
      return failOne(Problem.notJson(err instanceof Error ? err.message : 'Unreadable.'));
    }

    if (root.kind !== 'object') {
      return failOne(Problem.notABackup('Its top level is not a JSON object.'));
    }

    const versionNode = root.entries.get('formatVersion');
    if (
      !versionNode ||
      versionNode.kind !== 'number' ||
      !Number.isInteger(versionNode.value)
    ) {
      return failOne(Problem.notABackup('It has no numeric "formatVersion" field.'));
    }
    const version = versionNode.value;

    if (version < OLDEST_SUPPORTED_VERSION || version > CURRENT_FORMAT_VERSION) {
      return failOne(
        Problem.unsupportedFormatVersion(
          version,
          OLDEST_SUPPORTED_VERSION,
          CURRENT_FORMAT_VERSION,
        ),
      );
    }

    // Envelope structure check
    let appVersionName: string;
    let appVersionCode: number;
    let exportedAtRaw: string;
    let checksumAlgorithm: string;
    let checksumValue: string;
    let payloadNode: RawJsonValue;
    try {
      const appObj = getReqObj(root.entries, 'app', 'envelope');
      getReqString(appObj, 'name', 'app');
      appVersionName = getReqString(appObj, 'versionName', 'app');
      appVersionCode = getReqInt(appObj, 'versionCode', 'app');
      exportedAtRaw = getReqString(root.entries, 'exportedAt', 'envelope');
      const checksumObj = getReqObj(root.entries, 'checksum', 'envelope');
      checksumAlgorithm = getReqString(checksumObj, 'algorithm', 'checksum');
      checksumValue = getReqString(checksumObj, 'value', 'checksum');
      const rawPayload = root.entries.get('payload');
      if (!rawPayload || rawPayload.kind !== 'object') {
        throw new Error('Missing or non-object payload.');
      }
      payloadNode = rawPayload;
    } catch (err) {
      return failOne(Problem.notABackup(err instanceof Error ? err.message : 'Invalid envelope.'));
    }

    // Pre-migration checksum verification
    if (checksumAlgorithm.toUpperCase() !== CHECKSUM_ALGORITHM) {
      return failOne(Problem.unknownChecksumAlgorithm(checksumAlgorithm));
    }
    const actualChecksum = await sha256Hex(CanonicalJson.stringify(payloadNode));
    if (actualChecksum.toLowerCase() !== checksumValue.toLowerCase()) {
      return failOne(Problem.checksumMismatch(checksumValue, actualChecksum));
    }

    // Migrate payload forward
    let migratedEntries: ReadonlyMap<string, RawJsonValue> = payloadNode.entries;
    if (version === 1) {
      migratedEntries = migrateV1ToV2(migratedEntries);
    }

    // Decode wire payload
    let wirePayload: WirePayload;
    try {
      wirePayload = decodeWirePayload(migratedEntries);
    } catch (err) {
      return failOne(
        Problem.malformedField('payload', err instanceof Error ? err.message : 'Invalid payload.'),
      );
    }

    if (parseIsoInstantMs(exportedAtRaw) === null) {
      return failOne(
        Problem.malformedField(
          'exportedAt',
          `"${exportedAtRaw}" is not an ISO-8601 instant.`,
        ),
      );
    }

    const reader = new WireReader();
    const semesterIds = reader.identify(
      wirePayload.semesters.map((s) => s.ref),
      'semester',
    );
    const courseIds = reader.identify(
      wirePayload.courses.map((c) => c.ref),
      'course',
    );
    const patternIds = reader.identify(
      wirePayload.patterns.map((p) => p.ref),
      'pattern',
    );
    const sessionIds = reader.identify(
      wirePayload.sessions.map((s) => s.ref),
      'session',
    );

    const orphanPatternRefs = Array.from(
      new Set(
        wirePayload.sessions
          .map((s) => s.patternRef)
          .filter((r): r is string => r !== null && !patternIds.has(r)),
      ),
    ).sort(compareStr);
    const allPatternIds = new Map(patternIds);
    orphanPatternRefs.forEach((ref, idx) => {
      allPatternIds.set(ref, patternIds.size + 1 + idx);
    });

    const calendar = reader.calendar(wirePayload.calendar);
    const preferences = reader.preferences(wirePayload.preferences);
    const semesters = wirePayload.semesters.map((s) => reader.semester(s, semesterIds));
    const courses = wirePayload.courses.map((c) => reader.course(c, courseIds, semesterIds));
    const patterns = wirePayload.patterns.map((p) => reader.pattern(p, patternIds, courseIds));
    const sessions = wirePayload.sessions.map((s) =>
      reader.session(s, sessionIds, allPatternIds, courseIds),
    );
    reader.checkReschedules(wirePayload.sessions);
    reader.checkSemesterTerms(wirePayload.semesters);

    if (reader.problems.length > 0) {
      return failMany(reader.problems);
    }

    if (
      calendar === null ||
      preferences === null ||
      semesters.some((s) => s === null) ||
      courses.some((c) => c === null) ||
      patterns.some((p) => p === null) ||
      sessions.some((s) => s === null)
    ) {
      return failOne(Problem.notABackup('Its contents could not be reconstructed.'));
    }

    const meta: BackupMeta = {
      formatVersion: CURRENT_FORMAT_VERSION,
      appVersionName,
      appVersionCode,
      exportedAt: exportedAtRaw,
      originalFormatVersion: version,
    };
    const snapshot = new BackupSnapshot({
      courses: courses.filter((c): c is Course => c !== null),
      patterns: patterns.filter((p): p is SessionPattern => p !== null),
      sessions: sessions.filter((s): s is ClassSession => s !== null),
      calendar,
      preferences,
      semesters: semesters.filter((s): s is Semester => s !== null),
    });

    return {
      ok: true,
      backup: {
        meta,
        snapshot,
        summary: buildSummary(meta, snapshot),
      },
    };
  },
} as const;
