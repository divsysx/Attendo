import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AcademicCalendar, BackupCodec, RoomBooking, Semester, TimetableBundleCodec, TimetableMigration } from '../core';
import { createAttendoDb, type AttendoDb } from './db';
import { createTimetableStore } from './timetableStore';
import { createBackupService } from './backupService';

const LATEST_BUNDLE_RAW = readFileSync(
  resolve(process.cwd(), '../timetables/latest.json'),
  'utf8',
);

describe('TimetableStore (ETag, H5/H6/H7, downgrade, fresh-install)', () => {
  let db: AttendoDb;

  beforeEach(async () => {
    db = createAttendoDb(`attendo-tt-test-${crypto.randomUUID()}`);
    await db.open();
  });

  afterEach(async () => {
    await db.delete();
  });

  it('replaces a cached odd term with the bundled even term before evaluating rollover', async () => {
    const rawJson = readFileSync(resolve(process.cwd(), '../fixtures/timetables/2026-odd-r1.json'), 'utf8');
    await db.timetableCache.put({ id: 'latest', rawJson, etag: 'odd', sequence: 1, fetchedAtMs: Date.now() });
    const store = createTimetableStore({ db, remoteUrl: '/remote',
      fetcher: async () => new Response(LATEST_BUNDLE_RAW) });
    expect((await store.load())?.termHint).toMatchObject({
      year: 2027, type: 'EVEN', startDate: '2027-01-01', endDate: '2027-04-30',
    });
  });

  it('uses the verified latest.json term hint when a notice creates the first settings row', async () => {
    const store = createTimetableStore({ db, remoteUrl: 'https://example.org/latest.json',
      fetcher: async () => new Response(LATEST_BUNDLE_RAW) });
    const hint = (await store.load())!.termHint!;
    await store.dismissMigrationNotice('first');
    expect(await db.settings.get('singleton')).toMatchObject({
      termStart: hint.startDate, termEnd: hint.endDate,
    });
  });

  it('remembers when an existing weekday course first moved to Saturday across reloads', async () => {
    const verified = await TimetableBundleCodec.decodeAndVerify(LATEST_BUNDLE_RAW);
    if (!verified.valid) throw new Error(verified.reason);
    const section = '2nd Yr ECE-A';
    const edit = { sequence: 3, effectiveFrom: '2027-04-05', introduced: new Set<string>(), renames: {} };
    const next = { ...verified.bundle, sequence: 3, migrations: [edit], bookings: [
      new RoomBooking({ section, dayOfWeek: 'SATURDAY', startHour: 8, units: 2, subject: 'SNKT', room: null }),
    ] };
    const open = () => createTimetableStore({ db, remoteUrl: 'https://example.org/latest.json',
      fetcher: async () => new Response(LATEST_BUNDLE_RAW) });
    const store = open();
    await store.load();
    const decode = vi.spyOn(TimetableBundleCodec, 'decodeAndVerify').mockResolvedValue({ valid: true, bundle: next });
    try {
      expect((await store.refreshIfDue(true)).kind).toBe('updated');
      for (const bundle of [store.getCurrent(), await open().load()]) {
        const cal = TimetableMigration.calendarForSection(AcademicCalendar.DEFAULT_2026_27, section, bundle);
        expect(cal.isTeachingDay('2027-04-03')).toBe(false);
        expect(cal.isTeachingDay('2027-04-10')).toBe(true);
      }
    } finally {
      decode.mockRestore();
    }
  });

  it('revalidates on each page load and coalesces only rapid checks within one page', async () => {
    let now = 0;
    const requests: RequestInit[] = [];
    const open = () => createTimetableStore({
      db, remoteUrl: '/remote', nowMs: () => now,
      fetcher: async (url, init = {}) => {
        if (url !== '/remote') return new Response(LATEST_BUNDLE_RAW);
        requests.push(init);
        if (new Headers(init.headers).get('If-None-Match') === '"v2"') {
          return new Response(null, { status: 304 });
        }
        return new Response(LATEST_BUNDLE_RAW, { headers: { ETag: '"v2"' } });
      },
    });
    const first = open();
    expect((await first.load())?.sequence).toBe(2);
    expect((await first.refreshIfDue()).kind).toBe('up_to_date');
    const reopened = open();
    const verified = await reopened.load();
    expect((await reopened.refreshIfDue()).kind).toBe('not_modified');
    expect(reopened.getCurrent()).toBe(verified);
    now += 1_000;
    expect((await reopened.refreshIfDue()).kind).toBe('rate_limited');
    expect(requests).toHaveLength(2);
    expect((await reopened.refreshIfDue(true)).kind).toBe('not_modified');
    now += 5_000;
    await Promise.all([reopened.refreshIfDue(), reopened.refreshIfDue()]);
    expect(requests).toHaveLength(4);
    for (const request of requests) expect(request.cache).toBe('no-cache');
  });

  it('uses one verified download for the shared fallback and remote URL on first visit', async () => {
    const requests: RequestInit[] = [];
    const open = () => createTimetableStore({
      db, remoteUrl: '/timetables/latest.json',
      fetcher: async (_, init = {}) => {
        requests.push(init);
        return new Response(LATEST_BUNDLE_RAW, { headers: { ETag: '"v2"' } });
      },
    });
    const first = open();
    expect((await first.load())?.sequence).toBe(2);
    await first.refreshIfDue(false);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.cache).toBe('no-cache');
    const next = open();
    await next.load();
    await next.refreshIfDue(false);
    expect(requests).toHaveLength(2);
    expect(new Headers(requests[1]?.headers).get('If-None-Match')).toBe('"v2"');
  });

  it('retains the verified timetable offline and guards rapid retries after failure', async () => {
    await db.timetableCache.put({
      id: 'latest', rawJson: LATEST_BUNDLE_RAW, etag: '"v2"', sequence: 2, fetchedAtMs: Date.now(),
    });
    const fetcher = vi.fn().mockRejectedValue(new Error('offline'));
    const store = createTimetableStore({ db, remoteUrl: '/remote', fetcher });
    const verified = await store.load();
    expect((await store.refreshIfDue()).kind).toBe('failed');
    expect((await store.refreshIfDue()).kind).toBe('rate_limited');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(store.getCurrent()).toBe(verified);
    expect((await db.timetableCache.get('latest'))?.rawJson).toBe(LATEST_BUNDLE_RAW);
  });

  it('H5: clears stale ETag if cache is corrupt and falls back cleanly', async () => {
    await db.timetableCache.put({
      id: 'latest',
      rawJson: '{corrupt-not-signed',
      etag: '"stale-etag"',
      sequence: 99,
      fetchedAtMs: 1000,
    });

    const seenHeaders: Array<Record<string, string> | undefined> = [];
    const fetchMock = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      seenHeaders.push(init?.headers as Record<string, string> | undefined);
      return new Response(LATEST_BUNDLE_RAW, {
        status: 200,
        headers: { ETag: '"fresh-etag"' },
      });
    });

    const store = createTimetableStore({
      db,
      remoteUrl: 'https://cdn.example.com/timetables/latest.json',
      fetcher: fetchMock as unknown as typeof fetch,
      nowMs: () => 1_700_000_000_000,
    });

    const loaded = await store.load();
    expect(loaded).not.toBeNull();
    // Corrupt cache was cleared, so refresh does NOT send the stale ETag
    await store.refreshIfDue(true);
    const remoteCallHeaders = seenHeaders[seenHeaders.length - 1];
    expect(remoteCallHeaders?.['If-None-Match']).toBeUndefined();
  });

  it('H6, C8, H7: filters effectiveForSemester, distinguishes fresh install vs rollover, and runs pullBeforeMigration', async () => {
    const verified = await TimetableBundleCodec.decodeAndVerify(LATEST_BUNDLE_RAW);
    expect(verified.valid).toBe(true);
    if (!verified.valid) return;
    const hint = verified.bundle.termHint!;
    expect(hint).not.toBeNull();

    const store = createTimetableStore({
      db,
      remoteUrl: 'https://cdn.example.com/timetables/latest.json',
      fetcher: (async () => new Response(LATEST_BUNDLE_RAW, { status: 200 })) as unknown as typeof fetch,
    });
    await store.load();

    // H6: matching term returns bundle; mismatched term returns null
    const matchingSem = new Semester({
      id: 1,
      year: hint.year,
      type: hint.type,
      startDate: hint.startDate,
      endDate: hint.endDate,
      archived: false,
    });
    const wrongSem = new Semester({
      id: 2,
      year: 2026,
      type: 'ODD',
      startDate: '2026-07-28',
      endDate: '2026-11-20',
      archived: true,
    });
    expect(store.effectiveForSemester(matchingSem)).not.toBeNull();
    expect(store.effectiveForSemester(wrongSem)).toBeNull();

    // C8: fresh install (no tracked data) -> silent adoption (null rollover prompt)
    const freshPrompt = await store.evaluateRollover(wrongSem);
    expect(freshPrompt).toBeNull();

    // With tracked course data + newer bundle -> rollover prompt surfaces
    await db.courses.add({
      cloudId: null,
      semesterId: 2,
      name: 'Math',
      code: 'MA101',
      targetBasisPoints: 7500,
      colorArgb: 0,
      archived: false,
      clientUpdatedAt: 1000,
    });
    const rolloverPrompt = await store.evaluateRollover(wrongSem);
    expect(rolloverPrompt).not.toBeNull();

    // H7: pullBeforeMigration runs before applying migrations & notice dismisses once
    const pullBefore = vi.fn().mockResolvedValue(undefined);
    const migResult = await store.applyMigrationsIfNeeded({
      section: '2nd Yr CSE-A',
      pullBeforeMigration: pullBefore,
    });
    expect(pullBefore).toHaveBeenCalledTimes(1);
    expect(migResult.appliedToSequence).toBe(verified.bundle.sequence);
    await store.dismissMigrationNotice('seq-notice-1');
    expect(await store.isMigrationNoticeDismissed('seq-notice-1')).toBe(true);
  });
});

