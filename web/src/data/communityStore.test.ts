import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { CommunityReportKind, CommunityObservationType } from '../core';
import { createAttendoDb, type AttendoDb } from './db';
import {
  communityErrorMessage,
  createCommunityStore,
  createSupabaseCommunityTransport,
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

  it('does not replace the cached feed with empty arrays on a PostgREST failure', async () => {
    const failed = { data: null, error: { message: 'offline' } };
    const client = { schema: () => ({
      from: () => ({ select: () => ({ ...failed, order: () => failed }) }),
      rpc: () => failed,
    }) };
    const transport = createSupabaseCommunityTransport(client as unknown as SupabaseClient);
    const store = createCommunityStore({ db, transport });
    await db.communityCache.put({ key: 'polls', dataJson: '[1]', serverNowMs: 1, updatedAtMs: 1 });
    await expect(store.refreshFeed()).rejects.toThrow();
    expect((await db.communityCache.get('polls'))?.dataJson).toBe('[1]');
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

  it('calls public undo_report/withdraw_report/undo_poll/withdraw_poll wrappers (never revoked 2-arg RPCs) and filters withdrawn rows', async () => {
    const rpcCalls: Array<{ fn: string; args?: Record<string, unknown> }> = [];
    const mockClient = {
      schema: () => ({
        rpc: vi.fn(async (fn: string, args?: Record<string, unknown>) => {
          rpcCalls.push({ fn, args });
          if (fn === 'my_pending_reports') {
            return {
              data: {
                ok: true,
                server_now: '2026-09-14T10:00:00Z',
                reports: [
                  {
                    id: 'obs-active',
                    kind: 'room_occupied_despite_free',
                    status: 'reported',
                    room: 'R1',
                    created_at: '2026-09-14T09:59:00Z',
                    expires_at: '2026-09-14T12:59:00Z',
                  },
                  {
                    id: 'obs-withdrawn',
                    kind: 'room_occupied_despite_free',
                    status: 'withdrawn',
                    room: 'R1',
                    created_at: '2026-09-14T09:50:00Z',
                    expires_at: '2026-09-14T12:50:00Z',
                    withdrawn_at: '2026-09-14T09:51:00Z',
                    withdrawal_kind: 'undo',
                  },
                ],
              },
              error: null,
            };
          }
          if (fn === 'my_polls') {
            return {
              data: {
                ok: true,
                polls: [
                  {
                    id: 'poll-open',
                    room: 'R1',
                    question: 'Class happening?',
                    status: 'open',
                    closes_at: '2026-09-14T18:30:00Z',
                    created_at: '2026-09-14T09:59:00Z',
                  },
                  {
                    id: 'poll-withdrawn',
                    room: 'R1',
                    question: 'Old poll?',
                    status: 'withdrawn',
                    closes_at: '2026-09-14T18:30:00Z',
                    created_at: '2026-09-14T09:40:00Z',
                    withdrawn_at: '2026-09-14T09:41:00Z',
                    withdrawal_kind: 'withdraw',
                  },
                ],
              },
              error: null,
            };
          }
          return { data: { ok: true, id: 'ok-1' }, error: null };
        }),
        from: vi.fn(),
      }),
    } as unknown as SupabaseClient;

    const transport = createSupabaseCommunityTransport(mockClient);

    await transport.withdrawObservation('obs-1', 'undo');
    await transport.withdrawObservation('obs-2', 'withdraw');
    await transport.withdrawPoll('poll-1', 'undo');
    await transport.withdrawPoll('poll-2', 'withdraw');

    expect(rpcCalls).toEqual([
      { fn: 'undo_report', args: { p_observation_id: 'obs-1' } },
      { fn: 'withdraw_report', args: { p_observation_id: 'obs-2' } },
      { fn: 'undo_poll', args: { p_poll_id: 'poll-1' } },
      { fn: 'withdraw_poll', args: { p_poll_id: 'poll-2' } },
    ]);

    const myReports = await transport.myPendingReports();
    expect(myReports.map((r) => r.id)).toEqual(['obs-active']);

    const myPolls = await transport.myPolls();
    expect(myPolls.map((p) => p.id)).toEqual(['poll-open']);
  });

  it('awaits outbox drain inside enqueueReport/enqueuePoll and notifies subscribers on completion', async () => {
    const submitted: string[] = [];
    const transport: CommunityTransport = {
      fetchActiveObservations: vi.fn().mockResolvedValue({ observations: [], serverNowMs: 1_700_000_000_000 }),
      fetchOpenPolls: vi.fn().mockResolvedValue({ polls: [], serverNowMs: 1_700_000_000_000 }),
      myPendingReports: vi.fn().mockResolvedValue([]),
      myPolls: vi.fn().mockResolvedValue([]),
      myReputation: vi.fn().mockResolvedValue(null),
      submitReport: vi.fn(async (_input, key) => {
        await new Promise((r) => setTimeout(r, 20));
        submitted.push(key);
        return { ok: true as const, id: 'obs-new', serverNowMs: 1_700_000_000_000 };
      }),
      createPoll: vi.fn(async (_input, key) => {
        await new Promise((r) => setTimeout(r, 20));
        submitted.push(key);
        return { ok: true as const, id: 'poll-new', serverNowMs: 1_700_000_000_000 };
      }),
      verify: vi.fn().mockResolvedValue({ ok: true }),
      castVote: vi.fn().mockResolvedValue({ ok: true }),
      withdrawObservation: vi.fn().mockResolvedValue({ ok: true }),
      withdrawPoll: vi.fn().mockResolvedValue({ ok: true }),
    };

    const store = createCommunityStore({ db, transport });
    const onChange = vi.fn();
    const unsub = store.subscribe(onChange);

    const repId = await store.enqueueReport({
      kind: CommunityReportKind.ROOM_OCCUPIED_DESPITE_FREE,
      room: 'R1',
      section: null,
      subject: null,
      classDate: '2026-09-14',
      startHour: 10,
      payload: {},
      note: 'Busy now',
      observationType: CommunityObservationType.PRESENT,
    });
    // By the time enqueueReport resolves, submitReport has ALREADY completed and outbox is drained!
    expect(submitted).toContain(repId);
    expect(await db.communityOutbox.count()).toBe(0);

    const pollId = await store.enqueuePoll({
      room: 'R1',
      section: null,
      subject: null,
      classDate: '2026-09-14',
      startHour: 10,
      question: 'Is prof here?',
      options: ['Yes', 'No'],
    });
    expect(submitted).toContain(pollId);
    expect(await db.communityOutbox.count()).toBe(0);
    expect(onChange).toHaveBeenCalled();

    unsub();
    store.dispose();
  });

  it('maps every community error code to plain English sentences and never exposes raw codes', () => {
    const cases: Array<[string, 'report' | 'poll' | 'verdict' | 'withdraw', RegExp]> = [
      ['own_report', 'verdict', /^This is your own report\.$/],
      ['own_poll', 'poll', /^This is your own poll\.$/],
      ['already_verified', 'verdict', /already marked/i],
      ['already_voted', 'poll', /already voted/i],
      ['rate_limited', 'report', /Too many reports/i],
      ['rate_limited_short', 'verdict', /Too many reviews/i],
      ['rate_limited_short', 'poll', /Too many votes/i],
      ['rate_limited_day', 'poll', /daily poll limit/i],
      ['identity_frozen', 'report', /Identity transfer in progress/i],
      ['identity_superseded', 'verdict', /moved to another device/i],
      ['poll_closed', 'poll', /poll just closed/i],
      ['not_authenticated', 'report', /signed out/i],
      ['some_new_unknown_code', 'verdict', /Could not update your review/i],
    ];

    for (const [code, context, pattern] of cases) {
      const msg = communityErrorMessage(code, context);
      expect(msg).toMatch(pattern);
      expect(msg).not.toContain(`(${code})`);
      expect(msg).not.toContain(code);
    }
  });
});
