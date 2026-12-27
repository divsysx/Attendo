import type { SupabaseClient } from '@supabase/supabase-js';
import {
  CommunityObservationStatus,
  CommunityObservationType,
  CommunityPollStatus,
  CommunityRules,
  OutboxPolicy,
  observationStatusFromWire,
  observationTypeFromWire,
  parseIsoInstantMs,
  pollStatusFromWire,
  reportKindFromWire,
  reportPayloadFromJson,
  reportPayloadToJson,
  type CommunityObservation,
  type CommunityPoll,
  type CommunityReportKind,
  type IsoDate,
  type ReportPayload,
} from '../core';
import type { AttendoDb, CommunityOutboxRecord } from './db';

/** Column-safe explicit select list for `community.polls` (0006 revokes creator_id/idempotency_key). */
export const POLL_SAFE_SELECT_COLUMNS =
  'id,room,section,subject,class_date,start_hour,question,status,closes_at,created_at';

export interface SubmitReportPayload {
  readonly kind: CommunityReportKind;
  readonly room: string | null;
  readonly section: string | null;
  readonly subject: string | null;
  readonly classDate: IsoDate | null;
  readonly startHour: number | null;
  readonly payload: ReportPayload;
  readonly note: string | null;
  readonly observationType?: CommunityObservationType;
  readonly eventDate?: IsoDate | null;
  readonly targetStartHour?: number | null;
}

export interface CreatePollPayload {
  readonly room: string | null;
  readonly section: string | null;
  readonly subject: string | null;
  readonly classDate: IsoDate | null;
  readonly startHour: number | null;
  readonly question: string;
  readonly options: readonly string[];
}

export type RpcWriteResult =
  | { readonly ok: true; readonly id?: string | null; readonly serverNowMs?: number | null }
  | { readonly ok: false; readonly code: string; readonly retryable?: boolean };

export type CommunityErrorContext = 'report' | 'poll' | 'verdict' | 'withdraw';

/**
 * Maps every community RPC/outbox error code to a plain student-facing sentence.
 * Never exposes raw error codes like `(own_report)` or `(own_poll)`.
 */
export function communityErrorMessage(
  code: string | null | undefined,
  context: CommunityErrorContext = 'report',
): string {
  const normalized = (code ?? '').trim().toLowerCase();
  switch (normalized) {
    case 'own_report':
      return 'This is your own report.';
    case 'own_poll':
      return 'This is your own poll.';
    case 'already_verified':
      return 'You already marked this report.';
    case 'already_voted':
      return 'You already voted in this poll.';
    case 'poll_closed':
      return 'This poll just closed.';
    case 'invalid_option':
      return 'That option is unavailable. Refresh the poll and try again.';
    case 'not_found':
      return context === 'poll' ? 'This poll is no longer available.' : 'This report is no longer available.';
    case 'rate_limited':
    case 'rate_limited_short':
      if (context === 'poll') return 'Too many votes. Try again later.';
      if (context === 'verdict') return 'Too many reviews. Try again later.';
      return 'Too many reports. Try again later.';
    case 'rate_limited_day':
      return context === 'poll'
        ? "You've reached the daily poll limit."
        : "You've reached the daily report limit.";
    case 'restricted':
      return "You're temporarily unable to take part.";
    case 'not_authenticated':
      return "You're signed out. Sign in again and retry.";
    case 'identity_superseded':
      return 'Your reporting identity moved to another device.';
    case 'identity_frozen':
      return 'Identity transfer in progress. Try again once it completes.';
    case 'date_out_of_range':
      return 'Choose a class from yesterday, today, or tomorrow.';
    case 'duplicate_report':
      return 'Already reported. It only counts once.';
    case 'invalid_kind':
      return "That report type isn't recognised.";
    case 'invalid_payload':
      return 'Check the report details and try again.';
    case 'invalid_start_hour':
      return 'Choose an hour within the teaching day.';
    case 'invalid_target':
      return 'That hour has started. Report what you see now.';
    case 'note_too_long':
      return 'The note was too long.';
    case 'room_too_long':
      return 'That room name is too long.';
    case 'expired_offline':
      return 'This report expired before it could be sent.';
    case 'undo_window_expired':
      return 'The undo window has passed. Use Withdraw instead.';
    case 'network_error':
      return 'Could not reach Attendo right now. Check your connection and try again.';
    default:
      if (context === 'withdraw') return 'Could not remove this item. Please try again.';
      if (context === 'verdict') return 'Could not update your review. Please try again.';
      if (context === 'poll') return 'Could not record your vote. Please try again.';
      return 'Could not submit right now. Please try again.';
  }
}