describe('BackupService (v1/v2 import/export, SafetySnapshot undo, tombstones, CSV)', () => {
  let db: AttendoDb;

  beforeEach(async () => {
    db = createAttendoDb(`attendo-backup-test-${crypto.randomUUID()}`);
    await db.open();
  });

  afterEach(async () => {
    await db.delete();
  });

  it('keeps historical marks but discards archived drafts and broken joins across backup and CSV', async () => {
    const sem = await db.semesters.add({ cloudId: null, year: 2025, type: 'ODD', archived: true,
      startDate: '2025-08-01', endDate: '2025-12-01', clientUpdatedAt: 1 });
    const id = await db.courses.add({ semesterId: sem!, code: 'PAST', name: 'Archived course',
      colorArgb: 0, targetBasisPoints: 7500, archived: true, clientUpdatedAt: 1, cloudId: null });
    const row = { courseId: id!, cloudId: null, patternId: null, date: '2025-09-01', startHour: 9,
      unitsPlanned: 1, unitsMaskBits: 1, status: 'HELD' as const, kind: 'LECTURE' as const,
      cancellationReason: null, approvedAt: null, lastEditedAt: null, room: null, note: null,
      movedFromSessionId: null, movedToSessionId: null, clientUpdatedAt: 1 };
    const backup = createBackupService({ db });
    await db.sessions.bulkAdd([row, { ...row, status: 'SCHEDULED' }]);
    const imported = await backup.exportBackupJson();
    await db.sessions.add({ ...row, courseId: 999, note: 'detached' });
    const exported = await backup.exportBackupJson();
    expect((await BackupCodec.decode(exported)).ok).toBe(true);
    expect(exported).not.toContain('detached');
    expect(await backup.exportCsv({ semesterId: 999 })).not.toContain('PAST');
    expect((await backup.importBackupJson(imported)).ok).toBe(true);
    expect((await db.sessions.toArray()).map(r => r.status)).toEqual(['HELD']);
    expect(await backup.exportCsv()).toContain('PAST');
  });

  it('exports v2 JSON, tombstones replaced cloud rows on import, bumps merge timestamp, wakes sync, and supports single-step SafetySnapshot undo', async () => {
    const syncWake = vi.fn();
    // Seed existing synced semester & course
    const oldSemId = (await db.semesters.add({
      cloudId: 'old-sem-cloud-id',
      year: 2026,
      type: 'ODD',
      startDate: '2026-07-28',
      endDate: '2026-12-01',
      archived: false,
      clientUpdatedAt: 1000,
    })) as number;
    await db.courses.add({
      cloudId: 'old-course-cloud-id',
      semesterId: oldSemId,
      name: 'Old Course',
      code: 'OLD101',
      targetBasisPoints: 7500,
      colorArgb: 0,
      archived: false,
      clientUpdatedAt: 1000,
    });
    await db.settings.put({
      id: 'singleton',
      overallTargetBp: 7500,
      defaultTargetBp: 7500,
      termStart: '2026-07-28',
      termEnd: '2026-12-01',
      holidays: [],
      workingSaturdays: [],
      section: '2nd Yr CSE-A',
      batch: 'A1',
      displayName: null,
      attendanceBasis: 'UNIVERSITY',
      joinedOn: null,
      clientUpdatedAt: 1000,
      activeSemesterId: oldSemId,
    });

    const svc = createBackupService({
      db,
      nowMs: () => 5000,
      onSyncWake: syncWake,
    });

    const exportedJson = await svc.exportBackupJson();
    expect(exportedJson).toContain('"OLD101"');

    // Modify local data, then import the exported backup -> old cloud rows tombstoned, SafetySnapshot saved
    await db.courses.add({
      cloudId: 'extra-cloud-id',
      semesterId: oldSemId,
      name: 'Extra',
      code: 'EXT999',
      targetBasisPoints: 7500,
      colorArgb: 0,
      archived: false,
      clientUpdatedAt: 2000,
    });

    const imported = await svc.importBackupJson(exportedJson, {
      ownerUserId: 'user-1',
      maxKnownRemoteMs: 8000,
    });
    expect(imported.ok).toBe(true);
    expect(syncWake).toHaveBeenCalledTimes(1);

    // Replaced cloud rows were tombstoned
    expect(await db.syncTombstones.get('extra-cloud-id')).toBeDefined();
    // Newly imported rows bumped strictly past maxKnownRemoteMs (8000 -> >= 8001)
    const coursesAfter = await db.courses.toArray();
    expect(coursesAfter).toHaveLength(1);
    expect(coursesAfter[0]?.code).toBe('OLD101');
    expect(coursesAfter[0]?.clientUpdatedAt).toBeGreaterThan(8000);

    // Single-step SafetySnapshot undo restores pre-import state (both OLD101 and EXT999)
    const undone = await svc.undoLastRestore('user-1');
    expect(undone).toBe(true);
    const restoredCourses = await db.courses.toArray();
    expect(restoredCourses.map((c) => c.code).sort()).toEqual(['EXT999', 'OLD101']);
  });

  it('exports UTF-8 BOM CSV with formula neutralization and semester scoping', async () => {
    const sem1 = (await db.semesters.add({
      cloudId: null,
      year: 2026,
      type: 'ODD',
      startDate: '2026-07-28',
      endDate: '2026-12-01',
      archived: false,
      clientUpdatedAt: 1000,
    })) as number;
    const c1 = (await db.courses.add({
      cloudId: null,
      semesterId: sem1,
      name: '=HYPERLINK("evil")',
      code: 'CS101',
      targetBasisPoints: 7500,
      colorArgb: 0,
      archived: false,
      clientUpdatedAt: 1000,
    })) as number;
    await db.sessions.add({
      cloudId: null,
      courseId: c1,
      patternId: null,
      date: '2026-08-03',
      startHour: 9,
      unitsPlanned: 1,
      unitsMaskBits: 1,
      status: 'HELD',
      cancellationReason: null,
      kind: 'LECTURE',
      room: 'LH-1',
      note: null,
      approvedAt: '2026-08-03T05:00:00Z',
      lastEditedAt: '2026-08-03T05:00:00Z',
      movedToSessionId: null,
      movedFromSessionId: null,
      clientUpdatedAt: 1000,
    });

    const svc = createBackupService({ db, nowMs: () => 5000 });
    const fullCsv = await svc.exportCsv();
    expect(fullCsv.startsWith('\uFEFF')).toBe(true);
    expect(fullCsv).toContain("'=HYPERLINK");

    const scopedCsv = await svc.exportCsv({ semesterId: sem1 });
    expect(scopedCsv.startsWith('\uFEFF')).toBe(true);
    expect(scopedCsv).toContain('CS101');
  });

  it('undoLastRestore calls beforeReplace/afterReplace, consumes safetySnapshot, and wakes sync', async () => {
    const syncWake = vi.fn();
    const order: string[] = [];
    const semId = (await db.semesters.add({
      cloudId: null,
      year: 2026,
      type: 'ODD',
      startDate: '2026-07-28',
      endDate: '2026-12-01',
      archived: false,
      clientUpdatedAt: 1000,
    })) as number;
    await db.courses.add({
      cloudId: null,
      semesterId: semId,
      name: 'Before Restore',
      code: 'ORIG1',
      targetBasisPoints: 7500,
      colorArgb: 0,
      archived: false,
      clientUpdatedAt: 1000,
    });

    const svc = createBackupService({ db, nowMs: () => 5000, onSyncWake: syncWake });
    const origJson = await svc.exportBackupJson();
    await db.courses.clear();
    await db.courses.add({
      cloudId: null,
      semesterId: semId,
      name: 'Current Course',
      code: 'CURR1',
      targetBasisPoints: 7500,
      colorArgb: 0,
      archived: false,
      clientUpdatedAt: 2000,
    });
    await svc.importBackupJson(origJson, { ownerUserId: 'u1' });
    expect(await db.safetySnapshot.count()).toBe(1);
    syncWake.mockClear();

    const ok = await svc.undoLastRestore('u1', {
      beforeReplace: async () => {
        order.push('before');
      },
      afterReplace: () => {
        order.push('after');
      },
    });
    expect(ok).toBe(true);
    expect(order).toEqual(['before', 'after']);
    expect(await db.safetySnapshot.count()).toBe(0);
    expect(syncWake).toHaveBeenCalledTimes(1);
    expect((await db.courses.toArray()).map((c) => c.code)).toEqual(['CURR1']);
  });
});
