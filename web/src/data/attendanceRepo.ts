import { adoptLegacyCourses, DEFAULT_SETTINGS, pruneDrafts, readScope, scopeTables } from './attendanceScope';
import {
  AcademicCalendar,
  ClassSession,
  SessionGenerator,
  SessionOps,
  SessionPattern,
  TimeGrid,
  UnitMask,
  compareIsoDate,
  formatIsoInstant,
  minIsoDate,
  maxIsoDate,
  type CancellationReason,
  type DayOfWeek,
  type IsoDate,
  type SemesterTypeName,
  type SessionKindName,
} from '../core';
import type {
  AttendoDb,
  CourseRecord,
  PatternRecord,
  SemesterRecord,
  SessionRecord,
  SyncStateRecord,
} from './db';

export interface AttendanceRepoOptions {
  readonly nowMs?: () => number;
  readonly onSyncWake?: () => void;
  readonly debounceMs?: number;
}

export interface CreateSemesterInput {
  readonly year: number;
  readonly type: SemesterTypeName;
  readonly startDate: IsoDate;
  readonly endDate: IsoDate;
  readonly archived?: boolean;
}

export interface CreateCourseInput {
  readonly semesterId: number | null;
  readonly name: string;
  readonly code: string;
  readonly instructor?: string | null;
  readonly targetBasisPoints: number;
  readonly colorArgb: number;
  readonly archived?: boolean;
}

export interface CreatePatternInput {
  readonly courseId: number;
  readonly dayOfWeek: DayOfWeek;
  readonly startHour: number;
  readonly units: number;
  readonly kind: SessionKindName;
  readonly room: string | null;
  readonly effectiveFrom: IsoDate;
  readonly effectiveTo?: IsoDate | null;
}

export interface CreateAdhocSessionInput {
  readonly courseId: number;
  readonly date: IsoDate;
  readonly startHour: number;
  readonly unitsPlanned: number;
  readonly kind: SessionKindName;
  readonly room: string | null;
}

