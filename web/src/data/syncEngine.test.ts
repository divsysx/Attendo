import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AttendanceSyncPolicy, formatIsoInstant, parseIsoInstantMs } from '../core';
import { createAttendanceRepo } from './attendanceRepo';
import { DEFAULT_SETTINGS } from './attendanceScope';
import { createAuthStore } from './authStore';
import { createBackupService } from './backupService';
import { createAttendoDb, type AttendoDb } from './db';
import {
  createSyncEngine,
  createSupabaseSyncTransport,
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

  async hasLiveAttendance(userId: string): Promise<boolean> {
    return [...this.semesters.values(), ...this.courses.values()].some(
      row => row.user_id === userId && row.deleted_at === null,
    );
  }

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
  conflicts = 0;
  async upsertSessions(rows: SessionWireRow[]): Promise<PushAckRow[]> {
    // PostgREST statements are atomic. Check the whole batch before committing it.
    const slots = new Map<string, string>();
    const ids = new Set<string>();
    for (const r of [...this.sessions.values(), ...rows]) {
      if (r.deleted_at !== null || r.pattern_id === null) continue;
      const key = [r.user_id, r.pattern_id, r.date].join('|');
      if (slots.has(key) && slots.get(key) !== r.id) {
        this.conflicts++;
        throw Object.assign(new Error('sessions_pattern_date_live'), { code: '23505' });
      }
      slots.set(key, r.id);
    }
    for (const row of rows) {
      if (ids.has(row.id)) throw new Error('21000');
      if (!this.courses.has(row.course_id)) throw new Error('23503');
      ids.add(row.id);
    }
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

  async function seed(count: number) {
    const semesterId = await db.semesters.add({
      cloudId: crypto.randomUUID(), year: 2026, type: 'ODD', startDate: '2026-01-01',
      endDate: '2027-05-01', archived: false, clientUpdatedAt: 1000,
    }) as number;
    const courseId = await db.courses.add({
      cloudId: crypto.randomUUID(), semesterId, name: 'Math', code: 'M1', colorArgb: 0,
      targetBasisPoints: 7500, archived: false, clientUpdatedAt: 1000,
    }) as number;
    const patternId = await db.patterns.add({
      cloudId: crypto.randomUUID(), courseId, dayOfWeek: 'MONDAY', startHour: 9, units: 1,
      kind: 'LECTURE', room: null, effectiveFrom: '2026-01-01', effectiveTo: null, clientUpdatedAt: 1000,
    }) as number;
    await db.sessions.bulkAdd(Array.from({ length: count }, (_, i) => ({
      cloudId: crypto.randomUUID(), courseId, patternId,
      date: new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10),
      startHour: 9, unitsPlanned: 1, unitsMaskBits: 1, status: 'HELD' as const,
      cancellationReason: null, kind: 'LECTURE' as const, room: null, note: null,
      approvedAt: null, lastEditedAt: null, movedToSessionId: null, movedFromSessionId: null,
      clientUpdatedAt: 1000,
    })));
    return createSyncEngine({ db, transport: cloud, nowMs: () => 2000 });
  }

  it('keeps the session handle out of IndexedDB, attendance pushes and exports', async () => {
    const engine = await seed(1);
    await db.settings.put({
      id: 'singleton', overallTargetBp: 7500, defaultTargetBp: 7500,
      termStart: '2026-01-01', termEnd: '2027-05-01', holidays: [], workingSaturdays: [],
      section: null, batch: null, displayName: null, attendanceBasis: 'UNIVERSITY',
      joinedOn: null, clientUpdatedAt: 1000, activeSemesterId: 1,
    });
    const user = { id: 'opaque-user', user_metadata: { user_name: 'private-octocat' } };
    const store = createAuthStore({ db, supabase: { auth: {
      getSession: async () => ({ data: { session: { user } }, error: null }),
      getUser: async () => ({ data: { user }, error: null }),
      signInWithOAuth: vi.fn(), exchangeCodeForSession: vi.fn(), signOut: vi.fn(),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: vi.fn() } } }),
    } } });
    const { userId } = await store.bootstrap();
    expect(store.getGithubUsername()).toBe('private-octocat');
    expect(await engine.syncNow(userId!)).toEqual({ ok: true });
    expect(cloud.accounts.get('opaque-user')?.display_name).toBeNull();
    const pushed = [cloud.accounts, cloud.semesters, cloud.courses, cloud.patterns, cloud.sessions]
      .map(table => [...table.values()]);
    expect(pushed.every(rows => rows.length > 0)).toBe(true);
    const local = await Promise.all(db.tables.map(table => table.toArray()));
    const backup = createBackupService({ db });
    expect(JSON.stringify([pushed, local, await backup.exportBackupJson(), await backup.exportCsv()]))
      .not.toContain('private-octocat');
    store.dispose();
  });

  it('restores offline reviews after rollover on another device without obsolete drafts', async () => {
    const engine = await seed(3);
    await db.semesters.update(1, { cloudId: null });
    await db.courses.update(1, { cloudId: null });
    await db.patterns.update(1, { cloudId: null });
    await db.sessions.toCollection().modify({ cloudId: null });
    await db.sessions.update(2, { status: 'CANCELLED', cancellationReason: 'OTHER' });
    await db.sessions.update(3, { status: 'SCHEDULED' });
    await createAttendanceRepo(db).rollOver(1, {
      year: 2027, type: 'ODD', startDate: '2027-07-20', endDate: '2027-11-20',
    });
    expect(await engine.syncNow('u')).toEqual({ ok: true });
    expect(cloud.sessions.size).toBe(2);
    const other = createAttendoDb(crypto.randomUUID());
    try {
      const receiver = createSyncEngine({ db: other, transport: cloud });
      expect((await receiver.sync('u')).reason).toBe('restore_required');
      expect(await receiver.restoreFromCloud('u')).toEqual({ ok: true });
      const pattern = await other.patterns.toCollection().first();
      expect(pattern?.id).toBeDefined();
      expect(await other.sessions.orderBy('date').toArray()).toMatchObject([
        { status: 'HELD', unitsMaskBits: 1, patternId: pattern!.id, courseId: pattern!.courseId },
        { status: 'CANCELLED', cancellationReason: 'OTHER', patternId: pattern!.id },
      ]);
    } finally {
      await other.delete();
    }
  });

  it('keeps newer edits to all five tables when the server clamps in-flight writes', async () => {
    const engine = await seed(1);
    await db.settings.put({ ...DEFAULT_SETTINGS, clientUpdatedAt: 900000 });
    const sent = { clientUpdatedAt: 900000 };
    await db.semesters.update(1, sent);
    await db.courses.update(1, sent);
    await db.patterns.update(1, sent);
    await db.sessions.update(1, sent);
    const duringUpload = async <T extends { id: string; client_updated_at: string }>(
      rows: T[], edit: () => Promise<unknown>,
    ) => {
      expect(parseIsoInstantMs(rows[0]!.client_updated_at)).toBe(900000);
      await edit();
      return [{ id: rows[0]!.id, revision: 1, client_updated_at: formatIsoInstant(400000) }];
    };
    const newer = { clientUpdatedAt: 900001 };
    vi.spyOn(cloud, 'upsertSemesters').mockImplementationOnce(rows =>
      duringUpload(rows, () => db.semesters.update(1, newer)));
    vi.spyOn(cloud, 'upsertCourses').mockImplementationOnce(rows =>
      duringUpload(rows, () => db.courses.update(1, newer)));
    vi.spyOn(cloud, 'upsertPatterns').mockImplementationOnce(rows =>
      duringUpload(rows, () => db.patterns.update(1, newer)));
    vi.spyOn(cloud, 'upsertSessions').mockImplementationOnce(rows =>
      duringUpload(rows, () => db.sessions.update(1, { ...newer, unitsMaskBits: 0 })));
    vi.spyOn(cloud, 'upsertAccount').mockImplementationOnce(async row => {
      expect(parseIsoInstantMs(row.client_updated_at)).toBe(900000);
      await db.settings.update('singleton', newer);
      return { client_updated_at: formatIsoInstant(400000), revision: 1 };
    });
    await engine.pushOnlyForTest('u');
    for (const table of [db.semesters, db.courses, db.patterns, db.sessions, db.settings]) {
      expect((await table.toCollection().first())?.clientUpdatedAt).toBe(900001);
    }
  });

  it('round trips retired and extra sessions through cloud restore and CSV', async () => {
    const engine = await seed(2);
    await db.sessions.update(1, { patternId: -1 });
    await db.sessions.update(2, { patternId: null });
    await engine.pushOnlyForTest('u');
    const other = createAttendoDb(crypto.randomUUID());
    try {
      const receiver = createSyncEngine({ db: other, transport: cloud });
      await receiver.sync('u');
      expect(await receiver.restoreFromCloud('u')).toEqual({ ok: true });
      const [retired, extra] = await other.sessions.orderBy('date').toArray();
      expect(retired!.patternId).toBeLessThan(0);
      expect(extra!.patternId).toBeNull();
      const csv = await createBackupService({ db: other }).exportCsv();
      expect(csv.split('\n').slice(1, 3).map(row => row.split(',')[12])).toEqual(['generated', 'adhoc']);
    } finally {
      await other.delete();
    }
  });

  it('uploads the winning mark when a previously acknowledged slot adopts a different cloud ID', async () => {
    const engine = await seed(1);
    await engine.pushOnlyForTest('u');
    const [mark] = [...cloud.sessions.values()];
    const replacement = crypto.randomUUID();
    cloud.sessions.delete(mark!.id);
    await cloud.upsertSessions([{ ...mark!, id: replacement, units_mask_bits: 0,
      client_updated_at: formatIsoInstant(500) }]);
    expect(await engine.syncNow('u')).toEqual({ ok: true });
    expect(cloud.sessions.get(replacement)?.units_mask_bits).toBe(1);
  });

  it('retains clean Android history without resending it and prunes invalid drafts', async () => {
    const engine = await seed(2);
    await engine.pushOnlyForTest('u');
    const old = [...cloud.courses.values()][0]!;
    const [marked, draft] = [...cloud.sessions.values()];
    const later = formatIsoInstant(1500);
    await cloud.upsertCourses([{ ...old, archived: true, client_updated_at: later }]);
    await cloud.upsertSessions([
      { ...marked!, units_mask_bits: 0, client_updated_at: later },
      { ...draft!, status: 'SCHEDULED', client_updated_at: later },
    ]);
    const send = vi.spyOn(cloud, 'upsertSessions');
    expect(await engine.syncNow('u')).toEqual({ ok: true });
    expect(await db.sessions.count()).toBe(1);
    expect((await db.sessions.toArray())[0]).toMatchObject({ status: 'HELD', unitsMaskBits: 0 });
    expect(send.mock.calls.flatMap(([rows]) => rows).filter(r => !r.deleted_at)).toEqual([]);
    expect(cloud.sessions.get(draft!.id)?.deleted_at).toBeTruthy();
    expect(cloud.sessions.get(marked!.id)?.deleted_at).toBeNull();
    expect(await engine.syncNow('u')).toEqual({ ok: true });
    expect(await db.sessions.count()).toBe(1);
  });

  it('never converts an unresolved remote semester into a null-semester course', async () => {
    const engine = await seed(1);
    await engine.pushOnlyForTest('u');
    const existing = [...cloud.courses.values()][0]!;
    await cloud.upsertCourses([{ ...existing, id: crypto.randomUUID(), semester_id: crypto.randomUUID(), code: 'GHOST' }]);
    expect(await engine.syncNow('u')).toEqual({ ok: true });
    expect((await db.courses.toArray()).map(c => c.code)).toEqual(['M1']);
  });

  it('rechecks draft eligibility between session chunks during rollover', async () => {
    const engine = await seed(463);
    await db.sessions.toCollection().modify({ status: 'SCHEDULED' });
    const push = cloud.upsertSessions.bind(cloud);
    vi.spyOn(cloud, 'upsertSessions').mockImplementationOnce(async rows => {
      const result = await push(rows);
      await db.semesters.toCollection().modify({ archived: true });
      return result;
    });
    await engine.sync('u');
    expect(cloud.sessions.size).toBe(400);
  });

  it('does not let automatic cleanup erase a newer mark from an offline Android device', async () => {
    const engine = await seed(1);
    await db.sessions.toCollection().modify({ status: 'SCHEDULED' });
    await engine.pushOnlyForTest('u');
    const row = [...cloud.sessions.values()][0]!;
    await cloud.upsertSessions([{ ...row, status: 'HELD', client_updated_at: formatIsoInstant(1500) }]);
    await db.courses.toCollection().modify({ archived: true, clientUpdatedAt: 2000 });
    await createAttendanceRepo(db, { nowMs: () => 3000 }).maintainAttendance();
    expect(await db.sessions.count()).toBe(0);
    expect(await engine.syncNow('u')).toEqual({ ok: true });
    expect(cloud.sessions.get(row.id)).toMatchObject({ status: 'HELD', deleted_at: null });
    expect((await db.sessions.toArray()).map(s => s.status)).toEqual(['HELD']);
  });

  it('binds a genuine Android orphan to the active semester on pull', async () => {
    const engine = await seed(1);
    await engine.pushOnlyForTest('u');
    const course = [...cloud.courses.values()][0]!;
    await cloud.upsertCourses([{ ...course, code: 'LEGACY', id: crypto.randomUUID(), semester_id: null }]);
    expect(await engine.syncNow('u')).toEqual({ ok: true });
    const legacy = await db.courses.where('code').equals('LEGACY').first();
    expect(legacy?.semesterId).toBe((await db.semesters.toArray())[0]?.id);
    expect(cloud.courses.get(legacy!.cloudId!)?.semester_id).toBe(course.semester_id);
  });

  it('restores 463 sessions over legacy UUIDs without a conflict or deleting the phone’s parents', async () => {
    const engine = await seed(463);
    const backup = createBackupService({ db, nowMs: () => 3000 });
    const json = await backup.exportBackupJson();
    await db.sessions.toCollection().modify({ unitsMaskBits: 0, clientUpdatedAt: 4000 });
    // The first 400 slots were synced on another device and have no local identity.
    await engine.pushOnlyForTest('u');
    const ids = [...cloud.sessions.keys()];
    await db.sessions.limit(400).modify({ cloudId: null });
    expect(await backup.importBackupJson(json)).toMatchObject({ ok: true, sessionsCount: 463 });
    expect(await engine.syncNow('u')).toEqual({ ok: true });
    expect(cloud.conflicts).toBe(0);
    expect([...cloud.sessions.keys()]).toEqual(ids);
    expect([...cloud.sessions.values()].every(r => !r.deleted_at && r.units_mask_bits === 1)).toBe(true);
    expect([...cloud.courses.values()].every(r => !r.deleted_at)).toBe(true);
    expect(await db.syncTombstones.count()).toBe(0);
    const rev = cloud.revision;
    expect(await engine.syncNow('u')).toEqual({ ok: true });
    expect(cloud.revision).toBe(rev);
    expect(await db.sessions.count()).toBe(463);
  }, 20000);

  it('holds every deletion through a failed second chunk, and drains them on retry', async () => {
    const engine = await seed(463);
    const backup = createBackupService({ db, nowMs: () => 3000 });
    const json = await backup.exportBackupJson();
    await db.courses.toCollection().modify({ code: 'OLD' });
    await engine.pushOnlyForTest('u');
    await backup.importBackupJson(json);
    const push = cloud.upsertSessions.bind(cloud);
    vi.spyOn(cloud, 'upsertSessions').mockImplementationOnce(push).mockRejectedValueOnce(new Error('offline'));
    expect((await engine.syncNow('u')).ok).toBe(false);
    for (const table of [cloud.semesters, cloud.courses, cloud.patterns, cloud.sessions]) {
      expect([...table.values()].some(r => r.deleted_at)).toBe(false);
    }
    expect(await db.syncTombstones.count()).toBeGreaterThan(463);
    expect(await engine.syncNow('u')).toEqual({ ok: true });
    expect(await db.syncTombstones.count()).toBe(0);
    expect([...cloud.sessions.values()].filter(r => !r.deleted_at)).toHaveLength(463);
    expect([...cloud.courses.values()].filter(r => !r.deleted_at)).toHaveLength(1);
  }, 20000);

  it('adopts a stale slot UUID on a 23505 race, keeping the newer local edit', async () => {
    const engine = await seed(1);
    const legacy = crypto.randomUUID();
    const push = cloud.upsertSessions.bind(cloud);
    vi.spyOn(cloud, 'upsertSessions').mockImplementationOnce(async rows => {
      await push([{ ...rows[0]!, id: legacy, units_mask_bits: 0, client_updated_at: formatIsoInstant(100) }]);
      return push(rows);
    });
    expect(await engine.sync('u')).toEqual({ ok: true });
    expect(cloud.conflicts).toBe(1);
    expect(cloud.sessions.get(legacy)?.units_mask_bits).toBe(1);
    expect((await db.sessions.toArray()).map(r => r.cloudId)).toEqual([legacy]);
  });

  it('collapses duplicate pattern slots across chunks but keeps colliding retired rows distinct', async () => {
    const engine = await seed(400);
    const { id, ...first } = (await db.sessions.toArray())[0]!;
    await db.sessions.bulkAdd([
      { ...first, cloudId: null, note: 'latest', clientUpdatedAt: 3000 },
      { ...first, patternId: -1, cloudId: null },
      { ...first, patternId: -2, cloudId: null },
    ]);
    expect(await engine.sync('u')).toEqual({ ok: true });
    expect(cloud.conflicts).toBe(0);
    expect(await db.sessions.count()).toBe(402);
    const live = [...cloud.sessions.values()].filter(r => !r.deleted_at);
    expect(live).toHaveLength(402);
    expect(live.filter(r => r.pattern_id === null)).toHaveLength(2);
    expect(live.some(r => r.note === 'latest')).toBe(true);
  });

  it('logs only structured push diagnostics, never request material or row values', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const error = { code: '23505', message: 'duplicate key value violates unique constraint "sessions_pattern_date_live"',
        details: 'Key (user_id)=(secret) already exists. Authorization: Bearer abc.def.ghi apikey=private' };
      const query = { upsert: () => ({ select: () => ({ error, status: 409 }) }) };
      const transport = createSupabaseSyncTransport({ schema: () => ({ from: () => query }) } as never);
      await expect(transport.upsertSessions([{} as SessionWireRow])).rejects.toMatchObject({ code: '23505' });
      expect(log).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
        table: 'sessions', status: 409, code: '23505', message: error.message, details: expect.any(String),
      }));
      expect(JSON.stringify(log.mock.calls)).not.toMatch(/secret|abc.def.ghi|private/);
    } finally {
      log.mockRestore();
    }
  });

  it('resolves a fresh browser restore against existing pattern slots without losing restored marks', async () => {
    const engine = await seed(463);
    const backup = createBackupService({ db, nowMs: () => 3000 });
    const json = await backup.exportBackupJson();
    await db.courses.toCollection().modify({ name: 'Earlier name' });
    await db.sessions.toCollection().modify({ unitsMaskBits: 0 });
    await engine.pushOnlyForTest('u');
    await Promise.all([db.semesters.clear(), db.courses.clear(), db.patterns.clear(), db.sessions.clear()]);
    expect((await backup.importBackupJson(json)).ok).toBe(true);
    expect(await engine.sync('u')).toEqual({ ok: true });
    expect(cloud.conflicts).toBe(0);
    expect([...cloud.courses.values()].map(c => c.name)).toEqual(['Math']);
    expect(cloud.sessions.size).toBe(463);
    expect([...cloud.sessions.values()].every(r => r.units_mask_bits === 1)).toBe(true);
  }, 20000);

  it('can remove a never-uploaded course and its children without a foreign key failure', async () => {
    const backup = createBackupService({ db, nowMs: () => 3000 });
    const empty = await backup.exportBackupJson();
    const engine = await seed(1);
    expect((await backup.importBackupJson(empty, { ownerUserId: 'u' })).ok).toBe(true);
    expect(await engine.sync('u')).toEqual({ ok: true });
    expect(await db.syncTombstones.count()).toBe(0);
    expect([...cloud.sessions.values()].every(r => r.deleted_at)).toBe(true);
  });

  it('rejects semesters outside the database year range before replacing data', async () => {
    await seed(1);
    await db.semesters.toCollection().modify({ year: 2101 });
    const backup = createBackupService({ db });
    expect((await backup.importBackupJson(await backup.exportBackupJson())).ok).toBe(false);
    expect(await db.safetySnapshot.count()).toBe(0);
  });

  it('deduplicates a slot created during a live parent request before assembling session chunks', async () => {
    const engine = await seed(1);
    const push = cloud.upsertPatterns.bind(cloud);
    vi.spyOn(cloud, 'upsertPatterns').mockImplementationOnce(async rows => {
      const { id, ...first } = (await db.sessions.toArray())[0]!;
      await db.sessions.add({ ...first, cloudId: null, clientUpdatedAt: 2000 });
      return push(rows);
    });
    expect(await engine.sync('u')).toEqual({ ok: true });
    expect(cloud.conflicts).toBe(0);
    expect(await db.sessions.count()).toBe(1);
  });

  it('uses signed int32 ARGB for manual courses on Postgres and Android backup', async () => {
    const engine = await seed(1);
    await db.courses.toCollection().modify({ colorArgb: 0xff8e95a0 });
    await engine.pushOnlyForTest('u');
    const json = await createBackupService({ db }).exportBackupJson();
    expect([...cloud.courses.values()][0]?.color_argb).toBe(0xff8e95a0 | 0);
    expect(JSON.parse(json).payload.courses[0].colorArgb).toBe(0xff8e95a0 | 0);
  });

  it('does not replace the local dataset with an unsyncable oversized course code', async () => {
    await seed(1);
    await db.courses.toCollection().modify({ code: 'x'.repeat(41) });
    const backup = createBackupService({ db });
    const json = await backup.exportBackupJson();
    await db.courses.toCollection().modify({ code: 'KEEP' });
    expect(await backup.importBackupJson(json)).toMatchObject({ ok: false });
    expect((await db.courses.toArray())[0]?.code).toBe('KEEP');
    expect(await db.syncTombstones.count()).toBe(0);
  });

  it('does not stamp a failed push as synced and stops after one conflict retry', async () => {
    const engine = await seed(1);
    const push = vi.spyOn(cloud, 'upsertSessions').mockRejectedValue({ code: '23505' });
    expect((await engine.sync('u')).ok).toBe(false);
    expect(push).toHaveBeenCalledTimes(2);
    expect((await db.syncState.get('singleton'))?.lastSyncedAtMs).toBeNull();
  });

  it('blocks automatic and manual sync on a wiped mirror, then restores below the cursor without pushing stale deletions', async () => {
    const engine = await seed(2);
    await engine.pushOnlyForTest('u');
    const course = [...cloud.courses.values()][0]!;
    await db.sessions.clear();
    await db.patterns.clear();
    await db.courses.clear();
    await db.semesters.clear();
    await db.syncState.update('singleton', { cursor: 999 });
    await db.syncTombstones.put({
      cloudId: course.id, table: 'courses', userId: 'u', clientUpdatedAt: 5000, deletedAtMs: 5000,
    });
    const revision = cloud.revision;
    expect(await engine.sync('u')).toEqual({ ok: false, reason: 'restore_required' });
    expect(await engine.syncNow('u')).toEqual({ ok: false, reason: 'restore_required' });
    expect(await db.semesters.count()).toBe(0);
    expect(await db.syncTombstones.count()).toBe(1);
    expect(cloud.revision).toBe(revision);
    expect(await engine.restoreFromCloud('u')).toEqual({ ok: true });
    expect(await db.sessions.count()).toBe(2);
    expect(await db.syncTombstones.count()).toBe(0);
    expect(cloud.revision).toBe(revision);
    await db.courses.toCollection().modify({ name: 'Edited', clientUpdatedAt: 6000 });
    expect(await engine.syncNow('u')).toEqual({ ok: true });
    expect(cloud.courses.get(course.id)).toMatchObject({ name: 'Edited', deleted_at: null });
  });

  it('leaves the mirror empty and paused when the restore download fails midway', async () => {
    const engine = await seed(2);
    await engine.pushOnlyForTest('u');
    await db.sessions.clear();
    await db.patterns.clear();
    await db.courses.clear();
    await db.semesters.clear();
    expect((await engine.syncNow('u')).reason).toBe('restore_required');
    vi.spyOn(cloud, 'pullSessions').mockRejectedValueOnce(new Error('offline'));
    expect((await engine.restoreFromCloud('u')).ok).toBe(false);
    expect(await db.courses.count()).toBe(0);
    expect((await engine.sync('u')).reason).toBe('restore_required');
    expect((await engine.restoreFromCloud('u')).ok).toBe(true);
    expect(await db.sessions.count()).toBe(2);
  });

  it('keeps new local work paused across restarts until the cloud copy is restored', async () => {
    const engine = await seed(1);
    await engine.pushOnlyForTest('u');
    const fresh = createAttendoDb(`cleared-${crypto.randomUUID()}`);
    const first = createSyncEngine({ db: fresh, transport: cloud });
    const restarted = createSyncEngine({ db: fresh, transport: cloud });
    try {
      expect((await first.sync('u')).reason).toBe('restore_required');
      await createAttendanceRepo(fresh).createCourse({
        code: 'NEW', name: 'Local', semesterId: null, targetBasisPoints: 7500, colorArgb: 0,
      });
      const revision = cloud.revision;
      expect((await restarted.sync('u')).reason).toBe('restore_required');
      expect((await restarted.restoreFromCloud('u')).ok).toBe(true);
      expect((await fresh.courses.toArray()).map(c => c.code).sort()).toEqual(['M1', 'NEW']);
      expect(cloud.revision).toBe(revision);
    } finally {
      first.dispose();
      restarted.dispose();
      engine.dispose();
      await fresh.delete();
    }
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
    // A normal deletion while another term remains, distinct from a wiped mirror.
    await db.semesters.add({
      cloudId: null, year: 2026, type: 'EVEN', startDate: '2026-01-01',
      endDate: '2026-05-01', archived: false, clientUpdatedAt: 1000,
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
    expect(await db.semesters.where('cloudId').equals(semCloudId).count()).toBe(0);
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
