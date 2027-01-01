import { describe, expect, it } from 'vitest';
import {
  AttendanceSyncPolicy,
  SyncTable,
  type LocalAttendanceOwner,
} from './attendanceSyncPolicy';
import {
  CommunityObservationStatus,
  CommunityObservationType,
  CommunityPollStatus,
  CommunityReportKind,
  reportPayloadFromJson,
  reportPayloadToJson,
  type CommunityObservation,
  type CommunityPoll,
  type ReportPayload,
} from '../community/communityModels';
import { CommunityRules } from '../community/communityRules';
import { OutboxPolicy } from '../community/outboxPolicy';
import { AtidCodec } from '../community/atidCodec';
import { epochMsFromIstLocal } from '../model/date';

describe('AttendanceSyncPolicy', () => {
  it('matches the pinned Android RFC-4122 UUIDv5 vector for cloudSessionId', () => {
    const id = AttendanceSyncPolicy.cloudSessionId(
      '6b1f0d3a-8c4e-4a2b-9f7d-1e5c2a8b40d1',
      '2026-09-19',
    );
    expect(id).toBe('dbf54237-bd05-599c-86b2-4f0a040c8250');
    // RFC-4122 version 5 nibble & variant bits
    expect(id[14]).toBe('5');
    expect(['8', '9', 'a', 'b']).toContain(id[19]);
  });

  it('derives deterministic retiredSessionCloudId under RETIRED_SESSION_NAMESPACE', () => {
    const a = AttendanceSyncPolicy.retiredSessionCloudId(
      'course-uuid-1',
      '2026-09-19',
      10,
      'LECTURE',
    );
    const b = AttendanceSyncPolicy.retiredSessionCloudId(
      'course-uuid-1',
      '2026-09-19',
      10,
      'LECTURE',
    );
    const nullHour = AttendanceSyncPolicy.retiredSessionCloudId(
      'course-uuid-1',
      '2026-09-19',
      null,
      'LECTURE',
    );
    expect(a).toBe(b);
    expect(a).not.toBe(nullHour);
    expect(a[14]).toBe('5');
    expect(['8', '9', 'a', 'b']).toContain(a[19]);
  });

  it('exposes exact sync constants and FK table order', () => {
    expect(AttendanceSyncPolicy.PULL_PAGE_SIZE).toBe(200);
    expect(AttendanceSyncPolicy.PUSH_CHUNK_SIZE).toBe(400);
    expect(AttendanceSyncPolicy.PULL_OVERLAP).toBe(100);
    expect([
      SyncTable.SEMESTERS,
      SyncTable.COURSES,
      SyncTable.PATTERNS,
      SyncTable.SESSIONS,
    ]).toEqual(['semesters', 'courses', 'patterns', 'sessions']);
    expect(AttendanceSyncPolicy.overlapStart(50)).toBe(0);
    expect(AttendanceSyncPolicy.overlapStart(250)).toBe(150);
    expect(AttendanceSyncPolicy.pullFloor(250, 'INCREMENTAL')).toBe(150);
    expect(AttendanceSyncPolicy.pullFloor(250, 'RECONCILE')).toBe(0);
  });

  it('resolves pushed timestamps (clamps future skew, ignores RETURN OLD)', () => {
    // Server clamped future-skewed sentAt down to returnedAt -> adopt returnedAt
    expect(AttendanceSyncPolicy.resolvedPushedTimestamp(10_000, 9_500)).toBe(9_500);
    // Server returned newer cloud winner via RETURN OLD -> keep sentAt
    expect(AttendanceSyncPolicy.resolvedPushedTimestamp(10_000, 12_000)).toBe(10_000);
    // Equal or null -> keep sentAt
    expect(AttendanceSyncPolicy.resolvedPushedTimestamp(10_000, 10_000)).toBe(10_000);
    expect(AttendanceSyncPolicy.resolvedPushedTimestamp(10_000, null)).toBe(10_000);
  });

  it('enforces strict > in remoteWins and LWW-first decisionFor', () => {
    expect(AttendanceSyncPolicy.remoteWins(100, null)).toBe(true);
    expect(AttendanceSyncPolicy.remoteWins(100, 100)).toBe(false);
    expect(AttendanceSyncPolicy.remoteWins(99, 100)).toBe(false);
    expect(AttendanceSyncPolicy.remoteWins(101, 100)).toBe(true);

    expect(AttendanceSyncPolicy.decisionFor(100, true, 100)).toBe('SKIP_STALE');
    expect(AttendanceSyncPolicy.decisionFor(99, true, 100)).toBe('SKIP_STALE');
    expect(AttendanceSyncPolicy.decisionFor(101, true, 100)).toBe('DELETE');
    expect(AttendanceSyncPolicy.decisionFor(101, false, 100)).toBe('APPLY');
    expect(AttendanceSyncPolicy.decisionFor(50, true, null)).toBe('DELETE');
  });

  it('keeps open-ended and closed patterns in distinct lifecycles in patternsOccupySameSlot', () => {
    // Open vs closed NEVER collide
    expect(
      AttendanceSyncPolicy.patternsOccupySameSlot(
        1, 9, 'LECTURE', '2026-08-01', null,
        1, 9, 'LECTURE', '2026-08-01', '2026-09-01',
      ),
    ).toBe(false);
    // Two open-ended patterns on same slot ALWAYS overlap
    expect(
      AttendanceSyncPolicy.patternsOccupySameSlot(
        1, 9, 'LECTURE', '2026-08-01', null,
        1, 9, 'LECTURE', '2026-09-01', null,
      ),
    ).toBe(true);
    // Two disjoint closed patterns do NOT collide
    expect(
      AttendanceSyncPolicy.patternsOccupySameSlot(
        1, 9, 'LECTURE', '2026-08-01', '2026-08-31',
        1, 9, 'LECTURE', '2026-09-01', '2026-09-30',
      ),
    ).toBe(false);
    // Two overlapping closed patterns collide
    expect(
      AttendanceSyncPolicy.patternsOccupySameSlot(
        1, 9, 'LECTURE', '2026-08-01', '2026-09-10',
        1, 9, 'LECTURE', '2026-09-01', '2026-09-30',
      ),
    ).toBe(true);
  });

  it('computes deterministic placement, merge timestamps, cursors, and account ownership', () => {
    expect(AttendanceSyncPolicy.sessionPlacement(true, false, 500, 100)).toBe('UPDATE');
    expect(AttendanceSyncPolicy.sessionPlacement(false, true, null, 100)).toBe('INSERT');
    expect(AttendanceSyncPolicy.sessionPlacement(false, false, 99, 100)).toBe('ADOPT');
    expect(AttendanceSyncPolicy.sessionPlacement(false, false, 100, 100)).toBe('SKIP_STALE');

    expect(
      AttendanceSyncPolicy.semesterPlacement(false, false, null, 500, 'b', 100),
    ).toBe('ADOPT');
    expect(
      AttendanceSyncPolicy.semesterPlacement(false, false, 'a', 100, 'b', 100),
    ).toBe('SUPERSEDE');
    expect(
      AttendanceSyncPolicy.semesterPlacement(false, false, 'b', 100, 'a', 100),
    ).toBe('KEEP_LOCAL');

    expect(AttendanceSyncPolicy.effectiveMergeTimestamp(1000, null)).toBe(1000);
    expect(AttendanceSyncPolicy.effectiveMergeTimestamp(1000, 900)).toBe(1000);
    expect(AttendanceSyncPolicy.effectiveMergeTimestamp(1000, 1500)).toBe(1501);

    expect(
      AttendanceSyncPolicy.cursorAfterPass(10, [
        { highestApplied: 50, firstDeferred: null, exhausted: true },
        { highestApplied: 30, firstDeferred: 25, exhausted: false },
      ]),
    ).toBe(24);
    expect(
      AttendanceSyncPolicy.readIsFinished([
        { highestApplied: 50, firstDeferred: null, exhausted: true },
        { highestApplied: 30, firstDeferred: 25, exhausted: false },
      ]),
    ).toBe(true);
    expect(
      AttendanceSyncPolicy.readIsFinished([
        { highestApplied: 50, firstDeferred: null, exhausted: false },
      ]),
    ).toBe(false);

    const liveA: LocalAttendanceOwner = { userId: 'A', terminated: false };
    const goneA: LocalAttendanceOwner = { userId: 'A', terminated: true };
    expect(AttendanceSyncPolicy.ownershipVerdict(null, 'A')).toBe('CLAIM');
    expect(AttendanceSyncPolicy.ownershipVerdict(liveA, 'A')).toBe('PROCEED');
    expect(AttendanceSyncPolicy.ownershipVerdict(liveA, 'B')).toBe('REFUSE');
    expect(AttendanceSyncPolicy.ownershipVerdict(goneA, 'B')).toBe('QUARANTINE_NEW_LIFECYCLE');
    expect(AttendanceSyncPolicy.accountTransition(goneA, 'B', true)).toBe(
      'NEW_LIFECYCLE_AFTER_TERMINATION',
    );
    expect(AttendanceSyncPolicy.accountTransition(liveA, 'B', true)).toBe('SWITCH_APPROVED');
    expect(AttendanceSyncPolicy.tombstonePushableBy('A', 'B')).toBe(false);
    expect(AttendanceSyncPolicy.tombstonePushableBy('', 'B')).toBe(true);
    expect(AttendanceSyncPolicy.tombstonePushableBy('A', 'A')).toBe(true);
    expect(AttendanceSyncPolicy.canonicalAccountFingerprint(['a|b', null, 'c'])).toBe('3:a|b;-;1:c');
  });
});