export interface ReputationSummary {
  readonly score: number;
  readonly restricted: boolean;
}

export interface CommunityTransport {
  fetchActiveObservations(): Promise<{
    readonly observations: CommunityObservation[];
    readonly serverNowMs: number;
  }>;
  fetchOpenPolls(): Promise<{
    readonly polls: CommunityPoll[];
    readonly serverNowMs: number;
  }>;
  myPendingReports(): Promise<CommunityObservation[]>;
  myPolls(): Promise<CommunityPoll[]>;
  myReputation(): Promise<ReputationSummary | null>;
  submitReport(input: SubmitReportPayload, idempotencyKey: string): Promise<RpcWriteResult>;
  createPoll(input: CreatePollPayload, idempotencyKey: string): Promise<RpcWriteResult>;
  verify(observationId: string, verdict: boolean): Promise<RpcWriteResult>;
  castVote(pollId: string, optionIndex: number): Promise<RpcWriteResult>;
  withdrawObservation(observationId: string, mode: 'undo' | 'withdraw'): Promise<RpcWriteResult>;
  withdrawPoll(pollId: string, mode: 'undo' | 'withdraw'): Promise<RpcWriteResult>;
}

export interface CommunityRealtimeController {
  subscribe(onPulse: () => void): () => void;
}

function mapObservationDto(row: Record<string, unknown>, myVerdict?: boolean | null): CommunityObservation | null {
  const id = typeof row.id === 'string' ? row.id : null;
  const kindRaw = typeof row.kind === 'string' ? row.kind : null;
  const createdMs = typeof row.created_at === 'string' ? parseIsoInstantMs(row.created_at) : null;
  const expiresMs = typeof row.expires_at === 'string' ? parseIsoInstantMs(row.expires_at) : null;
  if (!id || !kindRaw || createdMs === null || expiresMs === null) return null;

  return {
    id,
    kind: reportKindFromWire(kindRaw),
    status: observationStatusFromWire(typeof row.status === 'string' ? row.status : 'reported'),
    room: typeof row.room === 'string' ? row.room : null,
    section: typeof row.section === 'string' ? row.section : null,
    subject: typeof row.subject === 'string' ? row.subject : null,
    classDate: typeof row.class_date === 'string' ? row.class_date : null,
    startHour: typeof row.start_hour === 'number' ? row.start_hour : null,
    payload: reportPayloadFromJson(
      row.payload && typeof row.payload === 'object'
        ? (row.payload as Record<string, unknown>)
        : null,
    ),
    note: typeof row.note === 'string' ? row.note : null,
    createdAtMs: createdMs,
    expiresAtMs: expiresMs,
    observationType: observationTypeFromWire(
      typeof row.observation_type === 'string' ? row.observation_type : null,
    ),
    eventDate: typeof row.event_date === 'string' ? row.event_date : null,
    targetStartHour: typeof row.target_start_hour === 'number' ? row.target_start_hour : null,
    targetEndHour: typeof row.target_end_hour === 'number' ? row.target_end_hour : null,
    withdrawnAtMs: typeof row.withdrawn_at === 'string' ? parseIsoInstantMs(row.withdrawn_at) : null,
    withdrawalKind: typeof row.withdrawal_kind === 'string' ? row.withdrawal_kind : null,
    verificationCount: typeof row.verification_count === 'number' ? row.verification_count : 0,
    disputeCount: typeof row.dispute_count === 'number' ? row.dispute_count : 0,
    myVerdict: myVerdict ?? null,
  };
}

