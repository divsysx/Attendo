import type { SupabaseClient } from '@supabase/supabase-js';
import {
  CommunityObservationType,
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
      const [{ data: obsRows }, { data: verRows }, serverNowMs] = await Promise.all([
        comm().from('active_observations').select('*'),
        comm().from('verifications').select('observation_id,verdict'),
        fetchServerNowMs(),
      ]);
      const verdictMap = new Map<string, boolean>();
      for (const v of (verRows ?? []) as Array<{ observation_id: string; verdict: boolean }>) {
        verdictMap.set(v.observation_id, v.verdict);
      }
      const observations = ((obsRows ?? []) as Record<string, unknown>[])
        .map((r) => mapObservationDto(r, typeof r.id === 'string' ? (verdictMap.get(r.id) ?? null) : null))
        .filter((o): o is CommunityObservation => o !== null);
      return { observations, serverNowMs };
    },

    async fetchOpenPolls() {
      const [{ data: pollRows }, { data: optRows }, { data: voteRows }, serverNowMs] =
        await Promise.all([
          comm().from('polls').select(POLL_SAFE_SELECT_COLUMNS).order('created_at', { ascending: false }),
          comm().from('poll_options').select('poll_id,option_index,label'),
          comm().from('poll_votes').select('poll_id,option_index'),
          fetchServerNowMs(),
        ]);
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
        if (CommunityRules.isPollOpen(poll, serverNowMs)) {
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
        .filter((o): o is CommunityObservation => o !== null);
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
        out.push({
          id,
          room: typeof r.room === 'string' ? r.room : null,
          section: typeof r.section === 'string' ? r.section : null,
          subject: typeof r.subject === 'string' ? r.subject : null,
          classDate: typeof r.class_date === 'string' ? r.class_date : null,
          startHour: typeof r.start_hour === 'number' ? r.start_hour : null,
          question: typeof r.question === 'string' ? r.question : '',
          status: pollStatusFromWire(typeof r.status === 'string' ? r.status : 'open'),
          options: [],
          totalVotes: typeof r.total_votes === 'number' ? r.total_votes : 0,
          closesAtMs,
          withdrawnAtMs: typeof r.withdrawn_at === 'string' ? parseIsoInstantMs(r.withdrawn_at) : null,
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
      const { data, error } = await comm().rpc('withdraw_observation', {
        p_observation_id: observationId,
        p_mode: mode,
      });
      if (error) return { ok: false, code: error.message, retryable: true };
      const obj = data as Record<string, unknown> | null;
      return obj?.ok === true
        ? { ok: true, id: typeof obj.id === 'string' ? obj.id : null }
        : { ok: false, code: typeof obj?.code === 'string' ? obj.code : 'rejected', retryable: false };
    },

    async withdrawPoll(pollId, mode) {
      const { data, error } = await comm().rpc('withdraw_poll', {
        p_poll_id: pollId,
        p_mode: mode,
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

  // Conflated non-cancelling outbox drain state
  let drainInFlight: Promise<void> | null = null;
  let drainRequestedAgain = false;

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

    const ts = nowMs();
    await db.communityCache.bulkPut([
      {
        key: 'observations',
        dataJson: JSON.stringify(obsSnap.observations),
        serverNowMs: obsSnap.serverNowMs,
        updatedAtMs: ts,
      },
      {
        key: 'polls',
        dataJson: JSON.stringify(pollSnap.polls),
        serverNowMs: pollSnap.serverNowMs,
        updatedAtMs: ts,
      },
    ]);
    return { observations: obsSnap.observations, polls: pollSnap.polls };
  }

  async function reconcileRealtime(): Promise<void> {
    const shouldSubscribe = routeHasCommunity && getVisibility() === 'visible';
    if (shouldSubscribe && !unsubscribeRealtime) {
      if (realtime) {
        unsubscribeRealtime = realtime.subscribe(() => {
          void refreshFeed();
        });
      }
      await refreshFeed();
    } else if (!shouldSubscribe && unsubscribeRealtime) {
      unsubscribeRealtime();
      unsubscribeRealtime = null;
    }
  }

  async function drainPass(): Promise<void> {
    const now = nowMs();
    const rows = await db.communityOutbox
      .where('status')
      .anyOf(['pending', 'frozen'])
      .toArray();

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
      } else if (result.code === 'identity_frozen') {
        await db.communityOutbox.update(row.id, {
          status: 'frozen',
          nextDueAtMs: OutboxPolicy.nextFrozenCheckAt(now, now, now),
          lastError: result.code,
        });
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
      } else {
        // Permanent rejection -> drop + rollback notification
        await db.communityOutbox.delete(row.id);
        options.onOutboxPermanentDrop?.(row.id, result.code);
      }
    }
  }

  async function drainOutbox(): Promise<void> {
    if (drainInFlight) {
      drainRequestedAgain = true;
      return drainInFlight;
    }
    drainInFlight = (async () => {
      try {
        do {
          drainRequestedAgain = false;
          await drainPass();
        } while (drainRequestedAgain);
      } finally {
        drainInFlight = null;
      }
    })();
    return drainInFlight;
  }

  return {
    anchoredServerNowMs,

    undoDeadlineMs(sentAtMs: number): number | null {
      return CommunityRules.undoDeadline(sentAtMs, anchoredServerNowMs());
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
      void drainOutbox();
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
      void drainOutbox();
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
    },
  };
}