describe('CommunityRules & OutboxPolicy', () => {
  it('computes IST campus boundaries accurately across midnight..05:30 IST', () => {
    expect(CommunityRules.CAMPUS_ZONE).toBe('Asia/Kolkata');
    // 2026-09-19T20:00:00Z is 2026-09-20 01:30 IST
    const instantMs = Date.parse('2026-09-19T20:00:00Z');
    expect(CommunityRules.campusToday(instantMs)).toBe('2026-09-20');
    expect(CommunityRules.campusDateTime(instantMs)).toEqual({
      date: '2026-09-20',
      hour: 1,
      minute: 30,
      second: 0,
    });
  });

  it('computes undoDeadline, claimExpiresAt, reportExpiresAt, and pollClosesAt in IST', () => {
    const createdAt = 1_700_000_000_000;
    expect(CommunityRules.undoDeadline(createdAt, null)).toBeNull();
    expect(CommunityRules.undoDeadline(createdAt, createdAt + 5_000)).toBe(createdAt + 30_000);
    // Clamped when createdAt > serverNow
    expect(CommunityRules.undoDeadline(createdAt + 10_000, createdAt)).toBe(createdAt + 30_000);

    // Claim for 2026-09-19 at 14:00 expires at 15:30 IST
    expect(CommunityRules.claimExpiresAt('2026-09-19', 14)).toBe(
      epochMsFromIstLocal('2026-09-19', 15, 30),
    );
    // Class report expires at 20:00 IST; room-only report expires at now + 3h
    const now = epochMsFromIstLocal('2026-09-19', 10, 0);
    expect(CommunityRules.reportExpiresAt(now, '2026-09-19')).toBe(
      epochMsFromIstLocal('2026-09-19', 20, 0),
    );
    expect(CommunityRules.reportExpiresAt(now, null)).toBe(now + 3 * 3600_000);

    // Poll for yesterday gets 30 minutes instead of being born closed
    const lateNow = epochMsFromIstLocal('2026-09-20', 10, 0);
    expect(CommunityRules.pollClosesAt(lateNow, '2026-09-19')).toBe(lateNow + 30 * 60_000);
    // Poll for today closes at 18:30 IST
    expect(CommunityRules.pollClosesAt(now, '2026-09-19')).toBe(
      epochMsFromIstLocal('2026-09-19', 18, 30),
    );
  });

  it('accepts the first slot in reports and future claims and rejects off-grid references', () => {
    const errorAt = (hour: number) => CommunityRules.reportValidationError(
      CommunityReportKind.CLASS_CANCELLED, null, '2027-01-04', hour, {}, null,
    );
    expect(errorAt(8)).toBeNull();
    expect(errorAt(7)).toContain('between 8 and 17');
    expect(errorAt(18)).toContain('between 8 and 17');
    expect(CommunityRules.futureClaimValidationError(
      CommunityReportKind.ROOM_OCCUPIED_DESPITE_FREE, 'R1', '2027-01-04',
      { date: '2027-01-04', hour: 7, minute: 59, second: 59 }, 8,
    )).toBeNull();
    expect(reportPayloadFromJson({ new_start_hour: 8 }).newStartHour).toBe(8);
  });

  it('validates reports, polls, future claims, payloads, and visibility', () => {
    const emptyPayload: ReportPayload = {};
    expect(
      CommunityRules.reportValidationError(
        CommunityReportKind.CLASS_ROOM_CHANGED,
        null,
        '2026-09-19',
        10,
        emptyPayload,
        null,
      ),
    ).toBe('a new room is required for a room change');
    expect(
      CommunityRules.reportValidationError(
        CommunityReportKind.CLASS_ROOM_CHANGED,
        null,
        '2026-09-19',
        10,
        { newRoom: 'LH-2' },
        null,
      ),
    ).toBeNull();

    expect(CommunityRules.pollValidationError('hi', ['A', 'B'])).toContain('3-160');
    expect(CommunityRules.pollValidationError('Is class on?', ['Yes', 'Yes'])).toBe(
      'options must be distinct',
    );
    expect(CommunityRules.pollValidationError('Is class on?', ['Yes', 'No'])).toBeNull();

    expect(
      CommunityRules.futureClaimValidationError(
        CommunityReportKind.ROOM_OCCUPIED_DESPITE_FREE,
        'LH-1',
        '2026-09-19',
        { date: '2026-09-19', hour: 14, minute: 0, second: 0 },
        14,
      ),
    ).toBe('that hour has already started. Report what you see instead');
    expect(
      CommunityRules.futureClaimValidationError(
        CommunityReportKind.ROOM_OCCUPIED_DESPITE_FREE,
        'LH-1',
        '2026-09-19',
        { date: '2026-09-19', hour: 13, minute: 59, second: 59 },
        14,
      ),
    ).toBeNull();

    const json = reportPayloadToJson({ newRoom: 'LH-3', newStartHour: 11, newDate: '2026-09-19' });
    expect(reportPayloadFromJson(json)).toEqual({
      newRoom: 'LH-3',
      newStartHour: 11,
      newDate: '2026-09-19',
      subject: null,
      section: null,
    });

    const obs: CommunityObservation = {
      id: '1',
      kind: CommunityReportKind.ROOM_OCCUPIED_DESPITE_FREE,
      status: CommunityObservationStatus.REPORTED,
      room: 'LH-1',
      section: null,
      subject: null,
      classDate: null,
      startHour: null,
      payload: {},
      note: null,
      createdAtMs: 1000,
      expiresAtMs: 5000,
      observationType: CommunityObservationType.PRESENT,
    };
    expect(CommunityRules.isObservationVisible(obs, 4999)).toBe(true);
    expect(CommunityRules.isObservationVisible(obs, 5000)).toBe(false);

    const poll: CommunityPoll = {
      id: 'p1',
      room: null,
      section: null,
      subject: null,
      classDate: null,
      startHour: null,
      question: 'Class?',
      status: CommunityPollStatus.OPEN,
      options: [],
      totalVotes: 0,
      closesAtMs: 5000,
    };
    expect(CommunityRules.isPollOpen(poll, 4999)).toBe(true);
    expect(CommunityRules.isPollOpen(poll, 5000)).toBe(false);
  });

  it('implements OutboxPolicy backoff, clock-jump clamp, frozen delay, and staleness', () => {
    expect(OutboxPolicy.MAX_ATTEMPTS).toBe(5);
    expect(OutboxPolicy.delayBeforeAttemptMs(1)).toBe(30_000);
    expect(OutboxPolicy.delayBeforeAttemptMs(2)).toBe(60_000);
    expect(OutboxPolicy.delayBeforeAttemptMs(3)).toBe(120_000);
    expect(OutboxPolicy.delayBeforeAttemptMs(4)).toBe(240_000);
    expect(OutboxPolicy.delayBeforeAttemptMs(5)).toBe(480_000);
    expect(OutboxPolicy.delayBeforeAttemptMs(6)).toBe(900_000);

    // Past max attempts -> null
    expect(OutboxPolicy.nextDueAt(100_000, 5)).toBeNull();
    // Backward clock jump clamps lastFailureAt to now
    expect(OutboxPolicy.nextDueAt(500_000, 0, 100_000)).toBe(130_000);
    // Frozen check delay is 15m
    expect(OutboxPolicy.nextFrozenCheckAt(100_000, 200_000, 150_000)).toBe(150_000 + 15 * 60_000);

    // PRESENT stale after strictly > 2h
    expect(
      OutboxPolicy.isStaleBeforeSend(
        CommunityObservationType.PRESENT,
        1_000_000,
        null,
        null,
        1_000_000 + 2 * 3600_000,
      ),
    ).toBe(false);
    expect(
      OutboxPolicy.isStaleBeforeSend(
        CommunityObservationType.PRESENT,
        1_000_000,
        null,
        null,
        1_000_000 + 2 * 3600_000 + 1,
      ),
    ).toBe(true);

    // FUTURE stale at or after IST slot start
    const slotStart = epochMsFromIstLocal('2026-09-19', 14, 0);
    expect(
      OutboxPolicy.isStaleBeforeSend(
        CommunityObservationType.FUTURE,
        slotStart - 3600_000,
        '2026-09-19',
        14,
        slotStart - 1,
      ),
    ).toBe(false);
    expect(
      OutboxPolicy.isStaleBeforeSend(
        CommunityObservationType.FUTURE,
        slotStart - 3600_000,
        '2026-09-19',
        14,
        slotStart,
      ),
    ).toBe(true);
  });
});

