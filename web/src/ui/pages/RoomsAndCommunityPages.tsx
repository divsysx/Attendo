import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Info, MessageSquarePlus, ShieldAlert, ThumbsDown, ThumbsUp, Vote, X } from 'lucide-react';
import {
  CommunityObservationType,
  CommunityReportKind,
  RoomAvailability,
  TimeGrid,
  createSlotQuery,
  dayOfWeekOf,
  type CommunityObservation,
  type CommunityPoll,
  type DayOfWeek,
} from '../../core';
import { useApp } from '../AppContext';
import { GroupedSurface } from '../components/Primitives';

const DAY_CODES: ReadonlyArray<{ code: string; dow: DayOfWeek; label: string }> = [
  { code: 'MON', dow: 'MONDAY', label: 'Mon' },
  { code: 'TUE', dow: 'TUESDAY', label: 'Tue' },
  { code: 'WED', dow: 'WEDNESDAY', label: 'Wed' },
  { code: 'THU', dow: 'THURSDAY', label: 'Thu' },
  { code: 'FRI', dow: 'FRIDAY', label: 'Fri' },
  { code: 'SAT', dow: 'SATURDAY', label: 'Sat' },
];

const HOURS = [9, 10, 11, 12, 13, 14, 15, 16, 17] as const;

function parseDayParam(raw: string | null, fallbackDow: DayOfWeek): DayOfWeek {
  if (!raw) return fallbackDow === 'SUNDAY' ? 'MONDAY' : fallbackDow;
  const upper = raw.toUpperCase();
  const match = DAY_CODES.find((d) => d.code === upper || d.dow === upper);
  return match?.dow ?? (fallbackDow === 'SUNDAY' ? 'MONDAY' : fallbackDow);
}

function dayCodeOf(dow: DayOfWeek): string {
  return DAY_CODES.find((d) => d.dow === dow)?.code ?? 'MON';
}

function useCommunityRealtimeDemand() {
  const { services, refreshCommunity } = useApp();

  useEffect(() => {
    const store = services.communityStore;
    if (!store) return;

    void store.setRealtimeDemand(true);
    void refreshCommunity();

    const onVisibility = () => {
      void store.handleVisibilityChange();
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      void store.setRealtimeDemand(false);
    };
  }, [refreshCommunity, services.communityStore]);
}

function ObservationCard({
  obs,
  canUndo,
  onVerify,
  onWithdraw,
}: {
  obs: CommunityObservation;
  canUndo: boolean;
  onVerify: (verdict: boolean) => Promise<void>;
  onWithdraw?: (mode: 'undo' | 'withdraw') => Promise<void>;
}) {
  return (
    <article className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5 text-xs">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="font-semibold text-[var(--ink-primary)]">
            {obs.kind.replace(/_/g, ' ')}
            {obs.room ? ` · Room ${obs.room}` : ''}
          </p>
          {obs.note && <p className="mt-1 text-[var(--ink-muted)]">{obs.note}</p>}
        </div>
        <span className="rounded bg-[var(--bg-surface-subtle)] px-2 py-0.5 text-[10px] font-medium uppercase text-[var(--ink-muted)]">
          {obs.status}
        </span>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void onVerify(true)}
          className={`inline-flex min-h-[34px] items-center gap-1 rounded-md border px-2.5 ${
            obs.myVerdict === true
              ? 'band-full border-transparent'
              : 'border-[var(--border-hairline)] text-[var(--ink-primary)]'
          }`}
        >
          <ThumbsUp className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="tabular-nums">{obs.verificationCount}</span>
        </button>

        <button
          type="button"
          onClick={() => void onVerify(false)}
          className={`inline-flex min-h-[34px] items-center gap-1 rounded-md border px-2.5 ${
            obs.myVerdict === false
              ? 'band-absent border-transparent'
              : 'border-[var(--border-hairline)] text-[var(--ink-primary)]'
          }`}
        >
          <ThumbsDown className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="tabular-nums">{obs.disputeCount}</span>
        </button>

        {onWithdraw && (
          <button
            type="button"
            onClick={() => void onWithdraw(canUndo ? 'undo' : 'withdraw')}
            className="ml-auto rounded-md border border-[var(--border-hairline)] px-2.5 py-1 text-[11px] font-medium text-[var(--ink-primary)]"
          >
            {canUndo ? 'Undo' : 'Withdraw'}
          </button>
        )}
      </div>
    </article>
  );
}

