import { adoptLegacyCourses, pruneDrafts, readScope, scopeTables } from './attendanceScope';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  ALL_DAYS_OF_WEEK,
  AttendanceSyncPolicy,
  TimeGrid,
  DAY_OF_WEEK_VALUE,
  formatIsoInstant,
  parseIsoInstantMs,
  type CancellationReason,
  type DayOfWeek,
  type IsoDate,
  type PullScope,
  type SemesterTypeName,
  type SessionKindName,
  type SessionStatus,
  type TableProgress,
} from '../core';
import type { AttendoDb, SessionRecord, SyncStateRecord, SyncTombstoneRecord } from './db';

export interface SemesterWireRow {
  readonly id: string;
  readonly user_id: string;
  readonly year: number;
  readonly kind: SemesterTypeName;
  readonly start_date: IsoDate;
  readonly end_date: IsoDate;
  readonly archived: boolean;
  readonly client_updated_at: string;
  readonly revision?: number;
  readonly deleted_at: string | null;
}

export interface CourseWireRow {
  readonly id: string;
  readonly user_id: string;
  readonly semester_id: string | null;
  readonly name: string;
  readonly code: string;
  readonly instructor?: string | null;
  readonly target_bp: number;
  readonly color_argb: number;
  readonly archived: boolean;
  readonly client_updated_at: string;
  readonly revision?: number;
  readonly deleted_at: string | null;
}

export interface PatternWireRow {
  readonly id: string;
  readonly user_id: string;
  readonly course_id: string;
  readonly day_of_week: number;
  readonly start_hour: number;
  readonly units: number;
  readonly kind: SessionKindName;
  readonly room: string | null;
  readonly effective_from: IsoDate;
  readonly effective_to: IsoDate | null;
  readonly client_updated_at: string;
  readonly revision?: number;
  readonly deleted_at: string | null;
}

export interface SessionWireRow {
  readonly id: string;
  readonly user_id: string;
  readonly course_id: string;
  readonly pattern_id: string | null;
  readonly is_retired?: boolean;
  readonly date: IsoDate;
  readonly start_hour: number;
  readonly units_planned: number;
  readonly units_mask_bits: number;
  readonly status: SessionStatus;
  readonly cancellation_reason: CancellationReason | null;
  readonly kind: SessionKindName;
  readonly room: string | null;
  readonly note: string | null;
  readonly approved_at: string | null;
  readonly last_edited_at: string | null;
  readonly moved_to_session_id: string | null;
  readonly moved_from_session_id: string | null;
  readonly client_updated_at: string;
  readonly revision?: number;
  readonly deleted_at: string | null;
}

export interface AccountWireRow {
  readonly user_id: string;
  readonly term_start: IsoDate;
  readonly term_end: IsoDate;
  readonly holidays: IsoDate[];
  readonly working_saturdays: IsoDate[];
  readonly overall_target_bp: number;
  readonly default_target_bp: number;
  readonly section: string | null;
  readonly batch: string | null;
  readonly display_name: string | null;
  readonly attendance_basis: 'UNIVERSITY' | 'PERSONAL';
  readonly joined_on: IsoDate | null;
  readonly client_updated_at: string;
  readonly revision?: number;
  readonly deleted_at: string | null;
}

export interface PushAckRow {
  readonly id: string;
  readonly client_updated_at: string;
  readonly revision: number;
}

export interface AttendanceSyncTransport {
  hasLiveAttendance(userId: string): Promise<boolean>;
  pullSemesters(afterRevision: number, limit: number): Promise<SemesterWireRow[]>;
  pullCourses(afterRevision: number, limit: number): Promise<CourseWireRow[]>;
  pullPatterns(afterRevision: number, limit: number): Promise<PatternWireRow[]>;
  pullSessions(afterRevision: number, limit: number): Promise<SessionWireRow[]>;
  pullAccount(userId: string): Promise<AccountWireRow | null>;
  upsertSemesters(rows: SemesterWireRow[]): Promise<PushAckRow[]>;
  upsertCourses(rows: CourseWireRow[]): Promise<PushAckRow[]>;
  upsertPatterns(rows: PatternWireRow[]): Promise<PushAckRow[]>;
  upsertSessions(rows: SessionWireRow[]): Promise<PushAckRow[]>;
  upsertAccount(row: AccountWireRow): Promise<{ client_updated_at: string; revision: number }>;
  deleteMyCloudData?(): Promise<void>;
}

// Never log the raw PostgREST error. Details may contain a whole failing
// row, and transport errors can include headers or a request URL.
function pushFailure(table: string, status: number, error: { code: string; message: string }) {
  const code = /^(?:[0-9A-Z]{5}|PGRST[0-9]{3})$/.test(error.code) ? error.code : 'unknown';
  const slot = code === '23505' && error.message.includes('sessions_pattern_date_live');
  const messages: Record<string, string> = {
    '23505': 'Duplicate key', '23503': 'Missing parent', '23514': 'Check constraint failed',
  };
  const message = slot
    ? 'duplicate key value violates unique constraint "sessions_pattern_date_live"'
    : messages[code] ?? 'Attendance upload failed';
  const details = slot ? 'Only one live session per user, pattern and date' : 'Response content omitted';
  console.error('Attendance sync push failed', { table, status, code, message, details });
  return Object.assign(new Error(message), { code, status, table });
}

/**
 * PostgREST transport over `schema('attendance')` using `.select('id, client_updated_at, revision')`
 * (`Prefer: return=representation`) so server clock clamps & `RETURN OLD` are observed (C2).
 */
export function createSupabaseSyncTransport(client: SupabaseClient): AttendanceSyncTransport {
  const attendance = () => client.schema('attendance');

  async function pullTable<T>(table: string, afterRevision: number, limit: number): Promise<T[]> {
    const { data, error } = await attendance()
      .from(table)
      .select('*')
      .gt('revision', afterRevision)
      .order('revision', { ascending: true })
      .limit(limit);
    if (error) throw new Error(`pull ${table} failed: ${error.message}`);
    return (data ?? []) as T[];
  }

  async function upsertTable<T extends object>(table: string, rows: T[]): Promise<PushAckRow[]> {
    if (rows.length === 0) return [];
    const { data, error, status } = await attendance()
      .from(table)
      .upsert(rows, { onConflict: 'id' })
      .select('id, client_updated_at, revision');
    if (error) throw pushFailure(table, status, error);
    return (data ?? []) as PushAckRow[];
  }

  return {
    async hasLiveAttendance(userId) {
      // Live patterns and sessions require a course. Ignore deleted parents and settings alone.
      for (const table of ['semesters', 'courses']) {
        const { data, error } = await attendance().from(table).select('id')
          .eq('user_id', userId).is('deleted_at', null).limit(1);
        if (error || !data) throw new Error('cloud_check_failed');
        if (data.length) return true;
      }
      return false;
    },
    pullSemesters: (after, limit) => pullTable<SemesterWireRow>('semesters', after, limit),
    pullCourses: (after, limit) => pullTable<CourseWireRow>('courses', after, limit),
    pullPatterns: (after, limit) => pullTable<PatternWireRow>('patterns', after, limit),
    pullSessions: (after, limit) => pullTable<SessionWireRow>('sessions', after, limit),
    async pullAccount(userId: string): Promise<AccountWireRow | null> {
      const { data, error } = await attendance()
        .from('accounts')
        .select('*')
        .eq('user_id', userId)
        .maybeSingle();
      if (error) throw new Error(`pull accounts failed: ${error.message}`);
      return (data as AccountWireRow | null) ?? null;
    },
    upsertSemesters: (rows) => upsertTable('semesters', rows),
    upsertCourses: (rows) => upsertTable('courses', rows),
    upsertPatterns: (rows) => upsertTable('patterns', rows),
    upsertSessions: (rows) => upsertTable('sessions', rows),
    async upsertAccount(
      row: AccountWireRow,
    ): Promise<{ client_updated_at: string; revision: number }> {
      const { data, error, status } = await attendance()
        .from('accounts')
        .upsert(row, { onConflict: 'user_id' })
        .select('client_updated_at, revision')
        .single();
      if (error) throw pushFailure('accounts', status, error);
      return data as { client_updated_at: string; revision: number };
    },
    async deleteMyCloudData(): Promise<void> {
      const { error } = await attendance().rpc('delete_my_cloud_data');
      if (error) throw new Error(`delete_my_cloud_data failed: ${error.message}`);
    },
  };
}

