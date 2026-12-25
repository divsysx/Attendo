import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AttendanceSyncPolicy, formatIsoInstant, parseIsoInstantMs } from '../core';
import { createAttendoDb, type AttendoDb } from './db';
import {
  createSyncEngine,
  type AccountWireRow,
  type AttendanceSyncTransport,
  type CourseWireRow,
  type PatternWireRow,
  type PushAckRow,
  type SemesterWireRow,
  type SessionWireRow,
} from './syncEngine';

class FakeCloudServer implements AttendanceSyncTransport {
  revision = 0;
  semesters = new Map<string, SemesterWireRow>();
  courses = new Map<string, CourseWireRow>();
  patterns = new Map<string, PatternWireRow>();
  sessions = new Map<string, SessionWireRow>();
  accounts = new Map<string, AccountWireRow>();
  clampFutureToMs: number | null = null;
  pullCalls: Array<{ table: string; afterRevision: number }> = [];

  private nextRev(): number {
    this.revision += 1;
    return this.revision;
  }

  private applyLww<T extends { id: string; client_updated_at: string; revision?: number }>(
    map: Map<string, T>,
    incoming: T,
  ): PushAckRow {
    let tsMs = parseIsoInstantMs(incoming.client_updated_at) ?? Date.now();
    if (this.clampFutureToMs !== null && tsMs > this.clampFutureToMs) {
      tsMs = this.clampFutureToMs;
    }
    const clampedIso = formatIsoInstant(tsMs);
    const existing = map.get(incoming.id);
    if (existing) {
      const oldMs = parseIsoInstantMs(existing.client_updated_at) ?? 0;
      if (tsMs <= oldMs) {
        // RETURN OLD (migration 0022 lww_touch)
        return {
          id: existing.id,
          client_updated_at: existing.client_updated_at,
          revision: existing.revision ?? 0,
        };
      }
    }
    const rev = this.nextRev();
    map.set(incoming.id, { ...incoming, client_updated_at: clampedIso, revision: rev });
    return { id: incoming.id, client_updated_at: clampedIso, revision: rev };
  }

  async pullSemesters(afterRevision: number, limit: number): Promise<SemesterWireRow[]> {
    this.pullCalls.push({ table: 'semesters', afterRevision });
    return [...this.semesters.values()]
      .filter((r) => (r.revision ?? 0) > afterRevision)
      .sort((a, b) => (a.revision ?? 0) - (b.revision ?? 0))
      .slice(0, limit);
  }
  async pullCourses(afterRevision: number, limit: number): Promise<CourseWireRow[]> {
    this.pullCalls.push({ table: 'courses', afterRevision });
    return [...this.courses.values()]
      .filter((r) => (r.revision ?? 0) > afterRevision)
      .sort((a, b) => (a.revision ?? 0) - (b.revision ?? 0))
      .slice(0, limit);
  }
  async pullPatterns(afterRevision: number, limit: number): Promise<PatternWireRow[]> {
    this.pullCalls.push({ table: 'patterns', afterRevision });
    return [...this.patterns.values()]
      .filter((r) => (r.revision ?? 0) > afterRevision)
      .sort((a, b) => (a.revision ?? 0) - (b.revision ?? 0))
      .slice(0, limit);
  }
  async pullSessions(afterRevision: number, limit: number): Promise<SessionWireRow[]> {
    this.pullCalls.push({ table: 'sessions', afterRevision });
    return [...this.sessions.values()]
      .filter((r) => (r.revision ?? 0) > afterRevision)
      .sort((a, b) => (a.revision ?? 0) - (b.revision ?? 0))
      .slice(0, limit);
  }
  async pullAccount(userId: string): Promise<AccountWireRow | null> {
    this.pullCalls.push({ table: 'accounts', afterRevision: 0 });
    return this.accounts.get(userId) ?? null;
  }

