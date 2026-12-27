import {
  AcademicCalendar,
  AttendanceCsv,
  AttendanceStart,
  AttendanceSyncPolicy,
  AttendanceWindow,
  BackupCodec,
  BackupPreferences,
  BackupSnapshot,
  ClassSession,
  Course,
  Percent,
  Semester,
  SessionPattern,
  UnitMask,
  formatIsoInstant,
  type BackupProblem,
} from '../core';
import type { AttendoDb, SessionRecord, SyncStateRecord } from './db';

export interface BackupServiceOptions {
  readonly db: AttendoDb;
  readonly nowMs?: () => number;
  readonly onSyncWake?: () => void;
}

export interface ImportBackupOptions {
  readonly ownerUserId?: string;
  readonly maxKnownRemoteMs?: number | null;
  /** Optional already-decoded snapshot (avoids double SHA-256 + decode on confirm). */
  readonly predecodedSnapshot?: BackupSnapshot;
  /** Optional hook to pause/drain sync during restore and resume afterward. */
  readonly beforeReplace?: () => Promise<void>;
  readonly afterReplace?: () => Promise<void> | void;
}

export type ImportBackupResult =
  | { readonly ok: true; readonly coursesCount: number; readonly sessionsCount: number }
  | { readonly ok: false; readonly problems: readonly BackupProblem[] };

export interface ExportCsvScope {
  readonly semesterId?: number;
  readonly window?: AttendanceWindow;
}

export interface UndoRestoreOptions {
  readonly ownerUserId?: string;
  readonly beforeReplace?: () => Promise<void>;
  readonly afterReplace?: () => Promise<void> | void;
}

export interface BackupService {
  exportBackupJson(): Promise<string>;
  importBackupJson(rawJson: string, options?: ImportBackupOptions): Promise<ImportBackupResult>;
  undoLastRestore(ownerUserId?: string, options?: UndoRestoreOptions): Promise<boolean>;
  exportCsv(scope?: ExportCsvScope): Promise<string>;
}

function defaultSyncState(): SyncStateRecord {
  return {
    id: 'singleton',
    ownerUserId: null,
    ownerTerminated: false,
    loggedOutEditsForUserId: null,
    cursor: 0,
    initialPushDone: false,
    lastSyncedAtMs: null,
    lastWriteMillis: 0,
    lastAccountPushedAt: null,
    lastAccountRemoteAt: null,
  };
}