export function createSupabaseCommunityTransport(
  client: SupabaseClient,
  clientVersionCode = 1,
): CommunityTransport {
  const comm = () => client.schema('community');

  async function fetchServerNowMs(): Promise<number> {
    const { data } = await comm().rpc('my_pending_reports');
    const obj = data as Record<string, unknown> | null;
    const ts = typeof obj?.server_now === 'string' ? parseIsoInstantMs(obj.server_now) : null;
    return ts ?? Date.now();
  }

  return {
    async fetchActiveObservations() {
      const [obs, ver, serverNowMs] = await Promise.all([
        comm().from('active_observations').select('*'),
        comm().from('verifications').select('observation_id,verdict'),
        fetchServerNowMs(),
      ]);
      if (obs.error || ver.error) throw new Error('Could not refresh reports.');
      const obsRows = obs.data;
      const verRows = ver.data;
      const verdictMap = new Map<string, boolean>();
      for (const v of (verRows ?? []) as Array<{ observation_id: string; verdict: boolean }>) {
        verdictMap.set(v.observation_id, v.verdict);
      }
      const observations = ((obsRows ?? []) as Record<string, unknown>[])
        .map((r) => mapObservationDto(r, typeof r.id === 'string' ? (verdictMap.get(r.id) ?? null) : null))
        .filter(
          (o): o is CommunityObservation =>
            o !== null &&
            o.status !== CommunityObservationStatus.WITHDRAWN &&
            o.withdrawnAtMs == null,
        );
      return { observations, serverNowMs };
    },

    async fetchOpenPolls() {
      const [pollResult, options, votes, serverNowMs] =
        await Promise.all([
          comm().from('polls').select(POLL_SAFE_SELECT_COLUMNS).order('created_at', { ascending: false }),
          comm().from('poll_options').select('poll_id,option_index,label'),
          comm().from('poll_votes').select('poll_id,option_index'),
          fetchServerNowMs(),
        ]);
      if (pollResult.error || options.error || votes.error) throw new Error('Could not refresh polls.');
      const pollRows = pollResult.data;
      const optRows = options.data;
      const voteRows = votes.data;
      const optsByPoll = new Map<string, Array<{ optionIndex: number; label: string; count: number }>>();
      for (const o of (optRows ?? []) as Array<{ poll_id: string; option_index: number; label: string }>) {
        const list = optsByPoll.get(o.poll_id) ?? [];
        list.push({ optionIndex: o.option_index, label: o.label, count: 0 });
        optsByPoll.set(o.poll_id, list);
      }
      const myVotes = new Map<string, number>();
      for (const v of (voteRows ?? []) as Array<{ poll_id: string; option_index: number }>) {
        myVotes.set(v.poll_id, v.option_index);
      }
      const polls: CommunityPoll[] = [];
      for (const r of (pollRows ?? []) as Record<string, unknown>[]) {
        const id = typeof r.id === 'string' ? r.id : null;
        const closesAtMs = typeof r.closes_at === 'string' ? parseIsoInstantMs(r.closes_at) : null;
        if (!id || closesAtMs === null) continue;
        const status = pollStatusFromWire(typeof r.status === 'string' ? r.status : 'open');
        const poll: CommunityPoll = {
          id,
          room: typeof r.room === 'string' ? r.room : null,
          section: typeof r.section === 'string' ? r.section : null,
          subject: typeof r.subject === 'string' ? r.subject : null,
          classDate: typeof r.class_date === 'string' ? r.class_date : null,
          startHour: typeof r.start_hour === 'number' ? r.start_hour : null,
          question: typeof r.question === 'string' ? r.question : '',
          status,
          options: optsByPoll.get(id) ?? [],
          totalVotes: 0,
          closesAtMs,
          myVote: myVotes.get(id) ?? null,
          createdAtMs: typeof r.created_at === 'string' ? parseIsoInstantMs(r.created_at) : null,
        };
        if (
          poll.status !== CommunityPollStatus.WITHDRAWN &&
          poll.withdrawnAtMs == null &&
          CommunityRules.isPollOpen(poll, serverNowMs)
        ) {
          polls.push(poll);
        }
      }
      return { polls, serverNowMs };
    },

    async myPendingReports() {
      const { data } = await comm().rpc('my_pending_reports');
      const obj = data as Record<string, unknown> | null;
      if (!obj || obj.ok !== true || !Array.isArray(obj.reports)) return [];
      return (obj.reports as Record<string, unknown>[])
        .map((r) => mapObservationDto(r))
        .filter(
          (o): o is CommunityObservation =>
            o !== null &&
            o.status !== CommunityObservationStatus.WITHDRAWN &&
            o.withdrawnAtMs == null,
        );
    },

    async myPolls() {
      const { data } = await comm().rpc('my_polls');
      const obj = data as Record<string, unknown> | null;
      if (!obj || obj.ok !== true || !Array.isArray(obj.polls)) return [];
      const out: CommunityPoll[] = [];
      for (const r of obj.polls as Record<string, unknown>[]) {
        const id = typeof r.id === 'string' ? r.id : null;
        const closesAtMs = typeof r.closes_at === 'string' ? parseIsoInstantMs(r.closes_at) : null;
        if (!id || closesAtMs === null) continue;
        const status = pollStatusFromWire(typeof r.status === 'string' ? r.status : 'open');
        const withdrawnAtMs =
          typeof r.withdrawn_at === 'string' ? parseIsoInstantMs(r.withdrawn_at) : null;
        if (status === CommunityPollStatus.WITHDRAWN || withdrawnAtMs !== null) continue;
        out.push({
          id,
          room: typeof r.room === 'string' ? r.room : null,
          section: typeof r.section === 'string' ? r.section : null,
          subject: typeof r.subject === 'string' ? r.subject : null,
          classDate: typeof r.class_date === 'string' ? r.class_date : null,
          startHour: typeof r.start_hour === 'number' ? r.start_hour : null,
          question: typeof r.question === 'string' ? r.question : '',
          status,
          options: [],
          totalVotes: typeof r.total_votes === 'number' ? r.total_votes : 0,
          closesAtMs,
          withdrawnAtMs,
          withdrawalKind: typeof r.withdrawal_kind === 'string' ? r.withdrawal_kind : null,
          createdAtMs: typeof r.created_at === 'string' ? parseIsoInstantMs(r.created_at) : null,
        });
      }
      return out;
    },

    async myReputation() {
      const { data } = await comm().rpc('my_reputation');
      const obj = data as Record<string, unknown> | null;
      if (!obj || obj.ok !== true) return null;
      return {
        score: typeof obj.score === 'number' ? obj.score : 0,
        restricted: Boolean(obj.restricted),
      };
    },

    async submitReport(input, idempotencyKey) {
      const body: Record<string, unknown> = {
        p_kind: input.kind,
        p_room: input.room,
        p_section: input.section,
        p_subject: input.subject,
        p_class_date: input.classDate,
        p_start_hour: input.startHour,
        p_payload: reportPayloadToJson(input.payload),
        p_note: input.note,
        p_idempotency_key: idempotencyKey,
        p_client_version_code: clientVersionCode,
      };
      if (input.observationType === CommunityObservationType.FUTURE) {
        body.p_observation_type = input.observationType;
        body.p_event_date = input.eventDate ?? null;
        body.p_target_start_hour = input.targetStartHour ?? null;
      }
      const { data, error } = await comm().rpc('submit_report', body);
      if (error) return { ok: false, code: error.message, retryable: true };
      const obj = data as Record<string, unknown> | null;
      if (obj?.ok === true) {
        return {
          ok: true,
          id: typeof obj.id === 'string' ? obj.id : null,
          serverNowMs: typeof obj.server_now === 'string' ? parseIsoInstantMs(obj.server_now) : null,
        };
      }
      return {
        ok: false,
        code: typeof obj?.code === 'string' ? obj.code : 'rejected',
        retryable: false,
      };
    },

    async createPoll(input, idempotencyKey) {
      const { data, error } = await comm().rpc('create_poll', {
        p_room: input.room,
        p_section: input.section,
        p_subject: input.subject,
        p_class_date: input.classDate,
        p_start_hour: input.startHour,
        p_question: input.question,
        p_options: [...input.options],
        p_idempotency_key: idempotencyKey,
        p_client_version_code: clientVersionCode,
      });
      if (error) return { ok: false, code: error.message, retryable: true };
      const obj = data as Record<string, unknown> | null;
      if (obj?.ok === true) {
        return {
          ok: true,
          id: typeof obj.id === 'string' ? obj.id : null,
          serverNowMs: typeof obj.server_now === 'string' ? parseIsoInstantMs(obj.server_now) : null,
        };
      }
      return {
        ok: false,
        code: typeof obj?.code === 'string' ? obj.code : 'rejected',
        retryable: false,
      };
    },

    async verify(observationId, verdict) {
      const { data, error } = await comm().rpc('verify', {
        p_observation_id: observationId,
        p_verdict: verdict,
      });
      if (error) return { ok: false, code: error.message, retryable: true };
      const obj = data as Record<string, unknown> | null;
      return obj?.ok === true
        ? { ok: true, id: typeof obj.id === 'string' ? obj.id : null }
        : { ok: false, code: typeof obj?.code === 'string' ? obj.code : 'rejected', retryable: false };
    },

    async castVote(pollId, optionIndex) {
      const { data, error } = await comm().rpc('cast_vote', {
        p_poll_id: pollId,
        p_option_index: optionIndex,
      });
      if (error) return { ok: false, code: error.message, retryable: true };
      const obj = data as Record<string, unknown> | null;
      return obj?.ok === true
        ? { ok: true, id: typeof obj.id === 'string' ? obj.id : null }
        : { ok: false, code: typeof obj?.code === 'string' ? obj.code : 'rejected', retryable: false };
    },

    async withdrawObservation(observationId, mode) {
      // 0009 revokes internal 2-arg withdraw_observation; call the public 1-arg wrappers.
      const rpcName = mode === 'undo' ? 'undo_report' : 'withdraw_report';
      const { data, error } = await comm().rpc(rpcName, {
        p_observation_id: observationId,
      });
      if (error) return { ok: false, code: error.message, retryable: true };
      const obj = data as Record<string, unknown> | null;
      return obj?.ok === true
        ? { ok: true, id: typeof obj.id === 'string' ? obj.id : null }
        : { ok: false, code: typeof obj?.code === 'string' ? obj.code : 'rejected', retryable: false };
    },

    async withdrawPoll(pollId, mode) {
      // 0009 revokes internal 2-arg withdraw_poll; call the public 1-arg wrappers.
      const rpcName = mode === 'undo' ? 'undo_poll' : 'withdraw_poll';
      const { data, error } = await comm().rpc(rpcName, {
        p_poll_id: pollId,
      });
      if (error) return { ok: false, code: error.message, retryable: true };
      const obj = data as Record<string, unknown> | null;
      return obj?.ok === true
        ? { ok: true, id: typeof obj.id === 'string' ? obj.id : null }
        : { ok: false, code: typeof obj?.code === 'string' ? obj.code : 'rejected', retryable: false };
    },
  };
}