  async upsertSemesters(rows: SemesterWireRow[]): Promise<PushAckRow[]> {
    return rows.map((r) => this.applyLww(this.semesters, r));
  }
  async upsertCourses(rows: CourseWireRow[]): Promise<PushAckRow[]> {
    return rows.map((r) => this.applyLww(this.courses, r));
  }
  async upsertPatterns(rows: PatternWireRow[]): Promise<PushAckRow[]> {
    return rows.map((r) => this.applyLww(this.patterns, r));
  }
  async upsertSessions(rows: SessionWireRow[]): Promise<PushAckRow[]> {
    return rows.map((r) => this.applyLww(this.sessions, r));
  }
  async upsertAccount(row: AccountWireRow): Promise<{ client_updated_at: string; revision: number }> {
    const existing = this.accounts.get(row.user_id);
    const inMs = parseIsoInstantMs(row.client_updated_at) ?? Date.now();
    const oldMs = existing ? (parseIsoInstantMs(existing.client_updated_at) ?? 0) : -1;
    if (existing && inMs <= oldMs) {
      return { client_updated_at: existing.client_updated_at, revision: existing.revision ?? 0 };
    }
    const rev = this.nextRev();
    this.accounts.set(row.user_id, { ...row, revision: rev });
    return { client_updated_at: row.client_updated_at, revision: rev };
  }
}