function PollCard({
  poll,
  canUndo,
  onVote,
  onWithdraw,
}: {
  poll: CommunityPoll;
  canUndo: boolean;
  onVote: (optionIndex: number) => Promise<void>;
  onWithdraw?: (mode: 'undo' | 'withdraw') => Promise<void>;
}) {
  return (
    <article className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5 text-xs">
      <div className="flex items-start justify-between gap-2">
        <p className="font-semibold text-[var(--ink-primary)]">{poll.question}</p>
        {onWithdraw && (
          <button
            type="button"
            onClick={() => void onWithdraw(canUndo ? 'undo' : 'withdraw')}
            className="shrink-0 rounded-md border border-[var(--border-hairline)] px-2 py-0.5 text-[11px] text-[var(--ink-primary)]"
          >
            {canUndo ? 'Undo' : 'Withdraw'}
          </button>
        )}
      </div>

      <div className="mt-2.5 space-y-1.5">
        {poll.options.map((opt) => (
          <button
            key={opt.optionIndex}
            type="button"
            onClick={() => void onVote(opt.optionIndex)}
            className={`flex min-h-[36px] w-full items-center justify-between rounded-lg border px-3 text-left ${
              poll.myVote === opt.optionIndex
                ? 'border-transparent bg-[var(--accent-tint)] font-semibold text-[var(--ink-primary)]'
                : 'border-[var(--border-hairline)] text-[var(--ink-primary)]'
            }`}
          >
            <span>{opt.label}</span>
            <span className="tabular-nums text-[var(--ink-muted)]">{opt.count}</span>
          </button>
        ))}
      </div>
    </article>
  );
}