export interface AttendanceRepo {
  nextWriteMillis(): Promise<number>;
  rollOver(currentId: number, next: CreateSemesterInput, sequence?: number): Promise<number>;
  maintainAttendance(): Promise<void>;
  createSemester(input: CreateSemesterInput): Promise<number>;
  promoteOrCreateSemester(input: CreateSemesterInput): Promise<number>;
  createCourse(input: CreateCourseInput): Promise<number>;
  createPattern(input: CreatePatternInput): Promise<number>;
  createAdhocSession(input: CreateAdhocSessionInput): Promise<number>;
  approveSession(sessionId: number, attendedMaskBits?: number): Promise<void>;
  markSessionAbsent(sessionId: number): Promise<void>;
  cancelSession(
    sessionId: number,
    reason: CancellationReason,
    note?: string | null,
  ): Promise<void>;
  resizeSession(sessionId: number, newUnitsPlanned: number): Promise<void>;
  rescheduleSession(
    sourceSessionId: number,
    targetDate: IsoDate,
    targetStartHour: number,
    targetRoom: string | null,
  ): Promise<number>;
  reopenSession(sessionId: number, ownerUserId?: string): Promise<void>;
  deleteSession(sessionId: number, ownerUserId?: string): Promise<void>;
  adoptOrphans(activeSemesterId: number): Promise<number>;
  materializeScheduledSessions(
    upToDate: IsoDate,
    calendar: AcademicCalendar,
    courseIds?: ReadonlySet<number>,
    fromDate?: IsoDate,
  ): Promise<number>;
  toClassSession(record: SessionRecord): ClassSession;
  dispose(): void;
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

export function createAttendanceRepo(
  db: AttendoDb,
  options: AttendanceRepoOptions = {},
): AttendanceRepo {
  const editTables = [...scopeTables(db), db.sessions, db.syncState, db.syncTombstones];
  const nowMs = options.nowMs ?? (() => Date.now());
  const debounceMs = options.debounceMs ?? 1500;
  let wakeTimer: ReturnType<typeof setTimeout> | null = null;

  function scheduleSyncWake(): void {
    if (!options.onSyncWake) return;
    if (wakeTimer !== null) {
      clearTimeout(wakeTimer);
    }
    wakeTimer = setTimeout(() => {
      wakeTimer = null;
      options.onSyncWake?.();
    }, debounceMs);
  }

  async function nextWriteMillisInTx(): Promise<number> {
    const existing = (await db.syncState.get('singleton')) ?? defaultSyncState();
    const candidate = nowMs();
    const next = candidate > existing.lastWriteMillis ? candidate : existing.lastWriteMillis + 1;
    await db.syncState.put({ ...existing, lastWriteMillis: next });
    return next;
  }

  async function nextWriteMillis(): Promise<number> {
    return db.transaction('rw', db.syncState, nextWriteMillisInTx);
  }

  function toClassSession(record: SessionRecord): ClassSession {
    return new ClassSession({
      id: record.id ?? 0,
      courseId: record.courseId,
      patternId: record.patternId,
      date: record.date,
      startHour: record.startHour,
      unitsPlanned: record.unitsPlanned,
      // Dual-clamped on read (UnitMask invariant)
      unitsMask: new UnitMask(record.unitsMaskBits).clampedTo(record.unitsPlanned),
      status: record.status,
      cancellationReason: record.cancellationReason,
      kind: record.kind,
      room: record.room,
      note: record.note,
      approvedAt: record.approvedAt,
      lastEditedAt: record.lastEditedAt,
      movedToSessionId: record.movedToSessionId,
      movedFromSessionId: record.movedFromSessionId,
    });
  }

  async function recordTombstoneIfSynced(
    table: 'semesters' | 'courses' | 'patterns' | 'sessions',
    cloudId: string | null,
    ts: number,
    ownerUserId?: string,
  ): Promise<void> {
    if (!cloudId) return;
    const syncRow = await db.syncState.get('singleton');
    const userId = ownerUserId ?? syncRow?.ownerUserId ?? '';
    await db.syncTombstones.put({
      cloudId,
      table,
      userId,
      deletedAtMs: ts,
      clientUpdatedAt: ts,
    });
  }

  return {
    nextWriteMillis,

    async rollOver(currentId, next, sequence) {
      const id = await db.transaction('rw', editTables, async () => {
        const scope = await readScope(db);
        const existing = await db.semesters.where('[year+type]').equals([next.year, next.type]).first();
        if (scope.semester?.id !== currentId) {
          if (existing?.id && scope.semester?.id === existing.id) return existing.id;
          throw new Error('The current semester changed. Refresh before starting a new semester.');
        }
        const ts = await nextWriteMillisInTx();
        await db.semesters.update(currentId, { archived: true, clientUpdatedAt: ts });
        // Null-semester courses were part of the outgoing term too.
        await db.courses.bulkPut(scope.current.map(c => ({
          ...c, semesterId: currentId, archived: true, clientUpdatedAt: ts,
        })));
        const nextId = (await db.semesters.put({
          ...existing, cloudId: existing?.cloudId ?? null, year: next.year, type: next.type,
          startDate: next.startDate, endDate: next.endDate, archived: false, clientUpdatedAt: ts,
        }))!;
        const settings = (await db.settings.get('singleton')) ?? DEFAULT_SETTINGS;
        await db.settings.put({
          ...settings, activeSemesterId: nextId, termStart: next.startDate, termEnd: next.endDate,
          appliedTimetableSequence: sequence ?? settings.appliedTimetableSequence, clientUpdatedAt: ts,
        });
        await pruneDrafts(db, ts);
        return nextId;
      });
      scheduleSyncWake();
      return id;
    },

    async maintainAttendance() {
      const changed = await db.transaction('rw', editTables, async () => {
        const adopted = await adoptLegacyCourses(db, await readScope(db), nextWriteMillisInTx);
        const pruned = await pruneDrafts(db, nowMs());
        return pruned > 0 || adopted > 0;
      });
      if (changed) scheduleSyncWake();
    },

    async createSemester(input: CreateSemesterInput): Promise<number> {
      const id = await db.transaction('rw', [db.semesters, db.syncState], async () => {
        const ts = await nextWriteMillisInTx();
        const record: SemesterRecord = {
          cloudId: null,
          year: input.year,
          type: input.type,
          startDate: input.startDate,
          endDate: input.endDate,
          archived: input.archived ?? false,
          clientUpdatedAt: ts,
        };
        return (await db.semesters.add(record)) as number;
      });
      scheduleSyncWake();
      return id;
    },

    async promoteOrCreateSemester(input: CreateSemesterInput): Promise<number> {
      const id = await db.transaction(
        'rw',
        [db.semesters, db.courses, db.sessions, db.syncState],
        async () => {
          const ts = await nextWriteMillisInTx();
          const exact = await db.semesters
            .where('[year+type]')
            .equals([input.year, input.type])
            .first();
          if (exact?.id !== undefined) {
            await db.semesters.update(exact.id, {
              startDate: input.startDate,
              endDate: input.endDate,
              archived: input.archived ?? false,
              clientUpdatedAt: ts,
            });
            return exact.id;
          }

          // C1: Clean placeholder promotion — if there is exactly one semester with zero courses/sessions
          // and no cloudId, promote it in-place rather than leaving an orphan duplicate.
          const allSems = await db.semesters.toArray();
          if (allSems.length === 1) {
            const only = allSems[0]!;
            const courseCount = await db.courses.count();
            const sessionCount = await db.sessions.count();
            if (only.id !== undefined && only.cloudId === null && courseCount === 0 && sessionCount === 0) {
              await db.semesters.update(only.id, {
                year: input.year,
                type: input.type,
                startDate: input.startDate,
                endDate: input.endDate,
                archived: input.archived ?? false,
                clientUpdatedAt: ts,
              });
              return only.id;
            }
          }

          return (await db.semesters.add({
            cloudId: null,
            year: input.year,
            type: input.type,
            startDate: input.startDate,
            endDate: input.endDate,
            archived: input.archived ?? false,
            clientUpdatedAt: ts,
          })) as number;
        },
      );
      scheduleSyncWake();
      return id;
    },

    async createCourse(input: CreateCourseInput): Promise<number> {
      const id = await db.transaction('rw', [db.courses, db.syncState], async () => {
        const ts = await nextWriteMillisInTx();
        const record: CourseRecord = {
          cloudId: null,
          semesterId: input.semesterId,
          name: input.name,
          code: input.code,
          instructor: input.instructor?.trim() ? input.instructor.trim().slice(0, 120) : null,
          targetBasisPoints: input.targetBasisPoints,
          colorArgb: input.colorArgb,
          archived: input.archived ?? false,
          clientUpdatedAt: ts,
        };
        return (await db.courses.add(record)) as number;
      });
      scheduleSyncWake();
      return id;
    },

    async createPattern(input: CreatePatternInput): Promise<number> {
      if (!TimeGrid.fits(input.startHour, input.units)) {
        throw new RangeError(`Pattern slot ${input.startHour}+${input.units} outside TimeGrid`);
      }
      const id = await db.transaction('rw', editTables, async () => {
        if (!(await readScope(db)).ids.has(input.courseId)) throw new Error('Course is no longer active.');
        const ts = await nextWriteMillisInTx();
        const record: PatternRecord = {
          cloudId: null,
          courseId: input.courseId,
          dayOfWeek: input.dayOfWeek,
          startHour: input.startHour,
          units: input.units,
          kind: input.kind,
          room: input.room,
          effectiveFrom: input.effectiveFrom,
          effectiveTo: input.effectiveTo ?? null,
          clientUpdatedAt: ts,
        };
        return (await db.patterns.add(record)) as number;
      });
      scheduleSyncWake();
      return id;
    },

    async createAdhocSession(input: CreateAdhocSessionInput): Promise<number> {
      if (!TimeGrid.fits(input.startHour, input.unitsPlanned)) {
        throw new RangeError(`Session slot ${input.startHour}+${input.unitsPlanned} outside TimeGrid`);
      }
      const id = await db.transaction('rw', editTables, async () => {
        const scope = await readScope(db);
        if (!scope.ids.has(input.courseId) || !scope.inTerm(input.date)) {
          throw new Error('Choose an active course and a date in the current semester.');
        }
        const ts = await nextWriteMillisInTx();
        const record: SessionRecord = {
          cloudId: null,
          courseId: input.courseId,
          patternId: null,
          date: input.date,
          startHour: input.startHour,
          unitsPlanned: input.unitsPlanned,
          unitsMaskBits: 0,
          status: 'SCHEDULED',
          cancellationReason: null,
          kind: input.kind,
          room: input.room,
          note: null,
          approvedAt: null,
          lastEditedAt: null,
          movedToSessionId: null,
          movedFromSessionId: null,
          clientUpdatedAt: ts,
        };
        return (await db.sessions.add(record)) as number;
      });
      scheduleSyncWake();
      return id;
    },

    async approveSession(sessionId: number, attendedMaskBits?: number): Promise<void> {
      await db.transaction('rw', editTables, async () => {
        const row = await db.sessions.get(sessionId);
        if (!row || !(await readScope(db)).includes(row)) return;
        const ts = await nextWriteMillisInTx();
        const nowIso = formatIsoInstant(ts);
        const session = toClassSession(row);
        const updated =
          attendedMaskBits === undefined
            ? SessionOps.approve(session, nowIso)
            : SessionOps.record(
                session,
                new UnitMask(attendedMaskBits).clampedTo(session.unitsPlanned),
                nowIso,
              );
        await db.sessions.update(sessionId, {
          status: updated.status,
          unitsMaskBits: updated.unitsMask.clampedTo(updated.unitsPlanned).bits,
          cancellationReason: updated.cancellationReason,
          note: updated.note,
          approvedAt: updated.approvedAt,
          lastEditedAt: updated.lastEditedAt,
          clientUpdatedAt: ts,
        });
      });
      scheduleSyncWake();
    },

    async markSessionAbsent(sessionId: number): Promise<void> {
      await db.transaction('rw', editTables, async () => {
        const row = await db.sessions.get(sessionId);
        if (!row || !(await readScope(db)).includes(row)) return;
        const ts = await nextWriteMillisInTx();
        const updated = SessionOps.markAbsent(toClassSession(row), formatIsoInstant(ts));
        await db.sessions.update(sessionId, {
          status: updated.status,
          unitsMaskBits: 0,
          cancellationReason: updated.cancellationReason,
          note: updated.note,
          approvedAt: updated.approvedAt,
          lastEditedAt: updated.lastEditedAt,
          clientUpdatedAt: ts,
        });
      });
      scheduleSyncWake();
    },

    async cancelSession(
      sessionId: number,
      reason: CancellationReason,
      note: string | null = null,
    ): Promise<void> {
      await db.transaction('rw', editTables, async () => {
        const row = await db.sessions.get(sessionId);
        if (!row || !(await readScope(db)).includes(row)) return;
        const ts = await nextWriteMillisInTx();
        const updated = SessionOps.cancel(toClassSession(row), reason, formatIsoInstant(ts), note);
        await db.sessions.update(sessionId, {
          status: updated.status,
          unitsMaskBits: 0,
          cancellationReason: updated.cancellationReason,
          note: updated.note,
          approvedAt: updated.approvedAt,
          lastEditedAt: updated.lastEditedAt,
          clientUpdatedAt: ts,
        });
      });
      scheduleSyncWake();
    },

    async resizeSession(sessionId: number, newUnitsPlanned: number): Promise<void> {
      await db.transaction('rw', editTables, async () => {
        const row = await db.sessions.get(sessionId);
        if (!row || !(await readScope(db)).includes(row)) return;
        const ts = await nextWriteMillisInTx();
        const updated = SessionOps.resize(
          toClassSession(row),
          newUnitsPlanned,
          formatIsoInstant(ts),
        );
        await db.sessions.update(sessionId, {
          unitsPlanned: updated.unitsPlanned,
          // Dual-clamped on write (UnitMask invariant)
          unitsMaskBits: updated.unitsMask.clampedTo(updated.unitsPlanned).bits,
          lastEditedAt: updated.lastEditedAt,
          clientUpdatedAt: ts,
        });
      });
      scheduleSyncWake();
    },

    async rescheduleSession(
      sourceSessionId: number,
      targetDate: IsoDate,
      targetStartHour: number,
      targetRoom: string | null,
    ): Promise<number> {
      const targetId = await db.transaction('rw', editTables, async () => {
        const sourceRow = await db.sessions.get(sourceSessionId);
        const scope = await readScope(db);
        if (!sourceRow || !scope.includes(sourceRow) || !scope.inTerm(targetDate)) {
          throw new Error('Choose a class and date in the current semester.');
        }
        if (!TimeGrid.fits(targetStartHour, sourceRow.unitsPlanned)) {
          throw new RangeError(
            `Target slot ${targetStartHour}+${sourceRow.unitsPlanned} outside TimeGrid`,
          );
        }
        const ts = await nextWriteMillisInTx();
        const nowIso = formatIsoInstant(ts);

        const targetRecord: SessionRecord = {
          cloudId: null,
          courseId: sourceRow.courseId,
          patternId: null,
          date: targetDate,
          startHour: targetStartHour,
          unitsPlanned: sourceRow.unitsPlanned,
          unitsMaskBits: 0,
          status: 'SCHEDULED',
          cancellationReason: null,
          kind: sourceRow.kind,
          room: targetRoom,
          note: null,
          approvedAt: null,
          lastEditedAt: nowIso,
          movedToSessionId: null,
          movedFromSessionId: sourceSessionId,
          clientUpdatedAt: ts,
        };
        const createdId = (await db.sessions.add(targetRecord)) as number;

        const cancelledSource = SessionOps.cancel(
          toClassSession(sourceRow),
          'RESCHEDULED',
          nowIso,
          null,
        );
        await db.sessions.update(sourceSessionId, {
          status: cancelledSource.status,
          unitsMaskBits: 0,
          cancellationReason: cancelledSource.cancellationReason,
          note: cancelledSource.note,
          movedToSessionId: createdId,
          lastEditedAt: nowIso,
          clientUpdatedAt: ts,
        });

        return createdId;
      });
      scheduleSyncWake();
      return targetId;
    },

    async reopenSession(sessionId: number, ownerUserId?: string): Promise<void> {
      await db.transaction('rw', editTables, async () => {
        const root = await db.sessions.get(sessionId);
        const scope = await readScope(db);
        if (!root || !scope.includes(root)) return;
        const ts = await nextWriteMillisInTx();
        const nowIso = formatIsoInstant(ts);

        // C6: Cycle-safe traversal of downstream movedTo chain
        const visited = new Set<number>([sessionId]);
        let cursorId = root.movedToSessionId;
        while (cursorId !== null && !visited.has(cursorId)) {
          visited.add(cursorId);
          const nextRow = await db.sessions.get(cursorId);
          if (!nextRow || nextRow.courseId !== root.courseId || !scope.includes(nextRow)) break;
          const nextHop = nextRow.movedToSessionId;
          await recordTombstoneIfSynced('sessions', nextRow.cloudId, ts, ownerUserId);
          await db.sessions.delete(cursorId);
          cursorId = nextHop;
        }

        const reopened = SessionOps.reopen(toClassSession(root), nowIso);
        await db.sessions.update(sessionId, {
          status: reopened.status,
          unitsMaskBits: 0,
          cancellationReason: null,
          note: reopened.note,
          approvedAt: null,
          lastEditedAt: reopened.lastEditedAt,
          movedToSessionId: null,
          clientUpdatedAt: ts,
        });
      });
      scheduleSyncWake();
    },

    async deleteSession(sessionId: number, ownerUserId?: string): Promise<void> {
      await db.transaction('rw', editTables, async () => {
        const row = await db.sessions.get(sessionId);
        if (!row || !(await readScope(db)).includes(row)) return;
        const ts = await nextWriteMillisInTx();

        // C6: Cycle-safe unlinking of both inbound and outbound reschedule references
        if (row.movedFromSessionId !== null && row.movedFromSessionId !== sessionId) {
          const fromRow = await db.sessions.get(row.movedFromSessionId);
          if (fromRow?.courseId === row.courseId && fromRow.movedToSessionId === sessionId) {
            await db.sessions.update(row.movedFromSessionId, {
              movedToSessionId: null,
              clientUpdatedAt: ts,
            });
          }
        }
        if (row.movedToSessionId !== null && row.movedToSessionId !== sessionId) {
          const toRow = await db.sessions.get(row.movedToSessionId);
          if (toRow?.courseId === row.courseId && toRow.movedFromSessionId === sessionId) {
            await db.sessions.update(row.movedToSessionId, {
              movedFromSessionId: null,
              clientUpdatedAt: ts,
            });
          }
        }

        await recordTombstoneIfSynced('sessions', row.cloudId, ts, ownerUserId);
        await db.sessions.delete(sessionId);
      });
      scheduleSyncWake();
    },

    async adoptOrphans(activeSemesterId: number): Promise<number> {
      const count = await db.transaction('rw', editTables, async () => {
        const scope = await readScope(db);
        if (scope.semester?.id !== activeSemesterId) return 0;
        return adoptLegacyCourses(db, scope, nextWriteMillisInTx);
      });
      if (count > 0) scheduleSyncWake();
      return count;
    },

    async materializeScheduledSessions(
      upToDate: IsoDate,
      calendar: AcademicCalendar,
      courseIds?: ReadonlySet<number>,
      fromDate?: IsoDate,
    ): Promise<number> {
      let pruned = 0;
      const inserted = await db.transaction(
        'rw',
        editTables,
        async () => {
          pruned = await pruneDrafts(db, nowMs());
          const scope = await readScope(db);
          const relevantPatterns = scope.patterns.filter(p => !courseIds || courseIds.has(p.courseId));
          if (!relevantPatterns.length) return 0;
          const earliestFrom = maxIsoDate(
            fromDate ?? calendar.termStart, scope.semester?.startDate ?? calendar.termStart,
          );
          const clampedTo = minIsoDate(upToDate, scope.semester?.endDate ?? calendar.termEnd);
          if (compareIsoDate(clampedTo, earliestFrom) < 0) return 0;
          const allSessions = await db.sessions.where('date').between(earliestFrom, clampedTo, true, true).toArray();

          const patternModels = relevantPatterns.map(
            (p) =>
              new SessionPattern({
                id: p.id!,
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
          const sessionModels = allSessions.filter(scope.includes).map(toClassSession);

          const drafts = earliestFrom === clampedTo
            ? SessionGenerator.dayPlan(clampedTo, patternModels, sessionModels, calendar, scope.ids).missing
            : SessionGenerator.draftsFor(patternModels, sessionModels, earliestFrom, clampedTo, calendar, scope.ids);
          if (drafts.length === 0) return 0;

          const ts = await nextWriteMillisInTx();
          const records: SessionRecord[] = drafts.map((draft) => {
            const m = draft.toSession();
            return {
              cloudId: null,
              courseId: m.courseId,
              patternId: m.patternId,
              date: m.date,
              startHour: m.startHour,
              unitsPlanned: m.unitsPlanned,
              unitsMaskBits: m.unitsMask.clampedTo(m.unitsPlanned).bits,
              status: m.status,
              cancellationReason: m.cancellationReason,
              kind: m.kind,
              room: m.room,
              note: m.note,
              approvedAt: m.approvedAt,
              lastEditedAt: m.lastEditedAt,
              movedToSessionId: m.movedToSessionId,
              movedFromSessionId: m.movedFromSessionId,
              clientUpdatedAt: ts,
            };
          });
          await db.sessions.bulkAdd(records);
          return records.length;
        },
      );
      if (inserted > 0 || pruned > 0) scheduleSyncWake();
      return inserted;
    },

    toClassSession,

    dispose(): void {
      if (wakeTimer !== null) {
        clearTimeout(wakeTimer);
        wakeTimer = null;
      }
    },
  };
}
