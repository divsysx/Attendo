import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AcademicCalendar } from '../core';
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

  const oldTerm = { year: 2025, type: 'ODD' as const, startDate: '2025-08-01', endDate: '2025-12-15' };
  const newTerm = { year: 2026, type: 'EVEN' as const, startDate: '2026-01-05', endDate: '2026-05-15' };
  const course = (semesterId: number | null, code: string) => repo.createCourse({
    semesterId, code, name: code, targetBasisPoints: 7500, colorArgb: 0,
  });
  const slot = { startHour: 9, kind: 'LECTURE' as const, room: 'R1' };
  const extra = (courseId: number, date: string) =>
    repo.createAdhocSession({ courseId, date, ...slot, unitsPlanned: 1 });

  it('restricts generation to the active term even with a wider calendar and explicit course IDs', async () => {
    const old = await course(await repo.createSemester(oldTerm), 'OLD');
    const current = await course(await repo.createSemester(newTerm), 'NEW');
    const orphan = await course(null, 'LEGACY');
    for (const courseId of [old, current, orphan]) {
      await db.patterns.add({ courseId, ...slot, units: 1, dayOfWeek: 'MONDAY',
        effectiveFrom: oldTerm.startDate, effectiveTo: null, cloudId: null, clientUpdatedAt: 1 });
    }
    const calendar = new AcademicCalendar({ termStart: '2025-12-29', termEnd: '2026-01-05' });
    const generate = () => repo.materializeScheduledSessions('2026-01-05', calendar, new Set([old, current, orphan]));
    await Promise.all([generate(), generate()]);
    const sessions = await db.sessions.toArray();
    expect(sessions.map(s => [s.courseId, s.date])).toEqual([[current, '2026-01-05'], [orphan, '2026-01-05']]);
  });

  it('rolls over atomically, binds orphans to their original term and prunes only invalid drafts', async () => {
    const term = await repo.createSemester(oldTerm);
    const old = await course(term, 'OLD');
    const orphan = await course(null, 'LEGACY');
    const marked = await extra(old, '2025-08-04');
    await repo.approveSession(marked);
    const cancelled = await extra(old, '2025-08-05');
    await repo.cancelSession(cancelled, 'HOLIDAY');
    const draft = await extra(old, '2025-08-06');
    await db.courses.update(old, { cloudId: 'old-course' });
    await db.sessions.update(draft, { cloudId: 'old-draft', date: newTerm.startDate });
    const before = await db.sessions.bulkGet([marked, cancelled]);
    const next = await repo.rollOver(term, newTerm, 42);
    expect((await db.settings.get('singleton'))?.activeSemesterId).toBe(next);
    expect(await db.courses.get(orphan)).toMatchObject({ semesterId: term, archived: true });
    expect(await db.sessions.get(draft)).toBeUndefined();
    expect(await db.syncTombstones.get('old-draft')).toMatchObject({ table: 'sessions', parentCloudId: 'old-course' });
    await repo.markSessionAbsent(marked);
    await repo.reopenSession(cancelled);
    await repo.deleteSession(marked);
    expect(await db.sessions.bulkGet([marked, cancelled])).toEqual(before);
  });

  it('rechecks course, semester and date inside each edit, including stale undo and reschedule', async () => {
    const term = await repo.createSemester(newTerm);
    const id = await course(term, 'CURRENT');
    const draft = await extra(id, newTerm.startDate);
    await expect(extra(id, '2026-05-16')).rejects.toThrow();
    await expect(repo.rescheduleSession(draft, '2026-01-04', 10, null)).rejects.toThrow();
    await db.courses.update(id, { archived: true });
    await repo.approveSession(draft);
    await repo.markSessionAbsent(draft);
    await repo.cancelSession(draft, 'HOLIDAY');
    await repo.resizeSession(draft, 2);
    expect(await db.sessions.get(draft)).toMatchObject({ status: 'SCHEDULED', unitsPlanned: 1 });
    await expect(extra(id, newTerm.startDate)).rejects.toThrow();
    await expect(repo.createPattern({ courseId: id, ...slot, units: 1, dayOfWeek: 'MONDAY',
      effectiveFrom: newTerm.startDate })).rejects.toThrow();
    expect(await db.sessions.count()).toBe(1);
  });

  it('removes duplicate stored drafts for a marked slot, preserving real same-day extras', async () => {
    const id = await course(await repo.createSemester(newTerm), 'NEW');
    const patternId = await repo.createPattern({ courseId: id, ...slot, dayOfWeek: 'MONDAY', units: 1,
      effectiveFrom: newTerm.startDate });
    await repo.materializeScheduledSessions(newTerm.startDate, new AcademicCalendar({
      termStart: newTerm.startDate, termEnd: newTerm.endDate,
    }));
    const { id: marked, ...draft } = (await db.sessions.where('patternId').equals(patternId).first())!;
    await repo.approveSession(marked!, 0);
    await db.sessions.add(draft);
    const adhoc = await extra(id, newTerm.startDate);
    await repo.maintainAttendance();
    expect((await db.sessions.toArray()).map(s => s.id)).toEqual([marked, adhoc]);
  });

  it('honors an explicit active selection and never falls back to an archived term', async () => {
    const first = await repo.createSemester(oldTerm);
    const id = await course(first, 'SELECTED');
    const next = await repo.rollOver(first, newTerm);
    await db.semesters.update(first, { archived: false });
    await db.courses.update(id, { archived: false });
    await db.settings.update('singleton', { activeSemesterId: first });
    expect(await extra(id, oldTerm.startDate)).toBeGreaterThan(0);
    await db.semesters.update(first, { archived: true });
    await db.semesters.update(next, { archived: true });
    await expect(extra(id, oldTerm.startDate)).rejects.toThrow();
    await repo.maintainAttendance();
    expect(await db.sessions.count()).toBe(0);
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