export function RoomsPage() {
  useCommunityRealtimeDemand();

  const { room: paramRoom } = useParams<{ room: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();

  const {
    today,
    calendar,
    effectiveTimetable,
    observations,
    polls,
    outbox,
    services,
    refreshCommunity,
    showToast,
  } = useApp();

  const todayDow = dayOfWeekOf(today);
  const selectedDay = parseDayParam(searchParams.get('day'), todayDow);
  const rawHour = Number(searchParams.get('hour'));
  const selectedHour = Number.isInteger(rawHour) && rawHour >= 9 && rawHour <= 17 ? rawHour : 10;

  const [legendOpen, setLegendOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [reportKind, setReportKind] = useState<CommunityReportKind>(
    CommunityReportKind.ROOM_OCCUPIED_DESPITE_FREE,
  );
  const [reportNote, setReportNote] = useState('');

  const [pollOpen, setPollOpen] = useState(false);
  const [pollQuestion, setPollQuestion] = useState('');
  const [pollOpt1, setPollOpt1] = useState('Yes');
  const [pollOpt2, setPollOpt2] = useState('No');

  const isNonTeachingDay = !calendar.isTeachingDay(today);

  function updateFilter(nextDay: DayOfWeek, nextHour: number) {
    setSearchParams({ day: dayCodeOf(nextDay), hour: String(nextHour) }, { replace: true });
  }

  const statuses = useMemo(() => {
    if (!effectiveTimetable) return [];
    return RoomAvailability.statusesAt(
      effectiveTimetable.bookings,
      createSlotQuery(selectedDay, selectedHour),
    );
  }, [effectiveTimetable, selectedDay, selectedHour]);

  // Per-room occupied hours for the 9-hour capsule strip
  const occupiedByRoom = useMemo(() => {
    const map = new Map<string, Set<number>>();
    if (!effectiveTimetable) return map;
    for (const b of effectiveTimetable.bookings) {
      if (b.dayOfWeek !== selectedDay || !b.room) continue;
      let set = map.get(b.room);
      if (!set) {
        set = new Set<number>();
        map.set(b.room, set);
      }
      for (let h = b.startHour; h < b.endHour; h++) set.add(h);
    }
    return map;
  }, [effectiveTimetable, selectedDay]);

  const activeRoom = paramRoom ?? statuses[0]?.room ?? null;
  const activeRoomStatus = statuses.find((s) => s.room === activeRoom) ?? null;

  const roomObservations = useMemo(
    () => observations.filter((o) => !activeRoom || o.room === activeRoom),
    [observations, activeRoom],
  );
  const roomPolls = useMemo(
    () => polls.filter((p) => !activeRoom || p.room === activeRoom),
    [polls, activeRoom],
  );

  const anchoredNow = services.communityStore?.anchoredServerNowMs() ?? null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--ink-primary)]">
            Room radar
          </h1>
          <p className="text-xs text-[var(--ink-muted)]">
            Free rooms and live campus observations.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Link
            to="/community"
            className="inline-flex min-h-[40px] items-center whitespace-nowrap rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--ink-primary)]"
          >
            My reports &amp; polls
          </Link>
          <button
            type="button"
            aria-label="Capsule strip legend"
            aria-expanded={legendOpen}
            onClick={() => setLegendOpen((v) => !v)}
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
          >
            <Info className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* 3-swatch capsule legend */}
      {legendOpen && (
        <div className="flex flex-wrap items-center gap-4 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-2.5 text-xs text-[var(--ink-muted)]">
          <span className="inline-flex items-center gap-1.5">
            <span className="band-full inline-block h-2.5 w-5 rounded-full" /> Free
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="band-cancelled inline-block h-2.5 w-5 rounded-full" /> Booked
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-5 rounded-full border-2 border-[var(--ink-primary)]" />{' '}
            Selected hour
          </span>
        </div>
      )}

      {/* Day & Hour URL-synced filters */}
      <GroupedSurface className="space-y-3 p-4">
        <div className="grid grid-cols-6 gap-1.5" role="group" aria-label="Day filter">
          {DAY_CODES.map((d) => (
            <button
              key={d.code}
              type="button"
              aria-pressed={selectedDay === d.dow}
              onClick={() => updateFilter(d.dow, selectedHour)}
              className={`min-h-[40px] rounded-lg border px-2 text-xs font-medium ${
                selectedDay === d.dow
                  ? 'border-transparent bg-[var(--accent-primary)] text-[var(--accent-on-primary)]'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--ink-primary)]'
              }`}
            >
              {d.label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-9" role="group" aria-label="Hour filter">
          {HOURS.map((h) => (
            <button
              key={h}
              type="button"
              aria-pressed={selectedHour === h}
              onClick={() => updateFilter(selectedDay, h)}
              className={`tabular-nums min-h-[40px] whitespace-nowrap rounded-lg border px-2 text-xs font-medium ${
                selectedHour === h
                  ? 'border-transparent bg-[var(--accent-primary)] text-[var(--accent-on-primary)]'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--ink-muted)]'
              }`}
            >
              {TimeGrid.hourLabel(h)}
            </button>
          ))}
        </div>
      </GroupedSurface>

      {/* Desktop master-detail split */}
      <div className="grid gap-5 lg:grid-cols-[1fr_360px] lg:items-start">
        <GroupedSurface title={`Rooms (${statuses.length})`}>
          {statuses.length === 0 ? (
            <p className="p-4 text-xs text-[var(--ink-muted)]">No rooms found in timetable.</p>
          ) : (
            <ul className="divide-y divide-[var(--border-hairline)]">
              {statuses.map((st) => {
                const occ = occupiedByRoom.get(st.room) ?? new Set<number>();
                const selected = st.room === activeRoom;
                return (
                  <li key={st.room}>
                    <button
                      type="button"
                      onClick={() =>
                        navigate(
                          `/rooms/${encodeURIComponent(st.room)}?day=${dayCodeOf(selectedDay)}&hour=${selectedHour}`,
                        )
                      }
                      className={`w-full px-4 py-3 text-left transition-colors hover:bg-[var(--bg-surface-interactive)] ${
                        selected ? 'bg-[var(--accent-tint)]/60' : ''
                      }`}
                    >
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-sm font-semibold text-[var(--ink-primary)]">
                          {st.room}
                        </span>
                        <span
                          className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                            st.isFree ? 'band-full' : 'band-cancelled'
                          }`}
                        >
                          {st.isFree ? 'Free' : 'Booked'}
                        </span>
                      </div>

                      {/* 9-hour (9–18) rounded capsule strip (hidden on non-teaching days) */}
                      {!isNonTeachingDay && (
                        <div
                          aria-label={`9 AM to 6 PM availability for ${st.room}`}
                          className="mt-2 grid grid-cols-9 gap-1"
                        >
                          {HOURS.map((h) => {
                            const booked = occ.has(h);
                            const isCurrentHour = h === selectedHour;
                            return (
                              <span
                                key={h}
                                title={`${TimeGrid.hourLabel(h)}: ${booked ? 'Booked' : 'Free'}`}
                                className={`h-2.5 rounded-full ${
                                  booked ? 'band-cancelled' : 'band-full'
                                } ${
                                  isCurrentHour
                                    ? 'ring-2 ring-[var(--ink-primary)] ring-offset-1 ring-offset-[var(--bg-surface)]'
                                    : ''
                                }`}
                              />
                            );
                          })}
                        </div>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </GroupedSurface>

        {/* Right detail pane */}
        <div className="space-y-4">
          <GroupedSurface
            title={activeRoom ? `Room ${activeRoom}` : 'Room details'}
            action={
              activeRoom && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setReportOpen(true)}
                    className="inline-flex min-h-[34px] items-center gap-1 rounded-md border border-[var(--border-hairline)] px-2.5 text-xs font-medium text-[var(--ink-primary)]"
                  >
                    <MessageSquarePlus className="h-3.5 w-3.5" aria-hidden="true" />
                    Report
                  </button>
                  <button
                    type="button"
                    onClick={() => setPollOpen(true)}
                    className="inline-flex min-h-[34px] items-center gap-1 rounded-md border border-[var(--border-hairline)] px-2.5 text-xs font-medium text-[var(--ink-primary)]"
                  >
                    <Vote className="h-3.5 w-3.5" aria-hidden="true" />
                    Poll
                  </button>
                </div>
              )
            }
          >
            <div className="space-y-3 p-4">
              {activeRoomStatus && (
                <p className="text-xs text-[var(--ink-muted)]">{activeRoomStatus.summary}</p>
              )}

              {outbox.length > 0 && (
                <p className="tabular-nums rounded-lg bg-[var(--bg-surface-subtle)] px-3 py-2 text-xs text-[var(--ink-muted)]">
                  {outbox.length} queued update{outbox.length === 1 ? '' : 's'} waiting to send
                </p>
              )}

              {roomObservations.length === 0 && roomPolls.length === 0 ? (
                <p className="text-xs text-[var(--ink-muted)]">
                  No active community observations or polls for this room.
                </p>
              ) : (
                <div className="space-y-2.5">
                  {roomObservations.map((obs) => {
                    const deadline = services.communityStore?.undoDeadlineMs(obs.createdAtMs) ?? null;
                    const canUndo =
                      deadline !== null && anchoredNow !== null && anchoredNow < deadline;
                    return (
                      <ObservationCard
                        key={obs.id}
                        obs={obs}
                        canUndo={canUndo}
                        onVerify={async (verdict) => {
                          await services.communityTransport?.verify(obs.id, verdict);
                          await refreshCommunity();
                        }}
                      />
                    );
                  })}
                  {roomPolls.map((poll) => (
                    <PollCard
                      key={poll.id}
                      poll={poll}
                      canUndo={false}
                      onVote={async (idx) => {
                        await services.communityTransport?.castVote(poll.id, idx);
                        await refreshCommunity();
                      }}
                    />
                  ))}
                </div>
              )}
            </div>
          </GroupedSurface>
        </div>
      </div>

      {/* Report Modal */}
      {reportOpen && activeRoom && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Submit room report"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
        >
          <div className="w-full max-w-sm rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-[var(--ink-primary)]">
                Report Room {activeRoom}
              </h2>
              <button
                type="button"
                aria-label="Close report modal"
                onClick={() => setReportOpen(false)}
                className="rounded-md p-1 text-[var(--ink-muted)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form
              className="mt-4 space-y-3"
              onSubmit={async (e) => {
                e.preventDefault();
                await services.communityStore?.enqueueReport({
                  kind: reportKind,
                  room: activeRoom,
                  section: null,
                  subject: null,
                  classDate: today,
                  startHour: selectedHour,
                  payload: {},
                  note: reportNote.trim() || null,
                  observationType: CommunityObservationType.PRESENT,
                });
                await refreshCommunity();
                setReportNote('');
                setReportOpen(false);
                showToast('Report submitted');
              }}
            >
              <select
                value={reportKind}
                onChange={(e) => setReportKind(e.target.value as CommunityReportKind)}
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)]"
              >
                <option value={CommunityReportKind.ROOM_OCCUPIED_DESPITE_FREE}>Room occupied</option>
                <option value={CommunityReportKind.ROOM_FREE_DESPITE_BUSY}>Room free</option>
                <option value={CommunityReportKind.CLASS_CANCELLED}>Class cancelled</option>
                <option value={CommunityReportKind.CLASS_ROOM_CHANGED}>Room changed</option>
              </select>
              <input
                type="text"
                value={reportNote}
                onChange={(e) => setReportNote(e.target.value)}
                placeholder="Optional note"
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)]"
              />
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setReportOpen(false)}
                  className="min-h-[44px] rounded-lg border border-[var(--border-hairline)] px-4 text-sm text-[var(--ink-primary)]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="min-h-[44px] rounded-lg bg-[var(--accent-primary)] px-4 text-sm font-semibold text-[var(--accent-on-primary)]"
                >
                  Submit
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Poll Modal */}
      {pollOpen && activeRoom && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Create room poll"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
        >
          <div className="w-full max-w-sm rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-[var(--ink-primary)]">
                New poll · Room {activeRoom}
              </h2>
              <button
                type="button"
                aria-label="Close poll modal"
                onClick={() => setPollOpen(false)}
                className="rounded-md p-1 text-[var(--ink-muted)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form
              className="mt-4 space-y-3"
              onSubmit={async (e) => {
                e.preventDefault();
                if (!pollQuestion.trim()) return;
                await services.communityStore?.enqueuePoll({
                  room: activeRoom,
                  section: null,
                  subject: null,
                  classDate: today,
                  startHour: selectedHour,
                  question: pollQuestion.trim(),
                  options: [pollOpt1.trim() || 'Yes', pollOpt2.trim() || 'No'],
                });
                await refreshCommunity();
                setPollQuestion('');
                setPollOpen(false);
                showToast('Poll created');
              }}
            >
              <input
                type="text"
                required
                value={pollQuestion}
                onChange={(e) => setPollQuestion(e.target.value)}
                placeholder="Ask a quick question…"
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)]"
              />
              <input
                type="text"
                value={pollOpt1}
                onChange={(e) => setPollOpt1(e.target.value)}
                placeholder="Option 1"
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)]"
              />
              <input
                type="text"
                value={pollOpt2}
                onChange={(e) => setPollOpt2(e.target.value)}
                placeholder="Option 2"
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)]"
              />
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPollOpen(false)}
                  className="min-h-[44px] rounded-lg border border-[var(--border-hairline)] px-4 text-sm text-[var(--ink-primary)]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="min-h-[44px] rounded-lg bg-[var(--accent-primary)] px-4 text-sm font-semibold text-[var(--accent-on-primary)]"
                >
                  Create poll
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export function CommunityPage() {
  useCommunityRealtimeDemand();

  const {
    myReports,
    myPolls,
    reputation,
    outbox,
    services,
    refreshCommunity,
    cancelOutboxItem,
    showToast,
  } = useApp();

  const anchoredNow = services.communityStore?.anchoredServerNowMs() ?? null;

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-[var(--ink-primary)]">
          My reports and polls
        </h1>
        <p className="text-xs text-[var(--ink-muted)]">
          Manage your queued reports, active submissions, and community reputation.
        </p>
      </div>

      {/* Reputation */}
      <GroupedSurface title="Reputation" className="p-4">
        <div className="flex items-center justify-between text-sm">
          <span className="text-[var(--ink-muted)]">Trust score</span>
          <span className="tabular-nums font-semibold text-[var(--ink-primary)]">
            {reputation ? reputation.score : '—'}
          </span>
        </div>
        {reputation?.restricted && (
          <p className="mt-2 flex items-center gap-1.5 text-xs text-[var(--error-fg)]">
            <ShieldAlert className="h-4 w-4" aria-hidden="true" />
            Reporting is temporarily restricted on this account.
          </p>
        )}
      </GroupedSurface>

      {/* Queued Outbox */}
      {outbox.length > 0 && (
        <GroupedSurface title="Queued offline">
          <ul className="divide-y divide-[var(--border-hairline)]">
            {outbox.map((item) => (
              <li
                key={item.id}
                className="flex items-center justify-between gap-3 px-4 py-3 text-xs"
              >
                <div>
                  <p className="font-medium text-[var(--ink-primary)]">
                    {item.kind === 'report' ? 'Queued report' : 'Queued poll'} · {item.status}
                  </p>
                  {item.lastError && (
                    <p className="text-[var(--error-fg)]">{item.lastError}</p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => void cancelOutboxItem(item.id)}
                  className="rounded-md border border-[var(--border-hairline)] px-2.5 py-1 text-xs font-medium text-[var(--ink-primary)]"
                >
                  Cancel report
                </button>
              </li>
            ))}
          </ul>
        </GroupedSurface>
      )}

      {/* My Reports */}
      <GroupedSurface title={`My reports (${myReports.length})`}>
        <div className="space-y-2.5 p-4">
          {myReports.length === 0 ? (
            <p className="text-xs text-[var(--ink-muted)]">No active reports.</p>
          ) : (
            myReports.map((obs) => {
              const deadline = services.communityStore?.undoDeadlineMs(obs.createdAtMs) ?? null;
              const canUndo =
                deadline !== null && anchoredNow !== null && anchoredNow < deadline;
              return (
                <ObservationCard
                  key={obs.id}
                  obs={obs}
                  canUndo={canUndo}
                  onVerify={async (verdict) => {
                    await services.communityTransport?.verify(obs.id, verdict);
                    await refreshCommunity();
                  }}
                  onWithdraw={async (mode) => {
                    await services.communityTransport?.withdrawObservation(obs.id, mode);
                    await refreshCommunity();
                    showToast(mode === 'undo' ? 'Report undone' : 'Report withdrawn');
                  }}
                />
              );
            })
          )}
        </div>
      </GroupedSurface>

      {/* My Polls */}
      <GroupedSurface title={`My polls (${myPolls.length})`}>
        <div className="space-y-2.5 p-4">
          {myPolls.length === 0 ? (
            <p className="text-xs text-[var(--ink-muted)]">No active polls.</p>
          ) : (
            myPolls.map((poll) => {
              const deadline =
                typeof poll.createdAtMs === 'number'
                  ? (services.communityStore?.undoDeadlineMs(poll.createdAtMs) ?? null)
                  : null;
              const canUndo =
                deadline !== null && anchoredNow !== null && anchoredNow < deadline;
              return (
                <PollCard
                  key={poll.id}
                  poll={poll}
                  canUndo={canUndo}
                  onVote={async (idx) => {
                    await services.communityTransport?.castVote(poll.id, idx);
                    await refreshCommunity();
                  }}
                  onWithdraw={async (mode) => {
                    await services.communityTransport?.withdrawPoll(poll.id, mode);
                    await refreshCommunity();
                    showToast(mode === 'undo' ? 'Poll undone' : 'Poll withdrawn');
                  }}
                />
              );
            })
          )}
        </div>
      </GroupedSurface>
    </div>
  );
}