describe('SyncEngine (PULL -> PUSH, C1/C2/C4/C7/C9/L2)', () => {
  let db: AttendoDb;
  let cloud: FakeCloudServer;

  beforeEach(async () => {
    db = createAttendoDb(`attendo-sync-test-${crypto.randomUUID()}`);
    await db.open();
    cloud = new FakeCloudServer();
  });

  afterEach(async () => {
    await db.delete();
  });

  it('C1: respects local tombstones on pull and purges stale self-tombstones before push', async () => {
    const userId = 'user-1';
    const semCloudId = '11111111-1111-4111-8111-111111111111';
    // Cloud holds older live semester at t=1000
    cloud.semesters.set(semCloudId, {
      id: semCloudId,
      user_id: userId,
      year: 2026,
      kind: 'ODD',
      start_date: '2026-07-28',
      end_date: '2026-12-01',
      archived: false,
      client_updated_at: formatIsoInstant(1000),
      revision: 1,
      deleted_at: null,
    });
    // Local has a newer tombstone at t=2000 -> must NOT resurrect on pull, and must push tombstone
    await db.syncTombstones.put({
      cloudId: semCloudId,
      table: 'semesters',
      userId,
      deletedAtMs: 2000,
      clientUpdatedAt: 2000,
    });

    const engine = createSyncEngine({ db, transport: cloud, nowMs: () => 3000 });
    const res = await engine.sync(userId, 'INCREMENTAL');
    expect(res.ok).toBe(true);
    expect(await db.semesters.count()).toBe(0);
    expect(cloud.semesters.get(semCloudId)?.deleted_at).not.toBeNull();
    expect(await db.syncTombstones.count()).toBe(0);
  });

  it('C2: adopts server-clamped timestamp (< sentAt) and ignores RETURN OLD (> sentAt)', async () => {
    const userId = 'user-1';
    const sem1 = '11111111-1111-4111-8111-111111111111';
    const sem2 = '22222222-2222-4222-8222-222222222222';
    // Server clamps future timestamps down to 5000
    cloud.clampFutureToMs = 5000;
    // Server already has a newer sem2 at t=9000 (will RETURN OLD when local pushes t=3000)
    cloud.semesters.set(sem2, {
      id: sem2,
      user_id: userId,
      year: 2025,
      kind: 'EVEN',
      start_date: '2025-01-05',
      end_date: '2025-05-15',
      archived: true,
      client_updated_at: formatIsoInstant(9000),
      revision: 1,
      deleted_at: null,
    });

    await db.semesters.bulkAdd([
      {
        cloudId: sem1,
        year: 2026,
        type: 'ODD',
        startDate: '2026-07-28',
        endDate: '2026-12-01',
        archived: false,
        clientUpdatedAt: 99_000, // skewed future clock
      },
      {
        cloudId: sem2,
        year: 2025,
        type: 'EVEN',
        startDate: '2025-01-05',
        endDate: '2025-05-15',
        archived: false,
        clientUpdatedAt: 3000, // stale vs server 9000
      },
    ]);

    // Pre-seed cursor=1 so pull doesn't overwrite sem2 before push tests RETURN OLD
    await db.syncState.put({
      id: 'singleton',
      ownerUserId: userId,
      ownerTerminated: false,
      loggedOutEditsForUserId: null,
      cursor: 1,
      initialPushDone: true,
      lastSyncedAtMs: null,
      lastWriteMillis: 99_000,
      lastAccountPushedAt: null,
      lastAccountRemoteAt: null,
    });

    const engine = createSyncEngine({ db, transport: cloud, nowMs: () => 5000 });
    await engine.pushOnlyForTest(userId);

    const local1 = await db.semesters.where('cloudId').equals(sem1).first();
    const local2 = await db.semesters.where('cloudId').equals(sem2).first();
    // Clamped down to 5000
    expect(local1?.clientUpdatedAt).toBe(5000);
    // RETURN OLD ignored -> stayed at 3000 so next pull wins
    expect(local2?.clientUpdatedAt).toBe(3000);
  });

  it('C9: remote tombstoned course skips orphaned child patterns/sessions without wedging cursor', async () => {
    const userId = 'user-1';
    const deletedCourseId = '33333333-3333-4333-8333-333333333333';
    cloud.courses.set(deletedCourseId, {
      id: deletedCourseId,
      user_id: userId,
      semester_id: null,
      name: 'Deleted',
      code: 'DEL101',
      target_bp: 7500,
      color_argb: 0,
      archived: false,
      client_updated_at: formatIsoInstant(2000),
      revision: 10,
      deleted_at: formatIsoInstant(2000),
    });
    // Orphan child pattern at rev 11 whose course was tombstoned above
    cloud.patterns.set('44444444-4444-4444-8444-444444444444', {
      id: '44444444-4444-4444-8444-444444444444',
      user_id: userId,
      course_id: deletedCourseId,
      day_of_week: 1,
      start_hour: 9,
      units: 1,
      kind: 'LECTURE',
      room: 'LH-1',
      effective_from: '2026-07-28',
      effective_to: null,
      client_updated_at: formatIsoInstant(1500),
      revision: 11,
      deleted_at: null,
    });

    const engine = createSyncEngine({ db, transport: cloud, nowMs: () => 5000 });
    const res = await engine.sync(userId, 'RECONCILE');
    expect(res.ok).toBe(true);
    const syncState = await db.syncState.get('singleton');
    // Cursor MUST advance past rev 11 (not wedged at 10!)
    expect(syncState?.cursor).toBeGreaterThanOrEqual(11);
  });

  it('C7 & L2: deduplicates courses on (semester, lower(code)) and assigns UUIDv5 / retiredSessionCloudId', async () => {
    const userId = 'user-1';
    const semCloudId = '11111111-1111-4111-8111-111111111111';
    const localCourseCloudId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const remoteCourseCloudId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

    const semId = (await db.semesters.add({
      cloudId: semCloudId,
      year: 2026,
      type: 'ODD',
      startDate: '2026-07-28',
      endDate: '2026-12-01',
      archived: false,
      clientUpdatedAt: 1000,
    })) as number;

    const courseId = (await db.courses.add({
      cloudId: localCourseCloudId,
      semesterId: semId,
      name: 'Algorithms',
      code: 'cs301',
      targetBasisPoints: 7500,
      colorArgb: 0,
      archived: false,
      clientUpdatedAt: 1000,
    })) as number;

    const patternCloudId = '6b1f0d3a-8c4e-4a2b-9f7d-1e5c2a8b40d1';
    const patternId = (await db.patterns.add({
      cloudId: patternCloudId,
      courseId,
      dayOfWeek: 'SATURDAY',
      startHour: 10,
      units: 1,
      kind: 'LECTURE',
      room: 'LH-1',
      effectiveFrom: '2026-07-28',
      effectiveTo: null,
      clientUpdatedAt: 1000,
    })) as number;

    // Pattern-generated session (no cloudId yet -> must get pinned UUIDv5)
    await db.sessions.add({
      cloudId: null,
      courseId,
      patternId,
      date: '2026-09-19',
      startHour: 10,
      unitsPlanned: 1,
      unitsMaskBits: 1,
      status: 'HELD',
      cancellationReason: null,
      kind: 'LECTURE',
      room: 'LH-1',
      note: null,
      approvedAt: formatIsoInstant(1000),
      lastEditedAt: formatIsoInstant(1000),
      movedToSessionId: null,
      movedFromSessionId: null,
      clientUpdatedAt: 1000,
    });

    // Retired-pattern session (patternId = -5 -> must get retiredSessionCloudId and pattern_id = null)
    await db.sessions.add({
      cloudId: null,
      courseId,
      patternId: -5,
      date: '2026-09-12',
      startHour: 11,
      unitsPlanned: 1,
      unitsMaskBits: 1,
      status: 'HELD',
      cancellationReason: null,
      kind: 'LECTURE',
      room: 'LH-2',
      note: null,
      approvedAt: formatIsoInstant(1000),
      lastEditedAt: formatIsoInstant(1000),
      movedToSessionId: null,
      movedFromSessionId: null,
      clientUpdatedAt: 1000,
    });

    // Remote has newer duplicate course CS301 -> SUPERSEDE localCourseCloudId
    cloud.semesters.set(semCloudId, {
      id: semCloudId,
      user_id: userId,
      year: 2026,
      kind: 'ODD',
      start_date: '2026-07-28',
      end_date: '2026-12-01',
      archived: false,
      client_updated_at: formatIsoInstant(1000),
      revision: 1,
      deleted_at: null,
    });
    cloud.courses.set(remoteCourseCloudId, {
      id: remoteCourseCloudId,
      user_id: userId,
      semester_id: semCloudId,
      name: 'Algorithms (Updated)',
      code: 'CS301',
      target_bp: 8000,
      color_argb: 0,
      archived: false,
      client_updated_at: formatIsoInstant(2000),
      revision: 2,
      deleted_at: null,
    });

    const engine = createSyncEngine({ db, transport: cloud, nowMs: () => 5000 });
    const res = await engine.sync(userId, 'RECONCILE');
    expect(res.ok).toBe(true);

    // Only 1 course survives locally with remoteCourseCloudId; old cloudId tombstoned in cloud
    const courses = await db.courses.toArray();
    expect(courses).toHaveLength(1);
    expect(courses[0]?.cloudId).toBe(remoteCourseCloudId);
    expect(cloud.courses.get(localCourseCloudId)?.deleted_at).not.toBeNull();

    // Pattern session pushed with exact pinned UUIDv5
    const expectedPatternSessId = AttendanceSyncPolicy.cloudSessionId(patternCloudId, '2026-09-19');
    expect(expectedPatternSessId).toBe('dbf54237-bd05-599c-86b2-4f0a040c8250');
    expect(cloud.sessions.has(expectedPatternSessId)).toBe(true);

    // Retired session pushed with retiredSessionCloudId and pattern_id = null (L2)
    const expectedRetiredId = AttendanceSyncPolicy.retiredSessionCloudId(
      remoteCourseCloudId,
      '2026-09-12',
      11,
      'LECTURE',
    );
    const retiredWire = cloud.sessions.get(expectedRetiredId);
    expect(retiredWire).toBeDefined();
    expect(retiredWire?.pattern_id).toBeNull();
  });

  it('C4 & triggers: refuses cross-account sync, uses pullFloor(RECONCILE)=0 for syncNow, and runs single-flight', async () => {
    await db.syncState.put({
      id: 'singleton',
      ownerUserId: 'user-A',
      ownerTerminated: false,
      loggedOutEditsForUserId: null,
      cursor: 250,
      initialPushDone: true,
      lastSyncedAtMs: null,
      lastWriteMillis: 1000,
      lastAccountPushedAt: null,
      lastAccountRemoteAt: null,
    });

    const engine = createSyncEngine({ db, transport: cloud, nowMs: () => 5000 });
    // Different user refused (C4)
    const refused = await engine.sync('user-B', 'INCREMENTAL');
    expect(refused.ok).toBe(false);
    expect(refused.reason).toBe('ownership_refused');

    // Incremental uses overlapStart(250) = 150; syncNow (RECONCILE) uses 0
    await engine.sync('user-A', 'INCREMENTAL');
    expect(cloud.pullCalls.find((c) => c.table === 'semesters')?.afterRevision).toBe(150);

    cloud.pullCalls = [];
    await engine.syncNow('user-A');
    expect(cloud.pullCalls.find((c) => c.table === 'semesters')?.afterRevision).toBe(0);
  });
});