export function createBackupService(options: BackupServiceOptions): BackupService {
  const { db } = options;
  const nowMs = options.nowMs ?? (() => Date.now());

  async function buildSnapshotFromDb(): Promise<BackupSnapshot> {
    const [semRows, courseRows, patternRows, sessionRows, settings] = await Promise.all([
      db.semesters.toArray(),
      db.courses.toArray(),
      db.patterns.toArray(),
      db.sessions.toArray(),
      db.settings.get('singleton'),
    ]);

    const semesters = semRows.map(
      (s) =>
        new Semester({
          id: s.id ?? 0,
          year: s.year,
          type: s.type,
          startDate: s.startDate,
          endDate: s.endDate,
          archived: s.archived,
        }),
    );

    const courses = courseRows.map(
      (c) =>
        new Course({
          id: c.id ?? 0,
          semesterId: c.semesterId,
          name: c.name,
          code: c.code,
          instructor: c.instructor ?? null,
          targetPercent: Percent.ofBasisPoints(c.targetBasisPoints),
          colorArgb: c.colorArgb,
          archived: c.archived,
        }),
    );

    const patterns = patternRows.map(
      (p) =>
        new SessionPattern({
          id: p.id ?? 0,
          courseId: p.courseId,
          dayOfWeek: p.dayOfWeek,
          startHour: p.startHour,
          units: p.units,
          kind: p.kind,
          room: p.room,
          effectiveFrom: p.effectiveFrom,
          effectiveTo: p.effectiveTo,
        }),
    );

    const sessions = sessionRows.map(
      (s) =>
        new ClassSession({
          id: s.id ?? 0,
          courseId: s.courseId,
          patternId: s.patternId,
          date: s.date,
          startHour: s.startHour,
          unitsPlanned: s.unitsPlanned,
          unitsMask: new UnitMask(s.unitsMaskBits).clampedTo(s.unitsPlanned),
          status: s.status,
          cancellationReason: s.cancellationReason,
          kind: s.kind,
          room: s.room,
          note: s.note,
          approvedAt: s.approvedAt,
          lastEditedAt: s.lastEditedAt,
          movedToSessionId: s.movedToSessionId,
          movedFromSessionId: s.movedFromSessionId,
        }),
    );

    const calendar = settings
      ? new AcademicCalendar({
          termStart: settings.termStart,
          termEnd: settings.termEnd,
          holidays: new Set(settings.holidays),
          workingSaturdays: new Set(settings.workingSaturdays),
        })
      : AcademicCalendar.DEFAULT_2026_27;

    const preferences = settings
      ? new BackupPreferences({
          overallTarget: Percent.ofBasisPoints(settings.overallTargetBp),
          courseTarget: Percent.ofBasisPoints(settings.defaultTargetBp),
          section: settings.section,
          batch: settings.batch,
          displayName: settings.displayName,
          attendanceStart: new AttendanceStart(settings.attendanceBasis, settings.joinedOn),
        })
      : new BackupPreferences();

    return new BackupSnapshot({
      semesters,
      courses,
      patterns,
      sessions,
      calendar,
      preferences,
    });
  }

  async function replaceDbWithSnapshot(
    snapshot: BackupSnapshot,
    ts: number,
    ownerUserId: string,
  ): Promise<void> {
    await db.transaction(
      'rw',
      [
        db.semesters,
        db.courses,
        db.patterns,
        db.sessions,
        db.settings,
        db.syncTombstones,
        db.syncState,
      ],
      async () => {
        // Tombstone every existing cloud row before replacing local tables
        const [oldSems, oldCourses, oldPatterns, oldSessions] = await Promise.all([
          db.semesters.toArray(),
          db.courses.toArray(),
          db.patterns.toArray(),
          db.sessions.toArray(),
        ]);
        const oldCourseCloudMap = new Map<number, string>();
        for (const c of oldCourses) {
          if (c.id !== undefined && c.cloudId) oldCourseCloudMap.set(c.id, c.cloudId);
        }
        const tombs = [
          ...oldSems
            .filter((r) => r.cloudId !== null)
            .map((r) => ({
              cloudId: r.cloudId!,
              table: 'semesters' as const,
              userId: ownerUserId,
              deletedAtMs: ts,
              clientUpdatedAt: ts,
            })),
          ...oldCourses
            .filter((r) => r.cloudId !== null)
            .map((r) => ({
              cloudId: r.cloudId!,
              table: 'courses' as const,
              userId: ownerUserId,
              deletedAtMs: ts,
              clientUpdatedAt: ts,
            })),
          ...oldPatterns
            .filter((r) => r.cloudId !== null)
            .map((r) => ({
              cloudId: r.cloudId!,
              table: 'patterns' as const,
              userId: ownerUserId,
              deletedAtMs: ts,
              clientUpdatedAt: ts,
              parentCloudId: oldCourseCloudMap.get(r.courseId) ?? null,
            })),
          ...oldSessions
            .filter((r) => r.cloudId !== null)
            .map((r) => ({
              cloudId: r.cloudId!,
              table: 'sessions' as const,
              userId: ownerUserId,
              deletedAtMs: ts,
              clientUpdatedAt: ts,
              parentCloudId: oldCourseCloudMap.get(r.courseId) ?? null,
            })),
        ];
        if (tombs.length > 0) {
          await db.syncTombstones.bulkPut(tombs);
        }

        const prevSettings = await db.settings.get('singleton');
        await Promise.all([
          db.semesters.clear(),
          db.courses.clear(),
          db.patterns.clear(),
          db.sessions.clear(),
        ]);

        // Bulk-insert semesters
        const semIdMap = new Map<number, number>();
        if (snapshot.semesters.length > 0) {
          const semKeys = (await db.semesters.bulkAdd(
            snapshot.semesters.map((s) => ({
              cloudId: null,
              year: s.year,
              type: s.type,
              startDate: s.startDate,
              endDate: s.endDate,
              archived: s.archived,
              clientUpdatedAt: ts,
            })),
            { allKeys: true },
          )) as number[];
          snapshot.semesters.forEach((s, i) => {
            if (semKeys[i] !== undefined) semIdMap.set(s.id, semKeys[i]);
          });
        }

        // Bulk-insert courses
        const courseIdMap = new Map<number, number>();
        if (snapshot.courses.length > 0) {
          const courseKeys = (await db.courses.bulkAdd(
            snapshot.courses.map((c) => ({
              cloudId: null,
              semesterId: c.semesterId !== null ? (semIdMap.get(c.semesterId) ?? null) : null,
              name: c.name,
              code: c.code,
              instructor: c.instructor ?? null,
              targetBasisPoints: c.targetPercent.basisPoints,
              colorArgb: c.colorArgb,
              archived: c.archived,
              clientUpdatedAt: ts,
            })),
            { allKeys: true },
          )) as number[];
          snapshot.courses.forEach((c, i) => {
            if (courseKeys[i] !== undefined) courseIdMap.set(c.id, courseKeys[i]);
          });
        }

        // Bulk-insert patterns
        const patternIdMap = new Map<number, number>();
        const validPatterns = snapshot.patterns.filter((p) => courseIdMap.has(p.courseId));
        if (validPatterns.length > 0) {
          const patKeys = (await db.patterns.bulkAdd(
            validPatterns.map((p) => ({
              cloudId: null,
              courseId: courseIdMap.get(p.courseId)!,
              dayOfWeek: p.dayOfWeek,
              startHour: p.startHour,
              units: p.units,
              kind: p.kind,
              room: p.room,
              effectiveFrom: p.effectiveFrom,
              effectiveTo: p.effectiveTo,
              clientUpdatedAt: ts,
            })),
            { allKeys: true },
          )) as number[];
          validPatterns.forEach((p, i) => {
            if (patKeys[i] !== undefined) patternIdMap.set(p.id, patKeys[i]);
          });
        }

        // Bulk-insert sessions (preserving retired/orphan patternIds as negative IDs)
        const orphanPatternMap = new Map<number, number>();
        let nextOrphanId = -1;
        const sessionIdMap = new Map<number, number>();
        const validSessions = snapshot.sessions.filter((s) => courseIdMap.has(s.courseId));
        if (validSessions.length > 0) {
          const sessionRecords = validSessions.map((s) => {
            let mappedPatternId: number | null = null;
            if (s.patternId !== null) {
              const live = patternIdMap.get(s.patternId);
              if (live !== undefined) {
                mappedPatternId = live;
              } else {
                let neg = orphanPatternMap.get(s.patternId);
                if (neg === undefined) {
                  neg = nextOrphanId--;
                  orphanPatternMap.set(s.patternId, neg);
                }
                mappedPatternId = neg;
              }
            }
            return {
              cloudId: null,
              courseId: courseIdMap.get(s.courseId)!,
              patternId: mappedPatternId,
              date: s.date,
              startHour: s.startHour,
              unitsPlanned: s.unitsPlanned,
              unitsMaskBits: s.unitsMask.clampedTo(s.unitsPlanned).bits,
              status: s.status,
              cancellationReason: s.cancellationReason,
              kind: s.kind,
              room: s.room,
              note: s.note,
              approvedAt: s.approvedAt,
              lastEditedAt: s.lastEditedAt,
              movedToSessionId: null as number | null,
              movedFromSessionId: null as number | null,
              clientUpdatedAt: ts,
            };
          });
          const sesKeys = (await db.sessions.bulkAdd(sessionRecords, { allKeys: true })) as number[];
          validSessions.forEach((s, i) => {
            if (sesKeys[i] !== undefined) sessionIdMap.set(s.id, sesKeys[i]);
          });

          // Batched second pass to restore reschedule links
          const linkedUpdates: SessionRecord[] = [];
          for (let i = 0; i < validSessions.length; i += 1) {
            const s = validSessions[i]!;
            const newId = sesKeys[i];
            const baseRecord = sessionRecords[i];
            if (newId === undefined || !baseRecord) continue;
            const movedTo =
              s.movedToSessionId !== null ? (sessionIdMap.get(s.movedToSessionId) ?? null) : null;
            const movedFrom =
              s.movedFromSessionId !== null
                ? (sessionIdMap.get(s.movedFromSessionId) ?? null)
                : null;
            if (movedTo === null && movedFrom === null) continue;
            linkedUpdates.push({
              ...baseRecord,
              id: newId,
              movedToSessionId: movedTo,
              movedFromSessionId: movedFrom,
            });
          }
          if (linkedUpdates.length > 0) {
            await db.sessions.bulkPut(linkedUpdates);
          }
        }

        const activeSem = snapshot.currentSemester;
        await db.settings.put({
          id: 'singleton',
          overallTargetBp: snapshot.preferences.overallTarget.basisPoints,
          defaultTargetBp: snapshot.preferences.courseTarget.basisPoints,
          termStart: snapshot.calendar.termStart,
          termEnd: snapshot.calendar.termEnd,
          holidays: [...snapshot.calendar.holidays],
          workingSaturdays: [...snapshot.calendar.workingSaturdays],
          section: snapshot.preferences.section,
          batch: snapshot.preferences.batch,
          displayName: snapshot.preferences.displayName,
          attendanceBasis: snapshot.preferences.attendanceStart.basis,
          joinedOn: snapshot.preferences.attendanceStart.joinedOn,
          clientUpdatedAt: ts,
          activeSemesterId: activeSem ? (semIdMap.get(activeSem.id) ?? null) : null,
          appliedTimetableSequence: prevSettings?.appliedTimetableSequence ?? null,
          dismissedMigrationNoticeKey: prevSettings?.dismissedMigrationNoticeKey ?? null,
        });

        const syncState = (await db.syncState.get('singleton')) ?? defaultSyncState();
        await db.syncState.put({
          ...syncState,
          lastWriteMillis: Math.max(syncState.lastWriteMillis, ts),
        });
      },
    );
  }

  async function exportBackupJson(): Promise<string> {
    const snapshot = await buildSnapshotFromDb();
    return BackupCodec.encode(snapshot, 'web-0.1.0', 1, formatIsoInstant(nowMs()));
  }

  return {
    exportBackupJson,

    async importBackupJson(
      rawJson: string,
      importOpts: ImportBackupOptions = {},
    ): Promise<ImportBackupResult> {
      let snapshot = importOpts.predecodedSnapshot;
      if (!snapshot) {
        const decoded = await BackupCodec.decode(rawJson);
        if (!decoded.ok) {
          return { ok: false, problems: decoded.problems };
        }
        snapshot = decoded.backup.snapshot;
      }

      await importOpts.beforeReplace?.();
      try {
        // Save SafetySnapshot for single-step undo before mutating DB whenever local DB has data
        const existingCount =
          (await db.semesters.count()) +
          (await db.courses.count()) +
          (await db.patterns.count()) +
          (await db.sessions.count());
        if (existingCount > 0) {
          const preRestoreJson = await exportBackupJson();
          await db.safetySnapshot.put({
            id: 'latest',
            payloadJson: preRestoreJson,
            createdAtMs: nowMs(),
          });
        }

        const syncState = await db.syncState.get('singleton');
        const ownerUserId = importOpts.ownerUserId ?? syncState?.ownerUserId ?? '';
        const ts = AttendanceSyncPolicy.effectiveMergeTimestamp(
          Math.max(nowMs(), (syncState?.lastWriteMillis ?? 0) + 1),
          importOpts.maxKnownRemoteMs ?? null,
        );

        await replaceDbWithSnapshot(snapshot, ts, ownerUserId);
      } finally {
        await importOpts.afterReplace?.();
      }
      options.onSyncWake?.();

      return {
        ok: true,
        coursesCount: snapshot.courses.length,
        sessionsCount: snapshot.sessions.length,
      };
    },

    async undoLastRestore(
      ownerUserId?: string,
      undoOpts: UndoRestoreOptions = {},
    ): Promise<boolean> {
      const saved = await db.safetySnapshot.get('latest');
      if (!saved) return false;
      const decoded = await BackupCodec.decode(saved.payloadJson);
      if (!decoded.ok) return false;

      await undoOpts.beforeReplace?.();
      try {
        const syncState = await db.syncState.get('singleton');
        const ts = Math.max(nowMs(), (syncState?.lastWriteMillis ?? 0) + 1);
        await replaceDbWithSnapshot(
          decoded.backup.snapshot,
          ts,
          undoOpts.ownerUserId ?? ownerUserId ?? syncState?.ownerUserId ?? '',
        );
        await db.safetySnapshot.delete('latest');
      } finally {
        await undoOpts.afterReplace?.();
      }
      options.onSyncWake?.();
      return true;
    },

    async exportCsv(scope?: ExportCsvScope): Promise<string> {
      const snapshot = await buildSnapshotFromDb();
      if (scope?.semesterId !== undefined) {
        const sem = snapshot.semesters.find((s) => s.id === scope.semesterId);
        if (sem) {
          const window = scope.window ?? snapshot.preferences.attendanceStart.windowIn(sem);
          return AttendanceCsv.exportForSemester(snapshot, sem, window);
        }
      }
      return AttendanceCsv.export(snapshot);
    },
  };
}