export interface SyncRunResult {
  readonly ok: boolean;
  readonly reason?: string;
}

export interface SyncEngineOptions {
  readonly db: AttendoDb;
  readonly transport: AttendanceSyncTransport;
  readonly nowMs?: () => number;
  readonly channelName?: string;
}

export interface SyncEngine {
  sync(userId: string, scope?: PullScope): Promise<SyncRunResult>;
  syncNow(userId: string): Promise<SyncRunResult>;
  restoreFromCloud(userId: string): Promise<SyncRunResult>;
  pullOnly(userId: string, scope?: PullScope): Promise<SyncRunResult>;
  pushOnlyForTest(userId: string): Promise<void>;
  deleteMyCloudData(userId: string): Promise<SyncRunResult>;
  resumeAfterCloudClear(userId: string): Promise<SyncRunResult>;
  pause(): void;
  stopAndDrain(): Promise<void>;
  resume(): void;
  onDidSync(listener: () => void): () => void;
  attachBrowserTriggers(getUserId: () => string | null): () => void;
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

function dayOfWeekFromInt(value: number): DayOfWeek {
  return ALL_DAYS_OF_WEEK[value - 1] ?? 'MONDAY';
}

function chunkArray<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

export function createSyncEngine(options: SyncEngineOptions): SyncEngine {
  const { db, transport } = options;
  const nowMs = options.nowMs ?? (() => Date.now());
  let paused = false;
  let inFlight: Promise<SyncRunResult> | null = null;
  let queuedScope: PullScope | null = null;
  let queuedUserId: string | null = null;

  const broadcast: BroadcastChannel | null =
    typeof BroadcastChannel !== 'undefined'
      ? new BroadcastChannel(options.channelName ?? 'attendo-sync-v1')
      : null;
  const didSyncListeners = new Set<() => void>();
  if (broadcast) {
    broadcast.onmessage = (ev) => {
      if (ev.data?.type === 'sync_completed') {
        for (const cb of didSyncListeners) cb();
      }
    };
  }
  function notifyDidSync(): void {
    for (const cb of didSyncListeners) cb();
  }

  async function nextLocalTs(): Promise<number> {
    const state = (await db.syncState.get('singleton')) ?? defaultSyncState();
    const candidate = nowMs();
    const next = candidate > state.lastWriteMillis ? candidate : state.lastWriteMillis + 1;
    await db.syncState.put({ ...state, lastWriteMillis: next });
    return next;
  }

  async function loadOrInitState(): Promise<SyncStateRecord> {
    const existing = await db.syncState.get('singleton');
    if (existing) return existing;
    const init = defaultSyncState();
    await db.syncState.put(init);
    return init;
  }

  async function checkOwnership(userId: string): Promise<boolean> {
    const state = await loadOrInitState();
    const owner = state.ownerUserId
      ? { userId: state.ownerUserId, terminated: state.ownerTerminated }
      : null;
    const verdict = AttendanceSyncPolicy.ownershipVerdict(owner, userId);
    if (verdict === 'REFUSE') return false;
    if (verdict === 'CLAIM') {
      await db.syncState.put({ ...state, ownerUserId: userId, ownerTerminated: false });
      return true;
    }
    if (verdict === 'QUARANTINE_NEW_LIFECYCLE') {
      await db.transaction(
        'rw',
        [db.semesters, db.courses, db.patterns, db.sessions, db.syncTombstones, db.syncState],
        async () => {
          await Promise.all([
            db.semesters.clear(),
            db.courses.clear(),
            db.patterns.clear(),
            db.sessions.clear(),
            db.syncTombstones.clear(),
          ]);
          await db.syncState.put({
            ...defaultSyncState(),
            ownerUserId: userId,
          });
        },
      );
      return true;
    }
    return true;
  }

  async function recordTombstone(
    table: SyncTombstoneRecord['table'],
    cloudId: string,
    userId: string,
    ts: number,
  ): Promise<void> {
    await db.syncTombstones.put({
      cloudId,
      table,
      userId,
      deletedAtMs: ts,
      clientUpdatedAt: ts,
    });
  }

  // IndexedDB's compound index is not unique. Resolve across the entire
  // dataset before chunking, keeping the newest edit and all incoming links.
  async function prepareSessions(
    patternIds: ReadonlyMap<number, string>,
    courseIds: ReadonlyMap<number, string>,
  ): Promise<SessionRecord[]> {
    return db.transaction('rw', [...scopeTables(db), db.sessions, db.syncState], async () => {
      // Read again after the parent uploads. A rollover can finish while they are in flight.
      const scope = await readScope(db);
      const rows = (await db.sessions.toArray()).filter(scope.syncIncludes);
      const slots = new Map<string, SessionRecord>();
      const aliases = new Map<number, SessionRecord>();
      for (const row of rows) {
        if (row.patternId === null || row.patternId <= 0) continue;
        const patternId = patternIds.get(row.patternId);
        if (!patternId) continue;
        const key = `${patternId}|${row.date}`;
        const first = slots.get(key);
        if (!first) {
          slots.set(key, row);
          continue;
        }
        const newer = (row.clientUpdatedAt ?? 0) > (first.clientUpdatedAt ?? 0);
        const reviewedTie = row.clientUpdatedAt === first.clientUpdatedAt &&
          first.status === 'SCHEDULED' && row.status !== 'SCHEDULED';
        const cloudId = first.cloudId ?? row.cloudId;
        if (newer || reviewedTie) Object.assign(first, row, { id: first.id });
        first.cloudId = cloudId;
        delete first.syncedClientUpdatedAt;
        aliases.set(row.id!, first);
      }
      if (aliases.size) await db.sessions.bulkDelete([...aliases.keys()]);
      const sessions = rows.filter(row => !aliases.has(row.id!));
      const reserved = new Set(sessions.map(row => row.cloudId));
      const assigned = new Set<string>();
      const changed = new Set(aliases.values());
      for (const row of sessions) {
        for (const link of ['movedToSessionId', 'movedFromSessionId'] as const) {
          const target = row[link] === null ? undefined : aliases.get(row[link]);
          if (target) {
            row[link] = target.id!;
            changed.add(row);
          }
        }

        const courseId = courseIds.get(row.courseId);
        if (!courseId) continue;
        const patternId = row.patternId === null ? null : patternIds.get(row.patternId);
        let id = row.cloudId;
        if (!id && row.patternId !== null) {
          const derived = patternId
            ? AttendanceSyncPolicy.cloudSessionId(patternId, row.date)
            : AttendanceSyncPolicy.retiredSessionCloudId(courseId, row.date, row.startHour, row.kind);
          if (!reserved.has(derived)) id = derived;
        }
        // Distinct retired patterns can derive the same UUID. Persist the
        // fallback once, before building links or splitting into requests.
        if (!id || assigned.has(id)) id = AttendanceSyncPolicy.newCloudId();
        assigned.add(id);
        if (row.cloudId !== id || row.clientUpdatedAt === null) {
          row.cloudId = id;
          delete row.syncedClientUpdatedAt;
          row.clientUpdatedAt ??= await nextLocalTs();
          changed.add(row);
        }
      }
      if (changed.size) await db.sessions.bulkPut([...changed]);
      // Keep clean rows available to resolve reschedule links, even across semester boundaries.
      return sessions;
    });
  }

  interface RestoreSnapshot {
    semesters: SemesterWireRow[];
    courses: CourseWireRow[];
    patterns: PatternWireRow[];
    sessions: SessionWireRow[];
    account: AccountWireRow | null;
  }

  async function runPull(userId: string, scope: PullScope, snapshot?: RestoreSnapshot): Promise<void> {
    const state = await loadOrInitState();
    const floor = AttendanceSyncPolicy.pullFloor(state.cursor, scope);
    const pageLimit = AttendanceSyncPolicy.PULL_PAGE_SIZE;

    // C9: track remote tombstoned course cloudIds so orphaned child patterns/sessions never wedge cursor
    const remoteDeletedCourses = new Set<string>();
    const deletedSemesters = new Set<string>();
    const deletedPatterns = new Set<string>();
    const semesterAliases = new Map<string, number>();
    const progress: TableProgress[] = [];

    // 1. Semesters
    {
      let after = floor;
      let highestApplied: number | null = null;
      let exhausted = false;
      for (let page = 0; page < 20; page++) {
        const rows = snapshot?.semesters ?? await transport.pullSemesters(after, pageLimit);
        for (const row of rows) {
          const rev = row.revision ?? 0;
          const remoteTs = parseIsoInstantMs(row.client_updated_at) ?? 0;
          const deleted = row.deleted_at !== null;
          // C1: check local tombstone before applying
          const localTomb = await db.syncTombstones.get(row.id);
          const existingByCloud = await db.semesters.where('cloudId').equals(row.id).first();
          const localTs = Math.max(
            existingByCloud?.clientUpdatedAt ?? -1,
            localTomb?.clientUpdatedAt ?? -1,
          );
          const effectiveLocalTs = localTs >= 0 ? localTs : null;
          const decision = AttendanceSyncPolicy.decisionFor(remoteTs, deleted, effectiveLocalTs);

          if (decision === 'DELETE') {
            deletedSemesters.add(row.id);
            if (existingByCloud?.id !== undefined) {
              await db.semesters.delete(existingByCloud.id);
            }
            if (localTomb) await db.syncTombstones.delete(row.id);
          } else if (decision === 'APPLY') {
            if (localTomb) await db.syncTombstones.delete(row.id);
            const termOccupant = await db.semesters
              .where('[year+type]')
              .equals([row.year, row.kind])
              .first();
            const placement = AttendanceSyncPolicy.semesterPlacement(
              existingByCloud !== undefined,
              termOccupant === undefined,
              termOccupant?.cloudId ?? null,
              termOccupant?.clientUpdatedAt ?? null,
              row.id,
              remoteTs,
            );
            if (placement === 'UPDATE' && existingByCloud?.id !== undefined) {
              await db.semesters.update(existingByCloud.id, {
                year: row.year,
                type: row.kind,
                startDate: row.start_date,
                endDate: row.end_date,
                archived: row.archived,
                clientUpdatedAt: remoteTs,
              });
            } else if (placement === 'INSERT') {
              await db.semesters.add({
                cloudId: row.id,
                year: row.year,
                type: row.kind,
                startDate: row.start_date,
                endDate: row.end_date,
                archived: row.archived,
                clientUpdatedAt: remoteTs,
              });
            } else if (placement === 'ADOPT' && termOccupant?.id !== undefined) {
              if (!AttendanceSyncPolicy.remoteWins(remoteTs, termOccupant.clientUpdatedAt)) {
                await db.semesters.update(termOccupant.id, { cloudId: row.id });
              } else {
                await db.semesters.update(termOccupant.id, {
                  cloudId: row.id,
                  startDate: row.start_date,
                  endDate: row.end_date,
                  archived: row.archived,
                  clientUpdatedAt: remoteTs,
                });
              }
            } else if (placement === 'SUPERSEDE' && termOccupant?.id !== undefined) {
              const oldCloudId = termOccupant.cloudId;
              const ts = await nextLocalTs();
              await db.semesters.update(termOccupant.id, {
                cloudId: row.id,
                startDate: row.start_date,
                endDate: row.end_date,
                archived: row.archived,
                clientUpdatedAt: remoteTs,
              });
              if (oldCloudId) {
                semesterAliases.set(oldCloudId, termOccupant.id);
                await recordTombstone('semesters', oldCloudId, userId, ts);
              }
            } else if (placement === 'KEEP_LOCAL') {
              const ts = await nextLocalTs();
              if (termOccupant?.id) semesterAliases.set(row.id, termOccupant.id);
              await recordTombstone('semesters', row.id, userId, ts);
            }
          }
          highestApplied = highestApplied === null ? rev : Math.max(highestApplied, rev);
          after = rev;
        }
        if (snapshot || rows.length < pageLimit) {
          exhausted = true;
          break;
        }
      }
      progress.push({ highestApplied, firstDeferred: null, exhausted });
    }

    // 2. Courses (with C7 semantic dedup on (semesterId, lower(code)))
    {
      let after = floor;
      let highestApplied: number | null = null;
      let firstDeferred: number | null = null;
      let exhausted = false;
      for (let page = 0; page < 20; page++) {
        const rows = snapshot?.courses ?? await transport.pullCourses(after, pageLimit);
        for (const row of rows) {
          const rev = row.revision ?? 0;
          const remoteTs = parseIsoInstantMs(row.client_updated_at) ?? 0;
          const deleted = row.deleted_at !== null;
          if (deleted) {
            remoteDeletedCourses.add(row.id);
          }

          const localTomb = await db.syncTombstones.get(row.id);
          const existingByCloud = await db.courses.where('cloudId').equals(row.id).first();
          const localTs = Math.max(
            existingByCloud?.clientUpdatedAt ?? -1,
            localTomb?.clientUpdatedAt ?? -1,
          );
          const effectiveLocalTs = localTs >= 0 ? localTs : null;
          const decision = AttendanceSyncPolicy.decisionFor(remoteTs, deleted, effectiveLocalTs);

          if (decision === 'DELETE') {
            if (existingByCloud?.id !== undefined) {
              await db.courses.delete(existingByCloud.id);
            }
            if (localTomb) await db.syncTombstones.delete(row.id);
          } else if (decision === 'APPLY') {
            const sem = row.semester_id
              ? await db.semesters.where('cloudId').equals(row.semester_id).first()
              : undefined;
            const localSemId = row.semester_id ? sem?.id ?? semesterAliases.get(row.semester_id) ?? null : null;
            // An explicit semester UUID must resolve. Treating it as a legacy
            // null would adopt a different semester's courses into this one.
            if (row.semester_id && localSemId === null) {
              after = rev;
              if (deletedSemesters.has(row.semester_id)) {
                remoteDeletedCourses.add(row.id);
                highestApplied = Math.max(highestApplied ?? 0, rev);
              } else {
                firstDeferred ??= rev;
              }
              continue;
            }
            if (localTomb) await db.syncTombstones.delete(row.id);

            const allCourses = await db.courses.toArray();
            const lowerCode = row.code.toLowerCase();
            const codeOccupant = allCourses.find(
              (c) => c.semesterId === localSemId && c.code.toLowerCase() === lowerCode,
            );
            const placement = AttendanceSyncPolicy.coursePlacement(
              existingByCloud !== undefined,
              codeOccupant === undefined,
              codeOccupant?.cloudId ?? null,
              codeOccupant?.clientUpdatedAt ?? null,
              row.id,
              remoteTs,
            );

            if (placement === 'UPDATE' && existingByCloud?.id !== undefined) {
              await db.courses.update(existingByCloud.id, {
                semesterId: localSemId,
                name: row.name,
                code: row.code,
                instructor: row.instructor ?? null,
                targetBasisPoints: row.target_bp,
                colorArgb: row.color_argb,
                archived: row.archived,
                clientUpdatedAt: remoteTs,
              });
            } else if (placement === 'INSERT') {
              await db.courses.add({
                cloudId: row.id,
                semesterId: localSemId,
                name: row.name,
                code: row.code,
                instructor: row.instructor ?? null,
                targetBasisPoints: row.target_bp,
                colorArgb: row.color_argb,
                archived: row.archived,
                clientUpdatedAt: remoteTs,
              });
            } else if (placement === 'ADOPT' && codeOccupant?.id !== undefined) {
              if (!AttendanceSyncPolicy.remoteWins(remoteTs, codeOccupant.clientUpdatedAt)) {
                await db.courses.update(codeOccupant.id, { cloudId: row.id });
              } else {
                await db.courses.update(codeOccupant.id, {
                  cloudId: row.id,
                  name: row.name,
                  code: row.code,
                  instructor: row.instructor ?? null,
                  targetBasisPoints: row.target_bp,
                  colorArgb: row.color_argb,
                  archived: row.archived,
                  clientUpdatedAt: remoteTs,
                });
              }
            } else if (placement === 'SUPERSEDE' && codeOccupant?.id !== undefined) {
              const oldCloudId = codeOccupant.cloudId;
              const ts = await nextLocalTs();
              await db.courses.update(codeOccupant.id, {
                cloudId: row.id,
                name: row.name,
                code: row.code,
                instructor: row.instructor ?? null,
                targetBasisPoints: row.target_bp,
                colorArgb: row.color_argb,
                archived: row.archived,
                clientUpdatedAt: remoteTs,
              });
              // C7: bump child patterns & sessions so they re-push pointing to winning course cloudId
              const childPatterns = await db.patterns.where('courseId').equals(codeOccupant.id).toArray();
              for (const p of childPatterns) {
                if (p.id !== undefined) await db.patterns.update(p.id, { clientUpdatedAt: ts });
              }
              const childSessions = await db.sessions.where('courseId').equals(codeOccupant.id).toArray();
              for (const s of childSessions) {
                if (s.id !== undefined) await db.sessions.update(s.id, { clientUpdatedAt: ts });
              }
              if (oldCloudId) await recordTombstone('courses', oldCloudId, userId, ts);
            } else if (placement === 'KEEP_LOCAL') {
              const ts = await nextLocalTs();
              await recordTombstone('courses', row.id, userId, ts);
            }
          }
          highestApplied = highestApplied === null ? rev : Math.max(highestApplied, rev);
          after = rev;
        }
        if (snapshot || rows.length < pageLimit) {
          exhausted = true;
          break;
        }
      }
      progress.push({ highestApplied, firstDeferred, exhausted });
    }

    // 3. Patterns (C7 slot dedup + C9 deleted-course orphan skip)
    {
      let after = floor;
      let highestApplied: number | null = null;
      let firstDeferred: number | null = null;
      let exhausted = false;
      for (let page = 0; page < 20; page++) {
        const rows = snapshot?.patterns ?? await transport.pullPatterns(after, pageLimit);
        for (const row of rows) {
          const rev = row.revision ?? 0;
          const remoteTs = parseIsoInstantMs(row.client_updated_at) ?? 0;
          const deleted = row.deleted_at !== null;
          const localTomb = await db.syncTombstones.get(row.id);
          const existingByCloud = await db.patterns.where('cloudId').equals(row.id).first();
          const localTs = Math.max(
            existingByCloud?.clientUpdatedAt ?? -1,
            localTomb?.clientUpdatedAt ?? -1,
          );
          const effectiveLocalTs = localTs >= 0 ? localTs : null;
          const decision = AttendanceSyncPolicy.decisionFor(remoteTs, deleted, effectiveLocalTs);

          if (decision === 'DELETE') {
            deletedPatterns.add(row.id);
            if (existingByCloud?.id !== undefined) await db.patterns.delete(existingByCloud.id);
            if (localTomb) await db.syncTombstones.delete(row.id);
          } else if (decision === 'APPLY') {
            if (localTomb) await db.syncTombstones.delete(row.id);
            const course = await db.courses.where('cloudId').equals(row.course_id).first();
            if (!course?.id) {
              // C9: if parent course was tombstoned remotely, skip without deferring cursor
              if (remoteDeletedCourses.has(row.course_id)) {
                highestApplied = highestApplied === null ? rev : Math.max(highestApplied, rev);
                after = rev;
                continue;
              }
              if (firstDeferred === null) firstDeferred = rev;
              continue;
            }
            const coursePatterns = await db.patterns.where('courseId').equals(course.id).toArray();
            const slotOccupant = coursePatterns.find((p) =>
              AttendanceSyncPolicy.patternsOccupySameSlot(
                DAY_OF_WEEK_VALUE[p.dayOfWeek],
                p.startHour,
                p.kind,
                p.effectiveFrom,
                p.effectiveTo,
                row.day_of_week,
                row.start_hour,
                row.kind,
                row.effective_from,
                row.effective_to,
              ),
            );
            const placement = AttendanceSyncPolicy.patternPlacement(
              existingByCloud !== undefined,
              slotOccupant === undefined,
              slotOccupant?.cloudId ?? null,
              slotOccupant?.clientUpdatedAt ?? null,
              row.id,
              remoteTs,
            );
            const dow = dayOfWeekFromInt(row.day_of_week);
            if (placement === 'UPDATE' && existingByCloud?.id !== undefined) {
              await db.patterns.update(existingByCloud.id, {
                courseId: course.id,
                dayOfWeek: dow,
                startHour: row.start_hour,
                units: row.units,
                kind: row.kind,
                room: row.room,
                effectiveFrom: row.effective_from,
                effectiveTo: row.effective_to,
                clientUpdatedAt: remoteTs,
              });
            } else if (placement === 'INSERT') {
              await db.patterns.add({
                cloudId: row.id,
                courseId: course.id,
                dayOfWeek: dow,
                startHour: row.start_hour,
                units: row.units,
                kind: row.kind,
                room: row.room,
                effectiveFrom: row.effective_from,
                effectiveTo: row.effective_to,
                clientUpdatedAt: remoteTs,
              });
            } else if (placement === 'ADOPT' && slotOccupant?.id !== undefined) {
              if (!AttendanceSyncPolicy.remoteWins(remoteTs, slotOccupant.clientUpdatedAt)) {
                await db.patterns.update(slotOccupant.id, { cloudId: row.id });
              } else {
                await db.patterns.update(slotOccupant.id, {
                  cloudId: row.id,
                  units: row.units,
                  room: row.room,
                  effectiveFrom: row.effective_from,
                  effectiveTo: row.effective_to,
                  clientUpdatedAt: remoteTs,
                });
              }
            } else if (placement === 'SUPERSEDE' && slotOccupant?.id !== undefined) {
              const oldCloudId = slotOccupant.cloudId;
              const ts = await nextLocalTs();
              await db.patterns.update(slotOccupant.id, {
                cloudId: row.id,
                units: row.units,
                room: row.room,
                effectiveFrom: row.effective_from,
                effectiveTo: row.effective_to,
                clientUpdatedAt: remoteTs,
              });
              const children = await db.sessions.where('patternId').equals(slotOccupant.id).toArray();
              for (const child of children) {
                const cloudId = AttendanceSyncPolicy.cloudSessionId(row.id, child.date);
                if (child.cloudId && child.cloudId !== cloudId) {
                  await recordTombstone('sessions', child.cloudId, userId, ts);
                }
                await db.sessions.update(child.id!, {
                  cloudId, clientUpdatedAt: Math.max(ts, (child.clientUpdatedAt ?? 0) + 1),
                });
              }
              if (oldCloudId) await recordTombstone('patterns', oldCloudId, userId, ts);
            } else if (placement === 'KEEP_LOCAL') {
              const ts = await nextLocalTs();
              await recordTombstone('patterns', row.id, userId, ts);
            }
          }
          highestApplied = highestApplied === null ? rev : Math.max(highestApplied, rev);
          after = rev;
        }
        if (snapshot || rows.length < pageLimit) {
          exhausted = true;
          break;
        }
      }
      progress.push({ highestApplied, firstDeferred, exhausted });
    }

    // 4. Sessions (C9 deleted-course orphan skip)
    {
      const pendingRescheduleLinks: Array<{
        cloudId: string;
        movedToCloudId: string | null;
        movedFromCloudId: string | null;
      }> = [];
      let after = floor;
      let highestApplied: number | null = null;
      let firstDeferred: number | null = null;
      let exhausted = false;
      for (let page = 0; page < 20; page++) {
        const rows = snapshot?.sessions ?? await transport.pullSessions(after, pageLimit);
        for (const row of rows) {
          const rev = row.revision ?? 0;
          const remoteTs = parseIsoInstantMs(row.client_updated_at) ?? 0;
          const deleted = row.deleted_at !== null;
          const localTomb = await db.syncTombstones.get(row.id);
          const existingByCloud = await db.sessions.where('cloudId').equals(row.id).first();
          const pattern = !deleted && row.pattern_id
            ? await db.patterns.where('cloudId').equals(row.pattern_id).first()
            : undefined;
          // Do not reinterpret a missing recurring slot as an extra class,
          // or let another course claim the local slot by pattern UUID.
          if (pattern && (await db.courses.get(pattern.courseId))?.cloudId !== row.course_id) {
            highestApplied = Math.max(highestApplied ?? 0, rev);
            after = rev;
            continue;
          }
          if (!deleted && row.status === 'SCHEDULED' && row.pattern_id && !pattern && !localTomb) {
            after = rev;
            if (deletedPatterns.has(row.pattern_id) || remoteDeletedCourses.has(row.course_id)) {
              highestApplied = Math.max(highestApplied ?? 0, rev);
            } else {
              firstDeferred ??= rev;
            }
            continue;
          }
          // Same 52 UUID bits as Android, exactly representable in a JS integer.
          const localPatternId = pattern?.id ?? (row.is_retired
            ? -1 - parseInt(row.id.replaceAll('-', '').slice(-13), 16) : null);
          const slotOccupant = !existingByCloud && localPatternId !== null && localPatternId > 0
            ? await db.sessions.where('[patternId+date]').equals([localPatternId, row.date]).first()
            : undefined;
          // The index owns identity independently of LWW. If the local edit
          // wins, keep its values but address the row already in that slot.
          if (slotOccupant && !AttendanceSyncPolicy.remoteWins(remoteTs, slotOccupant.clientUpdatedAt)) {
            // Acknowledgement of the previous ID says nothing about this server row.
            await db.sessions.update(slotOccupant.id!, { cloudId: row.id, syncedClientUpdatedAt: undefined });
            if (localTomb) await db.syncTombstones.delete(row.id);
            highestApplied = Math.max(highestApplied ?? 0, rev);
            after = rev;
            continue;
          }
          const localTs = Math.max(
            existingByCloud?.clientUpdatedAt ?? -1,
            localTomb?.clientUpdatedAt ?? -1,
          );
          const effectiveLocalTs = localTs >= 0 ? localTs : null;
          const decision = AttendanceSyncPolicy.decisionFor(remoteTs, deleted, effectiveLocalTs);

          if (decision === 'DELETE') {
            if (existingByCloud?.id !== undefined) await db.sessions.delete(existingByCloud.id);
            if (localTomb) await db.syncTombstones.delete(row.id);
          } else if (decision === 'APPLY') {
            if (localTomb) await db.syncTombstones.delete(row.id);
            const course = await db.courses.where('cloudId').equals(row.course_id).first();
            if (!course?.id) {
              if (remoteDeletedCourses.has(row.course_id)) {
                highestApplied = highestApplied === null ? rev : Math.max(highestApplied, rev);
                after = rev;
                continue;
              }
              if (firstDeferred === null) firstDeferred = rev;
              continue;
            }
            const placement = AttendanceSyncPolicy.sessionPlacement(
              existingByCloud !== undefined,
              slotOccupant === undefined,
              slotOccupant?.clientUpdatedAt ?? null,
              remoteTs,
            );
            const basePatch = {
              cloudId: row.id,
              courseId: course.id,
              patternId: localPatternId,
              date: row.date,
              startHour: row.start_hour,
              unitsPlanned: row.units_planned,
              unitsMaskBits: row.units_mask_bits,
              status: row.status,
              cancellationReason: row.cancellation_reason,
              kind: row.kind,
              room: row.room,
              note: row.note,
              approvedAt: row.approved_at,
              lastEditedAt: row.last_edited_at,
              movedToSessionId: null as number | null,
              movedFromSessionId: null as number | null,
              clientUpdatedAt: remoteTs,
              syncedClientUpdatedAt: remoteTs,
            };
            if (placement === 'UPDATE' && existingByCloud?.id !== undefined) {
              await db.sessions.update(existingByCloud.id, basePatch);
            } else if (placement === 'INSERT') {
              await db.sessions.add(basePatch);
            } else if (placement === 'ADOPT' && slotOccupant?.id !== undefined) {
              await db.sessions.update(slotOccupant.id, basePatch);
            }
            if (row.moved_to_session_id || row.moved_from_session_id) {
              pendingRescheduleLinks.push({
                cloudId: row.id,
                movedToCloudId: row.moved_to_session_id,
                movedFromCloudId: row.moved_from_session_id,
              });
            }
          }
          highestApplied = highestApplied === null ? rev : Math.max(highestApplied, rev);
          after = rev;
        }
        if (snapshot || rows.length < pageLimit) {
          exhausted = true;
          break;
        }
      }
      if (pendingRescheduleLinks.length > 0) {
        const allSessions = await db.sessions.toArray();
        const cloudToLocal = new Map<string, number>();
        for (const s of allSessions) {
          if (s.cloudId && s.id !== undefined) cloudToLocal.set(s.cloudId, s.id);
        }
        for (const link of pendingRescheduleLinks) {
          const localId = cloudToLocal.get(link.cloudId);
          if (localId === undefined) continue;
          const movedTo = link.movedToCloudId ? (cloudToLocal.get(link.movedToCloudId) ?? null) : null;
          const movedFrom = link.movedFromCloudId ? (cloudToLocal.get(link.movedFromCloudId) ?? null) : null;
          if (movedTo !== null || movedFrom !== null) {
            await db.sessions.update(localId, {
              movedToSessionId: movedTo,
              movedFromSessionId: movedFrom,
            });
          }
        }
      }
      progress.push({ highestApplied, firstDeferred, exhausted });
    }

    // 5. Accounts
    const remoteAcc = snapshot ? snapshot.account : await transport.pullAccount(userId);
    if (remoteAcc && remoteAcc.deleted_at === null) {
      const remoteTs = parseIsoInstantMs(remoteAcc.client_updated_at) ?? 0;
      const localSettings = await db.settings.get('singleton');
      if (AttendanceSyncPolicy.remoteWins(remoteTs, localSettings?.clientUpdatedAt ?? null)) {
        await db.settings.put({
          id: 'singleton',
          overallTargetBp: remoteAcc.overall_target_bp,
          defaultTargetBp: remoteAcc.default_target_bp,
          termStart: remoteAcc.term_start,
          termEnd: remoteAcc.term_end,
          holidays: remoteAcc.holidays,
          workingSaturdays: remoteAcc.working_saturdays,
          section: remoteAcc.section,
          batch: remoteAcc.batch,
          displayName: remoteAcc.display_name,
          attendanceBasis: remoteAcc.attendance_basis,
          joinedOn: remoteAcc.joined_on,
          clientUpdatedAt: remoteTs,
          activeSemesterId: localSettings?.activeSemesterId ?? null,
          appliedTimetableSequence: localSettings?.appliedTimetableSequence ?? null,
          dismissedMigrationNoticeKey: localSettings?.dismissedMigrationNoticeKey ?? null,
        });
      }
    }

    // Keep Android's reviewed history in the mirror. Delete only obsolete
    // drafts, after all remote table pages have had a chance to supply marks.
    await maintainAttendance();
    const updatedCursor = AttendanceSyncPolicy.cursorAfterPass(state.cursor, progress);
    const latestState = await loadOrInitState();
    await db.syncState.put({
      ...latestState,
      cursor: updatedCursor,
    });
  }

  async function maintainAttendance() {
    await db.transaction('rw', [...scopeTables(db), db.sessions, db.syncState, db.syncTombstones], async () => {
      await adoptLegacyCourses(db, await readScope(db), nextLocalTs);
      await pruneDrafts(db, nowMs());
    });
  }

  async function acknowledgeRows(
    table: AttendoDb['semesters' | 'courses' | 'patterns' | 'sessions'],
    sent: ReadonlyMap<string, { localId: number; sentAt: number }>,
    acks: PushAckRow[],
  ) {
    // Compare and write under one IndexedDB lock. Another tab may have edited a row in flight.
    await db.transaction('rw', table, async () => {
      for (const ack of acks) {
        const meta = sent.get(ack.id);
        if (!meta) continue;
        const returned = parseIsoInstantMs(ack.client_updated_at);
        if (returned === null || returned > meta.sentAt) continue;
        const resolved = AttendanceSyncPolicy.resolvedPushedTimestamp(meta.sentAt, returned);
        if (table !== db.sessions && resolved === meta.sentAt) continue;
        const current = await table.get(meta.localId);
        if (current?.cloudId !== ack.id || current.clientUpdatedAt !== meta.sentAt) continue;
        if (table === db.sessions) {
          await db.sessions.update(meta.localId, { clientUpdatedAt: resolved, syncedClientUpdatedAt: resolved });
        } else {
          await table.update(meta.localId, { clientUpdatedAt: resolved });
        }
      }
    });
  }

  async function runPush(userId: string, retryConflict = true): Promise<void> {
    const chunkSize = AttendanceSyncPolicy.PUSH_CHUNK_SIZE;
    const now = nowMs();
    const pending = await db.syncTombstones.toArray();
    const sentDeletes = new Map(pending.map(t => [t.cloudId, t]));

    // An edit in another tab can enqueue a newer deletion during a request.
    async function acknowledgeDeletions(ids: string[]) {
      await db.syncTombstones.where('cloudId').anyOf(ids).filter(current => {
        const sent = sentDeletes.get(current.cloudId);
        return sent?.clientUpdatedAt === current.clientUpdatedAt && sent.userId === current.userId;
      }).delete();
    }

    // 1. Semesters
    const sems = await db.semesters.toArray();
    const semRows: SemesterWireRow[] = [];
    const semSentAt = new Map<string, { localId: number; sentAt: number }>();
    for (const s of sems) {
      const cloudId = s.cloudId ?? AttendanceSyncPolicy.newCloudId();
      const ts = s.clientUpdatedAt ?? (await nextLocalTs());
      if (!s.cloudId || s.clientUpdatedAt === null) {
        await db.semesters.update(s.id!, { cloudId, clientUpdatedAt: ts });
      }
      semSentAt.set(cloudId, { localId: s.id!, sentAt: ts });
      semRows.push({
        id: cloudId,
        user_id: userId,
        year: s.year,
        kind: s.type,
        start_date: s.startDate,
        end_date: s.endDate,
        archived: s.archived,
        client_updated_at: formatIsoInstant(ts),
        deleted_at: null,
      });
    }
    for (const chunk of chunkArray(semRows, chunkSize)) {
      const acks = await transport.upsertSemesters(chunk);
      await acknowledgeRows(db.semesters, semSentAt, acks);
    }

    // Build semester localId -> cloudId map
    const semCloudMap = new Map<number, string>();
    for (const s of await db.semesters.toArray()) {
      if (s.id !== undefined && s.cloudId) semCloudMap.set(s.id, s.cloudId);
    }

    // 2. Courses
    const courses = await db.courses.toArray();
    const courseRows: CourseWireRow[] = [];
    const courseSentAt = new Map<string, { localId: number; sentAt: number }>();
    for (const c of courses) {
      if (c.semesterId !== null && !semCloudMap.has(c.semesterId)) continue;
      const cloudId = c.cloudId ?? AttendanceSyncPolicy.newCloudId();
      const ts = c.clientUpdatedAt ?? (await nextLocalTs());
      if (!c.cloudId || c.clientUpdatedAt === null) {
        await db.courses.update(c.id!, { cloudId, clientUpdatedAt: ts });
      }
      courseSentAt.set(cloudId, { localId: c.id!, sentAt: ts });
      courseRows.push({
        id: cloudId,
        user_id: userId,
        semester_id: c.semesterId !== null ? (semCloudMap.get(c.semesterId) ?? null) : null,
        name: c.name,
        code: c.code,
        instructor: c.instructor ?? null,
        target_bp: c.targetBasisPoints,
        color_argb: c.colorArgb | 0, // ARGB is a signed Int on Android and Postgres.
        archived: c.archived,
        client_updated_at: formatIsoInstant(ts),
        deleted_at: null,
      });
    }
    for (const chunk of chunkArray(courseRows, chunkSize)) {
      const acks = await transport.upsertCourses(chunk);
      await acknowledgeRows(db.courses, courseSentAt, acks);
    }

    const courseCloudMap = new Map<number, string>();
    for (const c of await db.courses.toArray()) {
      if (c.id !== undefined && c.cloudId && courseSentAt.has(c.cloudId)) courseCloudMap.set(c.id, c.cloudId);
    }

    // 3. Patterns
    // Archived courses can still have offline reviews that need their original slot.
    const patterns = await db.patterns.toArray();
    const patternRows: PatternWireRow[] = [];
    const patternSentAt = new Map<string, { localId: number; sentAt: number }>();
    for (const p of patterns) {
      const courseCloudId = courseCloudMap.get(p.courseId);
      if (!courseCloudId) continue;
      const cloudId = p.cloudId ?? AttendanceSyncPolicy.newCloudId();
      const ts = p.clientUpdatedAt ?? (await nextLocalTs());
      if (!p.cloudId || p.clientUpdatedAt === null) {
        await db.patterns.update(p.id!, { cloudId, clientUpdatedAt: ts });
      }
      patternSentAt.set(cloudId, { localId: p.id!, sentAt: ts });
      patternRows.push({
        id: cloudId,
        user_id: userId,
        course_id: courseCloudId,
        day_of_week: DAY_OF_WEEK_VALUE[p.dayOfWeek],
        start_hour: p.startHour,
        units: p.units,
        kind: p.kind,
        room: p.room,
        effective_from: p.effectiveFrom,
        effective_to: p.effectiveTo,
        client_updated_at: formatIsoInstant(ts),
        deleted_at: null,
      });
    }
    for (const chunk of chunkArray(patternRows, chunkSize)) {
      const acks = await transport.upsertPatterns(chunk);
      await acknowledgeRows(db.patterns, patternSentAt, acks);
    }

    const patternCloudMap = new Map<number, string>();
    for (const p of await db.patterns.toArray()) {
      if (p.id !== undefined && p.cloudId) patternCloudMap.set(p.id, p.cloudId);
    }

    // 4. Build the entire session payload from one IndexedDB snapshot.
    const sessions = await prepareSessions(patternCloudMap, courseCloudMap);
    const sessionCloudMap = new Map(sessions.map(s => [s.id, s.cloudId]));
    const sessionRows: SessionWireRow[] = [];
    const sessionSentAt = new Map<string, { localId: number; sentAt: number }>();
    for (const s of sessions) {
      if (s.syncedClientUpdatedAt === s.clientUpdatedAt) continue;
      const courseCloudId = courseCloudMap.get(s.courseId);
      const cloudId = s.cloudId;
      if (!courseCloudId || !cloudId) continue;
      const patternCloudId =
        s.patternId !== null && s.patternId > 0 ? (patternCloudMap.get(s.patternId) ?? null) : null;
      const ts = s.clientUpdatedAt ?? now;
      sessionSentAt.set(cloudId, { localId: s.id!, sentAt: ts });
      sessionRows.push({
        id: cloudId,
        user_id: userId,
        course_id: courseCloudId,
        pattern_id: patternCloudId,
        is_retired: s.patternId !== null && s.patternId < 0,
        date: s.date,
        start_hour: s.startHour,
        units_planned: s.unitsPlanned,
        units_mask_bits: s.unitsMaskBits,
        status: s.status,
        cancellation_reason: s.cancellationReason,
        kind: s.kind,
        room: s.room,
        note: s.note,
        approved_at: s.approvedAt,
        last_edited_at: s.lastEditedAt,
        moved_to_session_id:
          s.movedToSessionId !== null ? (sessionCloudMap.get(s.movedToSessionId) ?? null) : null,
        moved_from_session_id:
          s.movedFromSessionId !== null ? (sessionCloudMap.get(s.movedFromSessionId) ?? null) : null,
        client_updated_at: formatIsoInstant(ts),
        deleted_at: null,
      });
    }
    for (const [index, batch] of chunkArray(sessionRows, chunkSize).entries()) {
      // A preceding request may have spanned a rollover, archive or another
      // tab's edits. Do not upload stale rows from the earlier snapshot.
      let chunk = batch;
      if (index > 0) {
        chunk = await db.transaction('r', [...scopeTables(db), db.sessions], async () => {
          const scope = await readScope(db);
          const rows = await db.sessions.bulkGet(batch.map(r => sessionSentAt.get(r.id)!.localId));
          return batch.filter((r, i) => {
            const local = rows[i];
            return local?.cloudId === r.id && local.clientUpdatedAt === sessionSentAt.get(r.id)!.sentAt &&
              scope.syncIncludes(local);
          });
        });
        if (!chunk.length) continue;
      }
      let acks: PushAckRow[];
      try {
        acks = await transport.upsertSessions(chunk);
      } catch (error) {
        if (!retryConflict || (error as { code?: string } | null)?.code !== '23505') throw error;
        // A concurrent device may have filled the slot after our pull.
        // Rebuild the whole batch, including links to any adopted IDs.
        await runPull(userId, 'RECONCILE');
        return runPush(userId, false);
      }
      await acknowledgeRows(db.sessions, sessionSentAt, acks);
    }

    // 5. Account settings
    const settings = await db.settings.get('singleton');
    if (settings) {
      const ts = settings.clientUpdatedAt ?? (await nextLocalTs());
      if (settings.clientUpdatedAt === null) {
        await db.settings.update('singleton', { clientUpdatedAt: ts });
      }
      const ack = await transport.upsertAccount({
        user_id: userId,
        term_start: settings.termStart,
        term_end: settings.termEnd,
        holidays: settings.holidays,
        working_saturdays: settings.workingSaturdays,
        overall_target_bp: settings.overallTargetBp,
        default_target_bp: settings.defaultTargetBp,
        section: settings.section,
        batch: settings.batch,
        display_name: settings.displayName,
        attendance_basis: settings.attendanceBasis,
        joined_on: settings.joinedOn,
        client_updated_at: formatIsoInstant(ts),
        deleted_at: null,
      });
      const returnedMs = parseIsoInstantMs(ack.client_updated_at);
      const resolved = AttendanceSyncPolicy.resolvedPushedTimestamp(ts, returnedMs);
      if (resolved !== ts) {
        await db.transaction('rw', db.settings, async () => {
          if ((await db.settings.get('singleton'))?.clientUpdatedAt === ts) {
            await db.settings.update('singleton', { clientUpdatedAt: resolved });
          }
        });
      }
    }

    // Only release deletions after every live chunk and settings succeeded.
    // These are UPSERTs too. Even a deleted child needs its course to exist
    // if a previous attempt assigned IDs but failed to create the parent.
    const live = {
      semesters: semSentAt, courses: courseSentAt, patterns: patternSentAt, sessions: sessionSentAt,
    };
    // Filtered history is still live locally. An old self-tombstone must
    // never delete a retained mark merely because this pass did not send it.
    const retainedIds = new Set<string>();
    if (pending.length) {
      for (const table of [db.courses, db.patterns, db.sessions]) {
        for (const row of await table.toArray()) if (row.cloudId) retainedIds.add(row.cloudId);
      }
    }
    const pushableTombs: SyncTombstoneRecord[] = [];
    for (const tomb of pending) {
      if (!AttendanceSyncPolicy.tombstonePushableBy(tomb.userId, userId)) continue;
      if (live[tomb.table].has(tomb.cloudId) || retainedIds.has(tomb.cloudId)) {
        await acknowledgeDeletions([tomb.cloudId]);
      } else {
        pushableTombs.push(tomb);
      }
    }

    const fallbackCourseCloudId =
      courseCloudMap.values().next().value ??
      pushableTombs.find((x) => x.table === 'courses')?.cloudId ??
      null;

    async function sendDeletions<T extends { id: string }>(
      rows: T[], send: (chunk: T[]) => Promise<PushAckRow[]>,
    ) {
      for (const chunk of chunkArray(rows, chunkSize)) {
        await send(chunk);
        await acknowledgeDeletions(chunk.map(r => r.id));
      }
    }
    {
      const deletions: SemesterWireRow[] = [];
      for (const t of pushableTombs.filter((x) => x.table === 'semesters')) {
        deletions.push({
          id: t.cloudId,
          user_id: userId,
          year: 2026,
          kind: 'ODD',
          start_date: '2026-01-01',
          end_date: '2026-01-01',
          archived: true,
          client_updated_at: formatIsoInstant(t.clientUpdatedAt),
          deleted_at: formatIsoInstant(t.deletedAtMs),
        });
      }
      await sendDeletions(deletions, rows => transport.upsertSemesters(rows));
    }
    {
      const deletions: CourseWireRow[] = [];
      for (const t of pushableTombs.filter((x) => x.table === 'courses')) {
        deletions.push({
          id: t.cloudId,
          user_id: userId,
          semester_id: null,
          name: 'deleted',
          code: 'DELETED',
          instructor: null,
          target_bp: 7500,
          color_argb: 0,
          archived: true,
          client_updated_at: formatIsoInstant(t.clientUpdatedAt),
          deleted_at: formatIsoInstant(t.deletedAtMs),
        });
      }
      await sendDeletions(deletions, rows => transport.upsertCourses(rows));
    }
    {
      const deletions: PatternWireRow[] = [];
      for (const t of pushableTombs.filter((x) => x.table === 'patterns')) {
        const courseIdForTomb = t.parentCloudId ?? fallbackCourseCloudId;
        if (!courseIdForTomb) throw new Error('Missing course for pending deletion');
        deletions.push({
          id: t.cloudId,
          user_id: userId,
          course_id: courseIdForTomb,
          day_of_week: 1,
          start_hour: TimeGrid.FIRST_START_HOUR,
          units: 1,
          kind: 'LECTURE',
          room: null,
          effective_from: '2026-01-01',
          effective_to: null,
          client_updated_at: formatIsoInstant(t.clientUpdatedAt),
          deleted_at: formatIsoInstant(t.deletedAtMs),
        });
      }
      await sendDeletions(deletions, rows => transport.upsertPatterns(rows));
    }
    {
      const deletions: SessionWireRow[] = [];
      for (const t of pushableTombs.filter((x) => x.table === 'sessions')) {
        const courseIdForTomb = t.parentCloudId ?? fallbackCourseCloudId;
        if (!courseIdForTomb) throw new Error('Missing course for pending deletion');
        deletions.push({
          id: t.cloudId,
          user_id: userId,
          course_id: courseIdForTomb,
          pattern_id: null,
          is_retired: false,
          date: '2026-01-01',
          start_hour: TimeGrid.FIRST_START_HOUR,
          units_planned: 1,
          units_mask_bits: 0,
          status: 'CANCELLED',
          cancellation_reason: null,
          kind: 'LECTURE',
          room: null,
          note: null,
          approved_at: null,
          last_edited_at: null,
          moved_to_session_id: null,
          moved_from_session_id: null,
          client_updated_at: formatIsoInstant(t.clientUpdatedAt),
          deleted_at: formatIsoInstant(t.deletedAtMs),
        });
      }
      await sendDeletions(deletions, rows => transport.upsertSessions(rows));
    }

    const latest = await loadOrInitState();
    await db.syncState.put({ ...latest, initialPushDone: true, lastSyncedAtMs: nowMs() });
  }

  async function emptyMirror(): Promise<boolean> {
    return !(await db.semesters.count() || await db.courses.count() ||
      await db.patterns.count() || await db.sessions.count());
  }

  async function restoreMirror(userId: string) {
    // Download before opening IndexedDB's transaction. A failed page leaves the mirror and
    // its pause intact. Check ownership again inside the transaction before applying anything.
    async function download<T extends { user_id: string; revision?: number }>(
      read: (after: number, limit: number) => Promise<T[]>,
    ): Promise<T[]> {
      const all: T[] = [];
      const limit = AttendanceSyncPolicy.PULL_PAGE_SIZE;
      let after = 0;
      while (true) {
        const page = await read.call(transport, after, limit);
        if (page.some(row => row.user_id !== userId)) throw new Error('ownership_refused');
        all.push(...page);
        if (page.length < limit) return all;
        const next = page.at(-1)?.revision;
        if (!next || next <= after) throw new Error('invalid_revision');
        after = next;
      }
    }
    const snapshot: RestoreSnapshot = {
      semesters: await download(transport.pullSemesters),
      courses: await download(transport.pullCourses),
      patterns: await download(transport.pullPatterns),
      sessions: await download(transport.pullSessions),
      account: await transport.pullAccount(userId),
    };
    if (snapshot.account && snapshot.account.user_id !== userId) throw new Error('ownership_refused');
    await db.transaction('rw', [db.syncState, db.syncTombstones, ...scopeTables(db), db.sessions], async () => {
      const state = await db.syncState.get('singleton');
      if (!state?.restorePending || state.ownerUserId !== userId || state.ownerTerminated ||
          state.cloudClearedPaused) throw new Error('restore_unavailable');
      await db.syncTombstones.where('userId').anyOf(userId, '').delete();
      await db.syncState.update('singleton', { cursor: 0 });
      await runPull(userId, 'RECONCILE', snapshot);
      await db.syncState.update('singleton', {
        restorePending: false, initialPushDone: true, lastSyncedAtMs: nowMs(),
      });
    });
  }

  async function executeSingleFlight(
    userId: string,
    scope: PullScope,
    includePush: boolean,
    restoring = false,
  ): Promise<SyncRunResult> {
    if (paused) return { ok: false, reason: 'paused' };
    if (inFlight) {
      if (restoring) {
        await inFlight;
        return executeSingleFlight(userId, scope, false, true);
      }
      queuedUserId = userId;
      queuedScope = queuedScope === 'RECONCILE' || scope === 'RECONCILE' ? 'RECONCILE' : 'INCREMENTAL';
      return inFlight;
    }

    inFlight = (async (): Promise<SyncRunResult> => {
      try {
        const preState = await db.syncState.get('singleton');
        if (preState?.cloudClearedPaused) return { ok: false, reason: 'cloud_cleared_paused' };
        if (restoring && (!preState?.restorePending || preState.ownerUserId !== userId ||
            preState.ownerTerminated)) return { ok: false, reason: 'restore_unavailable' };
        if (!await checkOwnership(userId)) return { ok: false, reason: 'ownership_refused' };
        if (restoring) {
          await restoreMirror(userId);
        } else {
          if (preState?.restorePending) return { ok: false, reason: 'restore_required' };
          const empty = await emptyMirror();
          if (empty && await transport.hasLiveAttendance(userId)) {
            await db.syncState.update('singleton', { restorePending: true });
            notifyDidSync();
            return { ok: false, reason: 'restore_required' };
          }
          // Even an empty cloud is no reason to upload stale deletions from a wiped mirror.
          if (empty) await db.syncTombstones.where('userId').anyOf(userId, '').delete();
          await runPull(userId, scope);
          if (includePush) await runPush(userId);
        }
        broadcast?.postMessage({ type: 'sync_completed', userId, at: nowMs() });
        notifyDidSync();
        return { ok: true };
      } catch (err) {
        return { ok: false, reason: err instanceof Error ? err.message : 'sync_error' };
      } finally {
        inFlight = null;
        if (queuedUserId && queuedScope && !paused) {
          const nextUser = queuedUserId;
          const nextScope = queuedScope;
          queuedUserId = null;
          queuedScope = null;
          void executeSingleFlight(nextUser, nextScope, true);
        }
      }
    })();

    return inFlight;
  }

  return {
    sync(userId: string, scope: PullScope = 'INCREMENTAL'): Promise<SyncRunResult> {
      return executeSingleFlight(userId, scope, true);
    },

    syncNow(userId: string): Promise<SyncRunResult> {
      return executeSingleFlight(userId, 'RECONCILE', true);
    },

    restoreFromCloud(userId: string): Promise<SyncRunResult> {
      return executeSingleFlight(userId, 'RECONCILE', false, true);
    },

    pullOnly(userId: string, scope: PullScope = 'INCREMENTAL'): Promise<SyncRunResult> {
      return executeSingleFlight(userId, scope, false);
    },

    async pushOnlyForTest(userId: string): Promise<void> {
      const allowed = await checkOwnership(userId);
      if (!allowed) throw new Error('ownership_refused');
      await maintainAttendance();
      await runPush(userId);
    },

    async deleteMyCloudData(userId: string): Promise<SyncRunResult> {
      if (!transport.deleteMyCloudData) {
        return { ok: false, reason: 'unavailable' };
      }
      paused = true;
      queuedUserId = null;
      queuedScope = null;
      if (inFlight) {
        try {
          await inFlight;
        } catch {
          // ignore
        }
      }
      try {
        await transport.deleteMyCloudData();
        // Keep local attendance data in IndexedDB, but clear cloud IDs, tombstones, cursor,
        // and set `cloudClearedPaused = true` so this browser NEVER auto-re-uploads deleted data.
        await db.transaction(
          'rw',
          [db.semesters, db.courses, db.patterns, db.sessions, db.syncTombstones, db.syncState],
          async () => {
            await db.syncTombstones.clear();
            await db.semesters.toCollection().modify({ cloudId: null });
            await db.courses.toCollection().modify({ cloudId: null });
            await db.patterns.toCollection().modify({ cloudId: null });
            await db.sessions.toCollection().modify({ cloudId: null, syncedClientUpdatedAt: undefined });
            const latest = (await db.syncState.get('singleton')) ?? defaultSyncState();
            await db.syncState.put({
              ...latest,
              ownerUserId: userId,
              ownerTerminated: false,
              cursor: 0,
              initialPushDone: false,
              lastSyncedAtMs: null,
              lastAccountPushedAt: null,
              lastAccountRemoteAt: null,
              cloudClearedPaused: true,
              restorePending: false,
            });
          },
        );
        notifyDidSync();
        return { ok: true };
      } catch (err) {
        paused = false;
        return { ok: false, reason: err instanceof Error ? err.message : 'delete_cloud_failed' };
      }
    },

    async resumeAfterCloudClear(userId: string): Promise<SyncRunResult> {
      const latest = (await db.syncState.get('singleton')) ?? defaultSyncState();
      await db.syncState.put({ ...latest, cloudClearedPaused: false });
      paused = false;
      return executeSingleFlight(userId, 'RECONCILE', true);
    },

    pause(): void {
      paused = true;
      queuedUserId = null;
      queuedScope = null;
    },

    async stopAndDrain(): Promise<void> {
      paused = true;
      queuedUserId = null;
      queuedScope = null;
      if (inFlight) {
        try {
          await inFlight;
        } catch {
          // ignore
        }
      }
    },

    resume(): void {
      paused = false;
    },

    onDidSync(listener: () => void): () => void {
      didSyncListeners.add(listener);
      return () => {
        didSyncListeners.delete(listener);
      };
    },

    attachBrowserTriggers(getUserId: () => string | null): () => void {
      const onOnline = () => {
        const uid = getUserId();
        if (uid) void executeSingleFlight(uid, 'INCREMENTAL', true);
      };
      const onVisibility = () => {
        if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
          const uid = getUserId();
          if (uid) void executeSingleFlight(uid, 'INCREMENTAL', true);
        }
      };
      if (typeof window !== 'undefined') {
        window.addEventListener('online', onOnline);
      }
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', onVisibility);
      }
      return () => {
        if (typeof window !== 'undefined') {
          window.removeEventListener('online', onOnline);
        }
        if (typeof document !== 'undefined') {
          document.removeEventListener('visibilitychange', onVisibility);
        }
      };
    },

    dispose(): void {
      paused = true;
      broadcast?.close();
    },
  };
}
