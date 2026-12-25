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
import type { AttendoDb, SyncStateRecord } from './db';

export interface BackupServiceOptions {
  readonly db: AttendoDb;
  readonly nowMs?: () => number;
  readonly onSyncWake?: () => void;
}

export interface ImportBackupOptions {
  readonly ownerUserId?: string;
  readonly maxKnownRemoteMs?: number | null;
}

export type ImportBackupResult =
  | { readonly ok: true; readonly coursesCount: number; readonly sessionsCount: number }
  | { readonly ok: false; readonly problems: readonly BackupProblem[] };

export interface ExportCsvScope {
  readonly semesterId?: number;
  readonly window?: AttendanceWindow;
}

export interface BackupService {
  exportBackupJson(): Promise<string>;
  importBackupJson(rawJson: string, options?: ImportBackupOptions): Promise<ImportBackupResult>;
  undoLastRestore(ownerUserId?: string): Promise<boolean>;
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
            })),
          ...oldSessions
            .filter((r) => r.cloudId !== null)
            .map((r) => ({
              cloudId: r.cloudId!,
              table: 'sessions' as const,
              userId: ownerUserId,
              deletedAtMs: ts,
              clientUpdatedAt: ts,
            })),
        ];
        if (tombs.length > 0) {
          await db.syncTombstones.bulkPut(tombs);
        }

        await Promise.all([
          db.semesters.clear(),
          db.courses.clear(),
          db.patterns.clear(),
          db.sessions.clear(),
        ]);

        const semIdMap = new Map<number, number>();
        for (const s of snapshot.semesters) {
          const newId = (await db.semesters.add({
            cloudId: null,
            year: s.year,
            type: s.type,
            startDate: s.startDate,
            endDate: s.endDate,
            archived: s.archived,
            clientUpdatedAt: ts,
          })) as number;
          semIdMap.set(s.id, newId);
        }

        const courseIdMap = new Map<number, number>();
        for (const c of snapshot.courses) {
          const newId = (await db.courses.add({
            cloudId: null,
            semesterId: c.semesterId !== null ? (semIdMap.get(c.semesterId) ?? null) : null,
            name: c.name,
            code: c.code,
            targetBasisPoints: c.targetPercent.basisPoints,
            colorArgb: c.colorArgb,
            archived: c.archived,
            clientUpdatedAt: ts,
          })) as number;
          courseIdMap.set(c.id, newId);
        }

        const patternIdMap = new Map<number, number>();
        for (const p of snapshot.patterns) {
          const mappedCourseId = courseIdMap.get(p.courseId);
          if (mappedCourseId === undefined) continue;
          const newId = (await db.patterns.add({
            cloudId: null,
            courseId: mappedCourseId,
            dayOfWeek: p.dayOfWeek,
            startHour: p.startHour,
            units: p.units,
            kind: p.kind,
            room: p.room,
            effectiveFrom: p.effectiveFrom,
            effectiveTo: p.effectiveTo,
            clientUpdatedAt: ts,
          })) as number;
          patternIdMap.set(p.id, newId);
        }

        // Preserve retired/orphan patternIds as negative IDs distinct from null (ADHOC)
        const orphanPatternMap = new Map<number, number>();
        let nextOrphanId = -1;
        const sessionIdMap = new Map<number, number>();
        for (const s of snapshot.sessions) {
          const mappedCourseId = courseIdMap.get(s.courseId);
          if (mappedCourseId === undefined) continue;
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
          const newId = (await db.sessions.add({
            cloudId: null,
            courseId: mappedCourseId,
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
            movedToSessionId: null,
            movedFromSessionId: null,
            clientUpdatedAt: ts,
          })) as number;
          sessionIdMap.set(s.id, newId);
        }

        // Second pass to restore reschedule links
        for (const s of snapshot.sessions) {
          const newId = sessionIdMap.get(s.id);
          if (newId === undefined) continue;
          const movedTo = s.movedToSessionId !== null ? (sessionIdMap.get(s.movedToSessionId) ?? null) : null;
          const movedFrom =
            s.movedFromSessionId !== null ? (sessionIdMap.get(s.movedFromSessionId) ?? null) : null;
          if (movedTo !== null || movedFrom !== null) {
            await db.sessions.update(newId, {
              movedToSessionId: movedTo,
              movedFromSessionId: movedFrom,
            });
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
        });

        const syncState = (await db.syncState.get('singleton')) ?? defaultSyncState();
        await db.syncState.put({
          ...syncState,
          lastWriteMillis: Math.max(syncState.lastWriteMillis, ts),
        });
      },
    );
  }

  return {
    async exportBackupJson(): Promise<string> {
      const snapshot = await buildSnapshotFromDb();
      return BackupCodec.encode(snapshot, 'web-0.1.0', 1, formatIsoInstant(nowMs()));
    },

    async importBackupJson(
      rawJson: string,
      importOpts: ImportBackupOptions = {},
    ): Promise<ImportBackupResult> {
      const decoded = await BackupCodec.decode(rawJson);
      if (!decoded.ok) {
        return { ok: false, problems: decoded.problems };
      }

      // Save SafetySnapshot for single-step undo before mutating DB
      const preRestoreJson = await this.exportBackupJson();
      await db.safetySnapshot.put({
        id: 'latest',
        payloadJson: preRestoreJson,
        createdAtMs: nowMs(),
      });

      const syncState = await db.syncState.get('singleton');
      const ownerUserId = importOpts.ownerUserId ?? syncState?.ownerUserId ?? '';
      const ts = AttendanceSyncPolicy.effectiveMergeTimestamp(
        Math.max(nowMs(), (syncState?.lastWriteMillis ?? 0) + 1),
        importOpts.maxKnownRemoteMs ?? null,
      );

      await replaceDbWithSnapshot(decoded.backup.snapshot, ts, ownerUserId);
      options.onSyncWake?.();

      return {
        ok: true,
        coursesCount: decoded.backup.snapshot.courses.length,
        sessionsCount: decoded.backup.snapshot.sessions.length,
      };
    },

    async undoLastRestore(ownerUserId?: string): Promise<boolean> {
      const saved = await db.safetySnapshot.get('latest');
      if (!saved) return false;
      const decoded = await BackupCodec.decode(saved.payloadJson);
      if (!decoded.ok) return false;

      const syncState = await db.syncState.get('singleton');
      const ts = Math.max(nowMs(), (syncState?.lastWriteMillis ?? 0) + 1);
      await replaceDbWithSnapshot(
        decoded.backup.snapshot,
        ts,
        ownerUserId ?? syncState?.ownerUserId ?? '',
      );
      await db.safetySnapshot.delete('latest');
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