describe('AtidCodec (WebCrypto PBKDF2-HMAC-SHA256 + AES-256-GCM)', () => {
  it('matches Android MAX_ATID_BYTES (64 KiB) and round-trips with unique salt/nonce', async () => {
    expect(AtidCodec.MAX_ATID_BYTES).toBe(64 * 1024);
    expect(AtidCodec.KDF_ITERATIONS).toBe(600_000);
    expect(AtidCodec.suggestedFileName('2026-09-11')).toBe('attendo-identity-2026-09-11.atid');

    const createdAt = '2026-09-11T10:15:30.000Z';
    const encodedA = await AtidCodec.encode('TRANSFER-CODE-XYZ', 'correct horse battery', createdAt);
    const encodedB = await AtidCodec.encode('TRANSFER-CODE-XYZ', 'correct horse battery', createdAt);

    // Fresh salt & nonce on every export
    const envA = JSON.parse(encodedA);
    const envB = JSON.parse(encodedB);
    expect(envA.format).toBe('attendo-reporting-identity');
    expect(envA.version).toBe(1);
    expect(envA.kdf.algorithm).toBe('pbkdf2-hmac-sha256');
    expect(envA.kdf.iterations).toBe(600_000);
    expect(envA.cipher.algorithm).toBe('aes-256-gcm');
    expect(envA.kdf.salt).not.toBe(envB.kdf.salt);
    expect(envA.cipher.nonce).not.toBe(envB.cipher.nonce);

    // Decode succeeds with right passphrase
    const ok = await AtidCodec.decode(encodedA, 'correct horse battery');
    expect(ok).toEqual({
      kind: 'decoded',
      transferCode: 'TRANSFER-CODE-XYZ',
      createdAtMs: Date.parse(createdAt),
    });

    // Wrong passphrase -> wrong_passphrase
    const wrong = await AtidCodec.decode(encodedA, 'wrong passphrase');
    expect(wrong).toEqual({ kind: 'wrong_passphrase' });

    // Tampered ciphertext -> wrong_passphrase (GCM tag fails)
    const tampered = JSON.parse(encodedA);
    const ctBytes = Buffer.from(tampered.cipher.ciphertext, 'base64');
    ctBytes[0] = (ctBytes[0] ?? 0) ^ 0xff;
    tampered.cipher.ciphertext = ctBytes.toString('base64');
    expect(await AtidCodec.decode(JSON.stringify(tampered), 'correct horse battery')).toEqual({
      kind: 'wrong_passphrase',
    });
  }, 15_000);

  it('rejects unsupported version, non-atid files, and oversized > 64 KiB payloads', async () => {
    expect(await AtidCodec.decode('not json', 'pass')).toEqual({ kind: 'not_an_atid_file' });
    expect(await AtidCodec.decode('{"format":"other"}', 'pass')).toEqual({
      kind: 'not_an_atid_file',
    });

    const futureVersion = JSON.stringify({
      format: 'attendo-reporting-identity',
      version: 99,
      kdf: { algorithm: 'pbkdf2-hmac-sha256', iterations: 600_000, salt: 'AAAAAAAAAAAAAAAAAAAAAA==' },
      cipher: { algorithm: 'aes-256-gcm', nonce: 'AAAAAAAAAAAAAAAA', ciphertext: 'AAAA' },
    });
    expect(await AtidCodec.decode(futureVersion, 'pass')).toEqual({
      kind: 'unsupported_version',
      version: 99,
    });

    // Oversized > 64 KiB rejected before parsing
    const oversized = ' '.repeat(64 * 1024 + 1);
    expect(await AtidCodec.decode(oversized, 'pass')).toEqual({ kind: 'corrupt' });
  });
});