/**
 * Supabase Realtime controller for `community.activity_pulses`.
 * Never subscribes to raw observations/polls; listens only to the content-free pulse table.
 */
export function createSupabaseCommunityRealtime(
  client: SupabaseClient,
): CommunityRealtimeController {
  return {
    subscribe(onPulse: () => void): () => void {
      const channel = client
        .channel(`community-pulses-${crypto.randomUUID()}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'community', table: 'activity_pulses' },
          () => onPulse(),
        )
        .subscribe();
      return () => {
        void client.removeChannel(channel);
      };
    },
  };
}

export interface CommunityStoreOptions {
  readonly db: AttendoDb;
  readonly transport: CommunityTransport;
  readonly realtime?: CommunityRealtimeController;
  readonly nowMs?: () => number;
  readonly perfNow?: () => number;
  readonly getVisibility?: () => 'visible' | 'hidden';
  readonly onOutboxPermanentDrop?: (id: string, code: string) => void;
}

export interface CommunityStore {
  anchoredServerNowMs(): number | null;
  undoDeadlineMs(sentAtMs: number): number | null;
  subscribe(listener: () => void): () => void;
  refreshFeed(): Promise<{ observations: CommunityObservation[]; polls: CommunityPoll[] }>;
  enqueueReport(input: SubmitReportPayload): Promise<string>;
  enqueuePoll(input: CreatePollPayload): Promise<string>;
  drainOutbox(): Promise<void>;
  setRealtimeDemand(routeHasCommunity: boolean): Promise<void>;
  handleVisibilityChange(): Promise<void>;
  dispose(): void;
}

export function createCommunityStore(options: CommunityStoreOptions): CommunityStore {
  const { db, transport, realtime } = options;
  const nowMs = options.nowMs ?? (() => Date.now());
  const perfNow = options.perfNow ?? (() => performance.now());
  const getVisibility =
    options.getVisibility ??
    (() => (typeof document !== 'undefined' && document.visibilityState === 'hidden' ? 'hidden' : 'visible'));

  // Server-anchored monotonic clock offset: `serverNowMs - perfNow()`
  let serverClockOffsetMs: number | null = null;
  let routeHasCommunity = false;
  let unsubscribeRealtime: (() => void) | null = null;
  const listeners = new Set<() => void>();

  // Conflated non-cancelling outbox drain state
  let drainInFlight: Promise<void> | null = null;
  let drainRequestedAgain = false;

  function notifyListeners(): void {
    for (const listener of listeners) {
      listener();
    }
  }

  function anchorServerClock(serverNowMs: number | null | undefined): void {
    if (serverNowMs !== null && serverNowMs !== undefined && Number.isFinite(serverNowMs)) {
      serverClockOffsetMs = serverNowMs - perfNow();
    }
  }

  function anchoredServerNowMs(): number | null {
    return serverClockOffsetMs === null ? null : Math.round(perfNow() + serverClockOffsetMs);
  }

  async function refreshFeed(): Promise<{
    observations: CommunityObservation[];
    polls: CommunityPoll[];
  }> {
    const [obsSnap, pollSnap] = await Promise.all([
      transport.fetchActiveObservations(),
      transport.fetchOpenPolls(),
    ]);
    anchorServerClock(obsSnap.serverNowMs);
    anchorServerClock(pollSnap.serverNowMs);

    const activeObs = obsSnap.observations.filter(
      (o) => o.status !== CommunityObservationStatus.WITHDRAWN && o.withdrawnAtMs == null,
    );
    const activePolls = pollSnap.polls.filter(
      (p) => p.status !== CommunityPollStatus.WITHDRAWN && p.withdrawnAtMs == null,
    );

    const ts = nowMs();
    await db.communityCache.bulkPut([
      {
        key: 'observations',
        dataJson: JSON.stringify(activeObs),
        serverNowMs: obsSnap.serverNowMs,
        updatedAtMs: ts,
      },
      {
        key: 'polls',
        dataJson: JSON.stringify(activePolls),
        serverNowMs: pollSnap.serverNowMs,
        updatedAtMs: ts,
      },
    ]);
    return { observations: activeObs, polls: activePolls };
  }

  async function refreshRealtime(): Promise<void> {
    try {
      await refreshFeed();
    } catch {
      // Background refresh has no caller to show an error. Keep the last
      // successful cache and retry on the next pulse or visibility change.
      console.warn('Community refresh failed. Keeping cached data.');
      return;
    }
    notifyListeners();
  }

  async function reconcileRealtime(): Promise<void> {
    const shouldSubscribe = routeHasCommunity && getVisibility() === 'visible';
    if (shouldSubscribe && !unsubscribeRealtime) {
      if (realtime) {
        unsubscribeRealtime = realtime.subscribe(() => {
          void refreshRealtime();
        });
      }
      await refreshRealtime();
    } else if (!shouldSubscribe && unsubscribeRealtime) {
      unsubscribeRealtime();
      unsubscribeRealtime = null;
    }
  }

  async function drainPass(): Promise<boolean> {
    const now = nowMs();
    const rows = await db.communityOutbox
      .where('status')
      .anyOf(['pending', 'frozen'])
      .toArray();
    let changed = false;

    for (const row of rows) {
      if (row.nextDueAtMs > now) continue;

      const obsType = observationTypeFromWire(row.observationType);
      if (
        OutboxPolicy.isStaleBeforeSend(
          obsType,
          row.createdAtMs,
          row.eventDate,
          row.targetStartHour,
          now,
        )
      ) {
        await db.communityOutbox.update(row.id, {
          status: 'expired_offline',
          lastError: 'expired_offline',
        });
        changed = true;
        continue;
      }

      let result: RpcWriteResult;
      try {
        if (row.kind === 'report') {
          const payload = JSON.parse(row.payloadJson) as SubmitReportPayload;
          result = await transport.submitReport(payload, row.id);
        } else {
          const payload = JSON.parse(row.payloadJson) as CreatePollPayload;
          result = await transport.createPoll(payload, row.id);
        }
      } catch (err) {
        result = {
          ok: false,
          code: err instanceof Error ? err.message : 'network_error',
          retryable: true,
        };
      }

      if (result.ok) {
        anchorServerClock(result.serverNowMs);
        await db.communityOutbox.delete(row.id);
        changed = true;
      } else if (result.code === 'identity_frozen') {
        await db.communityOutbox.update(row.id, {
          status: 'frozen',
          nextDueAtMs: OutboxPolicy.nextFrozenCheckAt(now, now, now),
          lastError: result.code,
        });
        changed = true;
      } else if (result.retryable) {
        const nextAttempts = row.failedAttempts + 1;
        const nextDue = OutboxPolicy.nextDueAt(now, nextAttempts, now);
        if (nextDue === null) {
          await db.communityOutbox.update(row.id, {
            status: 'failed',
            failedAttempts: nextAttempts,
            lastError: result.code,
          });
        } else {
          await db.communityOutbox.update(row.id, {
            status: 'pending',
            failedAttempts: nextAttempts,
            nextDueAtMs: nextDue,
            lastError: result.code,
          });
        }
        changed = true;
      } else {
        // Permanent rejection -> drop + rollback notification
        await db.communityOutbox.delete(row.id);
        options.onOutboxPermanentDrop?.(row.id, result.code);
        changed = true;
      }
    }
    return changed;
  }

  async function drainOutbox(): Promise<void> {
    if (drainInFlight) {
      drainRequestedAgain = true;
      return drainInFlight;
    }
    drainInFlight = (async () => {
      let anyChanged = false;
      try {
        do {
          drainRequestedAgain = false;
          if (await drainPass()) {
            anyChanged = true;
          }
        } while (drainRequestedAgain);
      } finally {
        drainInFlight = null;
      }
      if (anyChanged) {
        notifyListeners();
      }
    })();
    return drainInFlight;
  }

  return {
    anchoredServerNowMs,

    undoDeadlineMs(sentAtMs: number): number | null {
      return CommunityRules.undoDeadline(sentAtMs, anchoredServerNowMs());
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    refreshFeed,

    async enqueueReport(input: SubmitReportPayload): Promise<string> {
      const id = crypto.randomUUID();
      const ts = nowMs();
      const record: CommunityOutboxRecord = {
        id,
        kind: 'report',
        observationType:
          input.observationType === CommunityObservationType.FUTURE
            ? 'future'
            : input.classDate !== null
              ? 'historical'
              : 'present',
        payloadJson: JSON.stringify(input),
        createdAtMs: ts,
        eventDate: input.eventDate ?? null,
        targetStartHour: input.targetStartHour ?? null,
        failedAttempts: 0,
        nextDueAtMs: ts,
        status: 'pending',
        lastError: null,
      };
      await db.communityOutbox.put(record);
      await drainOutbox();
      return id;
    },

    async enqueuePoll(input: CreatePollPayload): Promise<string> {
      const id = crypto.randomUUID();
      const ts = nowMs();
      await db.communityOutbox.put({
        id,
        kind: 'poll',
        observationType: 'present',
        payloadJson: JSON.stringify(input),
        createdAtMs: ts,
        eventDate: null,
        targetStartHour: null,
        failedAttempts: 0,
        nextDueAtMs: ts,
        status: 'pending',
        lastError: null,
      });
      await drainOutbox();
      return id;
    },

    drainOutbox,

    async setRealtimeDemand(nextRouteHasCommunity: boolean): Promise<void> {
      routeHasCommunity = nextRouteHasCommunity;
      await reconcileRealtime();
    },

    async handleVisibilityChange(): Promise<void> {
      await reconcileRealtime();
    },

    dispose(): void {
      if (unsubscribeRealtime) {
        unsubscribeRealtime();
        unsubscribeRealtime = null;
      }
      listeners.clear();
    },
  };
}
