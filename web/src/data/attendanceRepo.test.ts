import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAttendoDb, type AttendoDb } from './db';
import { createAttendanceRepo, type AttendanceRepo } from './attendanceRepo';

describe('AttendanceRepo (Dexie + domain invariants)', () => {
  let db: AttendoDb;
  let repo: AttendanceRepo;
  let syncWake: ReturnType<typeof vi.fn>;
  let clockMs: number;

  beforeEach(async () => {
    clockMs = 1_700_000_000_000;
    syncWake = vi.fn();
    db = createAttendoDb(`attendo-repo-test-${crypto.randomUUID()}`);
    await db.open();
    repo = createAttendanceRepo(db, {
      nowMs: () => clockMs,
      onSyncWake: syncWake,
      debounceMs: 40,
    });
  });

  afterEach(async () => {
    repo.dispose();
    await db.delete();
  });

  it('enforces strictly monotonic nextWriteMillis even when wall clock jumps backward', async () => {
    const t1 = await repo.nextWriteMillis();
    clockMs -= 50_000; // simulate NTP backward jump
    const t2 = await repo.nextWriteMillis();
    const t3 = await repo.nextWriteMillis();
    expect(t2).toBe(t1 + 1);
    expect(t3).toBe(t2 + 1);
  });

  it('clamps UnitMask on resize and clears OTHER cancel note on status transition', async () => {
    const semId = await repo.createSemester({
      year: 2026,
      type: 'ODD',
      startDate: '2026-07-28',
      endDate: '2026-12-01',
    });
    const courseId = await repo.createCourse({
      semesterId: semId,
      name: 'Algorithms',
      code: 'CS301',
      targetBasisPoints: 7500,
      colorArgb: 0xff3b82f6,
    });
    const sessionId = await repo.createAdhocSession({
      courseId,
      date: '2026-08-03',
      startHour: 10,
      unitsPlanned: 3,
      kind: 'PRACTICAL',
      room: 'Lab-1',
    });

    // Mark all 3 units attended (bits 0b111 = 7), then resize to 1 -> mask clamped to 0b001 = 1
    await repo.approveSession(sessionId, 0b111);
    await repo.resizeSession(sessionId, 1);
    const resized = await db.sessions.get(sessionId);
    expect(resized?.unitsPlanned).toBe(1);
    expect(resized?.unitsMaskBits).toBe(0b001);

    // Cancel with OTHER note, then cancel with FACULTY_CANCELLED -> OTHER note cleared
    await repo.cancelSession(sessionId, 'OTHER', 'Power outage');
    expect((await db.sessions.get(sessionId))?.note).toBe('Power outage');
    await repo.cancelSession(sessionId, 'FACULTY_CANCELLED', null);
    expect((await db.sessions.get(sessionId))?.note).toBeNull();
  });

  it('handles cycle-safe multi-hop reschedule, reopen, and deleteSession (C6)', async () => {
    const semId = await repo.createSemester({
      year: 2026,
      type: 'ODD',
      startDate: '2026-07-28',
      endDate: '2026-12-01',
    });
    const courseId = await repo.createCourse({
      semesterId: semId,
      name: 'OS',
      code: 'CS302',
      targetBasisPoints: 7500,
      colorArgb: 0xff10b981,
    });
    const s1 = await repo.createAdhocSession({
      courseId,
      date: '2026-08-03',
      startHour: 9,
      unitsPlanned: 1,
      kind: 'LECTURE',
      room: 'LH-1',
    });

    // Multi-hop reschedule: s1 -> s2 -> s3
    const s2 = await repo.rescheduleSession(s1, '2026-08-04', 11, 'LH-2');
    const s3 = await repo.rescheduleSession(s2, '2026-08-05', 14, 'LH-3');

    // Inject a corrupted cycle s3.movedToSessionId = s1 to prove cycle safety
    await db.sessions.update(s3, { movedToSessionId: s1 });

    // Reopening s1 must terminate cleanly, delete s2 & s3, and restore s1 to SCHEDULED
    await repo.reopenSession(s1);
    const s1After = await db.sessions.get(s1);
    expect(s1After?.status).toBe('SCHEDULED');
    expect(s1After?.movedToSessionId).toBeNull();
    expect(await db.sessions.get(s2)).toBeUndefined();
    expect(await db.sessions.get(s3)).toBeUndefined();

    // Deleting a synced session records a tombstone and unlinks counterparts
    await db.sessions.update(s1, { cloudId: 'cloud-sess-1' });
    await repo.deleteSession(s1, 'user-1');
    expect(await db.sessions.get(s1)).toBeUndefined();
    const tomb = await db.syncTombstones.get('cloud-sess-1');
    expect(tomb?.table).toBe('sessions');
    expect(tomb?.userId).toBe('user-1');
  });

  it('promotes clean placeholder semester (C1), dirty-stamps adoptOrphans, and debounces 1.5s sync wake', async () => {
    const placeholderId = await repo.createSemester({
      year: 2026,
      type: 'EVEN',
      startDate: '2026-01-05',
      endDate: '2026-05-15',
    });
    // Promote empty placeholder semester to ODD 2026 in-place (keeps ID, no duplicate)
    const promotedId = await repo.promoteOrCreateSemester({
      year: 2026,
      type: 'ODD',
      startDate: '2026-07-28',
      endDate: '2026-12-01',
    });
    expect(promotedId).toBe(placeholderId);
    expect(await db.semesters.count()).toBe(1);
    expect((await db.semesters.get(promotedId))?.type).toBe('ODD');

    // Orphan course adoption dirty-stamps clientUpdatedAt
    const orphanId = await db.courses.add({
      cloudId: 'c-orphan',
      semesterId: null,
      name: 'Networks',
      code: 'CS303',
      targetBasisPoints: 7500,
      colorArgb: 0,
      archived: false,
      clientUpdatedAt: 100,
    });
    const adopted = await repo.adoptOrphans(promotedId);
    expect(adopted).toBe(1);
    const updatedOrphan = await db.courses.get(orphanId);
    expect(updatedOrphan?.semesterId).toBe(promotedId);
    expect(updatedOrphan?.clientUpdatedAt).toBeGreaterThan(100);

    // Debounced sync wake: rapid writes coalesce into 1 wake after debounceMs
    expect(syncWake).not.toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 70));
    expect(syncWake).toHaveBeenCalledTimes(1);
  });
});
