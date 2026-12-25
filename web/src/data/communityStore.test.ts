import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommunityReportKind, CommunityObservationType } from '../core';
import { createAttendoDb, type AttendoDb } from './db';
import {
  createCommunityStore,
  type CommunityRealtimeController,
  type CommunityTransport,
} from './communityStore';

describe('CommunityStore (RPCs, server-anchored clock, outbox drain, lifecycle-gated Realtime)', () => {
  let db: AttendoDb;

  beforeEach(async () => {
    db = createAttendoDb(`attendo-comm-test-${crypto.randomUUID()}`);
    await db.open();
  });

  afterEach(async () => {
    await db.delete();
  });

  it('gates community.activity_pulses Realtime strictly on visible && routeHasCommunity and refetches on return', async () => {
    let visibility: 'visible' | 'hidden' = 'visible';
    let subscribed = false;
    const subscribeCalls = vi.fn(() => {
      subscribed = true;
    });
    const unsubscribeCalls = vi.fn(() => {
      subscribed = false;
    });
    let onPulseCb: (() => void) | undefined;

    const realtime: CommunityRealtimeController = {
      subscribe(onPulse) {
        onPulseCb = onPulse;
        subscribeCalls();
        return () => {
          onPulseCb = undefined;
          unsubscribeCalls();
        };
      },
    };

    const fetchActiveObservations = vi.fn().mockResolvedValue({
      observations: [],
      serverNowMs: 1_700_000_000_000,
    });
    const fetchOpenPolls = vi.fn().mockResolvedValue({
      polls: [],
      serverNowMs: 1_700_000_000_000,
    });

    const transport: CommunityTransport = {
      fetchActiveObservations,
      fetchOpenPolls,
      myPendingReports: vi.fn().mockResolvedValue([]),
      myPolls: vi.fn().mockResolvedValue([]),
      myReputation: vi.fn().mockResolvedValue({ score: 100, restricted: false }),
      submitReport: vi.fn().mockResolvedValue({ ok: true, id: 'obs-1', serverNowMs: 1_700_000_000_000 }),
      createPoll: vi.fn().mockResolvedValue({ ok: true, id: 'poll-1', serverNowMs: 1_700_000_000_000 }),
      verify: vi.fn().mockResolvedValue({ ok: true }),
      castVote: vi.fn().mockResolvedValue({ ok: true }),
      withdrawObservation: vi.fn().mockResolvedValue({ ok: true }),
      withdrawPoll: vi.fn().mockResolvedValue({ ok: true }),
    };

    const store = createCommunityStore({
      db,
      transport,
      realtime,
      getVisibility: () => visibility,
      perfNow: () => 1000,
    });

    // Initially off-route -> not subscribed
    expect(subscribed).toBe(false);

    // Entering community route while visible -> subscribes + fetches
    await store.setRealtimeDemand(true);
    expect(subscribed).toBe(true);
    expect(subscribeCalls).toHaveBeenCalledTimes(1);
    expect(fetchActiveObservations).toHaveBeenCalledTimes(1);

    // Pulse triggers refetch
    const pulse = onPulseCb as (() => void) | undefined;
    pulse?.();
    await Promise.resolve();
    expect(fetchActiveObservations).toHaveBeenCalledTimes(2);

    // Document becomes hidden -> tears down immediately
    visibility = 'hidden';
    await store.handleVisibilityChange();
    expect(subscribed).toBe(false);
    expect(unsubscribeCalls).toHaveBeenCalledTimes(1);

    // Document returns visible while still on community route -> re-subscribes & refetches
    visibility = 'visible';
    await store.handleVisibilityChange();
    expect(subscribed).toBe(true);
    expect(subscribeCalls).toHaveBeenCalledTimes(2);
    expect(fetchActiveObservations).toHaveBeenCalledTimes(3);

    // Navigating away from community route -> tears down immediately
    await store.setRealtimeDemand(false);
    expect(subscribed).toBe(false);
    expect(unsubscribeCalls).toHaveBeenCalledTimes(2);

    store.dispose();
  });

  it('anchors server IST clock offset via performance.now() and drives 30s undoDeadline', async () => {
    let perf = 10_000;
    const serverT0 = 1_700_000_000_000;

    const transport: CommunityTransport = {
      fetchActiveObservations: vi.fn().mockResolvedValue({ observations: [], serverNowMs: serverT0 }),
      fetchOpenPolls: vi.fn().mockResolvedValue({ polls: [], serverNowMs: serverT0 }),
      myPendingReports: vi.fn().mockResolvedValue([]),
      myPolls: vi.fn().mockResolvedValue([]),
      myReputation: vi.fn().mockResolvedValue({ score: 100, restricted: false }),
      submitReport: vi.fn().mockResolvedValue({ ok: true, id: 'obs-1', serverNowMs: serverT0 + 5000 }),
      createPoll: vi.fn().mockResolvedValue({ ok: true, id: 'poll-1', serverNowMs: serverT0 + 5000 }),
      verify: vi.fn().mockResolvedValue({ ok: true }),
      castVote: vi.fn().mockResolvedValue({ ok: true }),
      withdrawObservation: vi.fn().mockResolvedValue({ ok: true }),
      withdrawPoll: vi.fn().mockResolvedValue({ ok: true }),
    };

    const store = createCommunityStore({
      db,
      transport,
      perfNow: () => perf,
    });

    // Before anchoring, serverNowMs is null so undoDeadline is null
    expect(store.anchoredServerNowMs()).toBeNull();
    expect(store.undoDeadlineMs(serverT0)).toBeNull();

    await store.refreshFeed();
    // Advance monotonic clock by 12s -> anchored server time advances by 12s
    perf += 12_000;
    expect(store.anchoredServerNowMs()).toBe(serverT0 + 12_000);
    expect(store.undoDeadlineMs(serverT0 + 12_000)).toBe(serverT0 + 12_000 + 30_000);
  });

  it('drains outbox: drops 2h-stale PRESENT reports, pauses FROZEN for 15m, and drops permanent rejections', async () => {
    let now = 1_700_000_000_000;
    const submitReport = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, code: 'identity_frozen', retryable: false })
      .mockResolvedValueOnce({ ok: false, code: 'rate_limited', retryable: false });

    const transport: CommunityTransport = {
      fetchActiveObservations: vi.fn().mockResolvedValue({ observations: [], serverNowMs: now }),
      fetchOpenPolls: vi.fn().mockResolvedValue({ polls: [], serverNowMs: now }),
      myPendingReports: vi.fn().mockResolvedValue([]),
      myPolls: vi.fn().mockResolvedValue([]),
      myReputation: vi.fn().mockResolvedValue({ score: 100, restricted: false }),
      submitReport,
      createPoll: vi.fn().mockResolvedValue({ ok: true, id: 'p1', serverNowMs: now }),
      verify: vi.fn().mockResolvedValue({ ok: true }),
      castVote: vi.fn().mockResolvedValue({ ok: true }),
      withdrawObservation: vi.fn().mockResolvedValue({ ok: true }),
      withdrawPoll: vi.fn().mockResolvedValue({ ok: true }),
    };

    // 1. Stale PRESENT report (> 2h old) -> marked expired_offline without hitting server
    await db.communityOutbox.put({
      id: 'stale-present',
      kind: 'report',
      observationType: CommunityObservationType.PRESENT,
      payloadJson: JSON.stringify({
        kind: CommunityReportKind.ROOM_OCCUPIED_DESPITE_FREE,
        room: 'LH-1',
        section: null,
        subject: null,
        classDate: null,
        startHour: null,
        payload: {},
        note: null,
      }),
      createdAtMs: now - (2 * 3600_000 + 1000),
      eventDate: null,
      targetStartHour: null,
      failedAttempts: 0,
      nextDueAtMs: now - 1000,
      status: 'pending',
      lastError: null,
    });

    // 2. Fresh report that hits identity_frozen -> status becomes 'frozen', nextDueAtMs = now + 15m
    await db.communityOutbox.put({
      id: 'frozen-report',
      kind: 'report',
      observationType: CommunityObservationType.PRESENT,
      payloadJson: JSON.stringify({
        kind: CommunityReportKind.ROOM_OCCUPIED_DESPITE_FREE,
        room: 'LH-2',
        section: null,
        subject: null,
        classDate: null,
        startHour: null,
        payload: {},
        note: null,
      }),
      createdAtMs: now - 60_000,
      eventDate: null,
      targetStartHour: null,
      failedAttempts: 0,
      nextDueAtMs: now - 1000,
      status: 'pending',
      lastError: null,
    });

    // 3. Fresh report that hits permanent rejection -> dropped from outbox
    await db.communityOutbox.put({
      id: 'perm-rejected',
      kind: 'report',
      observationType: CommunityObservationType.PRESENT,
      payloadJson: JSON.stringify({
        kind: CommunityReportKind.ROOM_OCCUPIED_DESPITE_FREE,
        room: 'LH-3',
        section: null,
        subject: null,
        classDate: null,
        startHour: null,
        payload: {},
        note: null,
      }),
      createdAtMs: now - 60_000,
      eventDate: null,
      targetStartHour: null,
      failedAttempts: 0,
      nextDueAtMs: now - 1000,
      status: 'pending',
      lastError: null,
    });

    const onPermanentDrop = vi.fn();
    const store = createCommunityStore({
      db,
      transport,
      nowMs: () => now,
      onOutboxPermanentDrop: onPermanentDrop,
    });

    await store.drainOutbox();

    // Only 2 network calls (stale-present was dropped locally before send)
    expect(submitReport).toHaveBeenCalledTimes(2);
    expect((await db.communityOutbox.get('stale-present'))?.status).toBe('expired_offline');

    const frozenRow = await db.communityOutbox.get('frozen-report');
    expect(frozenRow?.status).toBe('frozen');
    expect(frozenRow?.nextDueAtMs).toBe(now + 15 * 60_000);

    // Permanent rejection dropped + rollback callback notified
    expect(await db.communityOutbox.get('perm-rejected')).toBeUndefined();
    expect(onPermanentDrop).toHaveBeenCalledWith('perm-rejected', 'rate_limited');
  });
});
