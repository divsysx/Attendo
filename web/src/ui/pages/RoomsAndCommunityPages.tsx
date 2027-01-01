import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  Info,
  MessageSquarePlus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ThumbsDown,
  ThumbsUp,
  Vote,
  X,
} from 'lucide-react';
import {
  CommunityObservationType,
  CommunityReportKind,
  RoomAvailability,
  TimeGrid,
  createSlotQuery,
  dayOfWeekOf,
  nextOrSameDayOfWeek,
  type CommunityObservation,
  type CommunityPoll,
  type DayOfWeek,
  type RoomStatus,
} from '../../core';
import { communityErrorMessage } from '../../data';
import { useApp } from '../AppContext';
import { GroupedSurface, InfoDisclosure } from '../components/Primitives';

const DAY_CODES: ReadonlyArray<{ code: string; dow: DayOfWeek; label: string }> = [
  { code: 'MON', dow: 'MONDAY', label: 'Mon' },
  { code: 'TUE', dow: 'TUESDAY', label: 'Tue' },
  { code: 'WED', dow: 'WEDNESDAY', label: 'Wed' },
  { code: 'THU', dow: 'THURSDAY', label: 'Thu' },
  { code: 'FRI', dow: 'FRIDAY', label: 'Fri' },
  { code: 'SAT', dow: 'SATURDAY', label: 'Sat' },
];

const HOURS = TimeGrid.startHours;

function roomStatusLabel(status: RoomStatus): string {
  if (status.isFree) {
    return status.freeUntilHour === TimeGrid.LAST_END_HOUR
      ? 'Free for the rest of the day'
      : `Free until ${TimeGrid.hourLabel(status.freeUntilHour!)}`;
  }
  return status.busyUntilHour === TimeGrid.LAST_END_HOUR
    ? 'In use all day'
    : `In use · Free at ${TimeGrid.hourLabel(status.busyUntilHour!)}`;
}

function reportKindLabel(kind: string): string {
  switch (kind) {
    case CommunityReportKind.ROOM_OCCUPIED_DESPITE_FREE:
      return 'Room occupied';
    case CommunityReportKind.ROOM_FREE_DESPITE_BUSY:
      return 'Room free';
    case CommunityReportKind.CLASS_CANCELLED:
      return 'Class cancelled';
    case CommunityReportKind.CLASS_ROOM_CHANGED:
      return 'Room changed';
    case CommunityReportKind.CLASS_MOVED:
    case CommunityReportKind.CLASS_MOVED_HERE:
      return 'Class moved';
    case CommunityReportKind.CLASS_TIME_CHANGED:
      return 'Class time changed';
    case CommunityReportKind.EXTRA_CLASS:
      return 'Extra class';
    default:
      return kind
        .toLowerCase()
        .replace(/_/g, ' ')
        .replace(/^\w/, (c) => c.toUpperCase());
  }
}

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
  isOwn,
  canUndo,
  onVerify,
  onWithdraw,
}: {
  obs: CommunityObservation;
  isOwn: boolean;
  canUndo: boolean;
  onVerify?: (verdict: boolean) => Promise<void>;
  onWithdraw?: (mode: 'undo' | 'withdraw') => Promise<void>;
}) {
  const canReview = !isOwn && obs.myVerdict === null && Boolean(onVerify);
  const verifications = obs.verificationCount ?? 0;
  const disputes = obs.disputeCount ?? 0;

  return (
    <article className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5 text-xs">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="font-semibold text-[var(--ink-primary)]">
            {reportKindLabel(obs.kind)}
            {obs.room ? ` · Room ${obs.room}` : ''}
          </p>
          {isOwn && <p className="mt-0.5 text-[11px] text-[var(--ink-muted)]">Your report</p>}
          {obs.note && <p className="mt-1 text-[var(--ink-muted)]">{obs.note}</p>}
        </div>
        <span className="rounded bg-[var(--bg-surface-subtle)] px-2 py-0.5 text-[10px] font-medium uppercase text-[var(--ink-muted)]">
          {obs.status}
        </span>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {canReview ? (
          <>
            <button
              type="button"
              aria-label="Mark report accurate"
              onClick={() => void onVerify?.(true)}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-md border border-[var(--border-hairline)] px-2.5 text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)]"
            >
              <ThumbsUp className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="tabular-nums">{obs.verificationCount}</span>
            </button>

            <button
              type="button"
              aria-label="Mark report not right"
              onClick={() => void onVerify?.(false)}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-md border border-[var(--border-hairline)] px-2.5 text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)]"
            >
              <ThumbsDown className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="tabular-nums">{obs.disputeCount}</span>
            </button>
          </>
        ) : (
          <span className="tabular-nums text-[11px] text-[var(--ink-muted)]">
            {!isOwn && obs.myVerdict === true
              ? 'You marked this accurate'
              : !isOwn && obs.myVerdict === false
                ? 'You marked this not right'
                : null}
            {!isOwn && obs.myVerdict !== null && (verifications > 0 || disputes > 0)
              ? ' · '
              : ''}
            {verifications > 0 || disputes > 0
              ? `${verifications} accurate · ${disputes} disputed`
              : isOwn
                ? 'No reviews yet'
                : null}
          </span>
        )}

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
  isOwn,
  canUndo,
  onVote,
  onWithdraw,
}: {
  poll: CommunityPoll;
  isOwn: boolean;
  canUndo: boolean;
  onVote?: (optionIndex: number) => Promise<void>;
  onWithdraw?: (mode: 'undo' | 'withdraw') => Promise<void>;
}) {
  const canVote = !isOwn && poll.myVote === null && Boolean(onVote);

  return (
    <article className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5 text-xs">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="font-semibold text-[var(--ink-primary)]">{poll.question}</p>
          {isOwn && <p className="mt-0.5 text-[11px] text-[var(--ink-muted)]">Your poll</p>}
        </div>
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
        {poll.options.map((opt) =>
          canVote ? (
            <button
              key={opt.optionIndex}
              type="button"
              onClick={() => void onVote?.(opt.optionIndex)}
              className="flex min-h-[36px] w-full items-center justify-between rounded-lg border border-[var(--border-hairline)] px-3 text-left text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)]"
            >
              <span>{opt.label}</span>
              <span className="tabular-nums text-[var(--ink-muted)]">{opt.count}</span>
            </button>
          ) : (
            <div
              key={opt.optionIndex}
              className={`flex min-h-[36px] w-full items-center justify-between rounded-lg border px-3 text-left ${
                poll.myVote === opt.optionIndex
                  ? 'border-transparent bg-[var(--accent-tint)] font-semibold text-[var(--ink-primary)]'
                  : 'border-[var(--border-hairline)] text-[var(--ink-primary)]'
              }`}
            >
              <span>
                {opt.label}
                {poll.myVote === opt.optionIndex && (
                  <span className="ml-1.5 text-[11px] font-normal text-[var(--ink-muted)]">
                    · your vote
                  </span>
                )}
              </span>
              <span className="tabular-nums text-[var(--ink-muted)]">{opt.count}</span>
            </div>
          ),
        )}
      </div>
    </article>
  );
}

export function RoomsPage() {
  useCommunityRealtimeDemand();

  const { room: paramRoom } = useParams<{ room: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const detailRef = useRef<HTMLDivElement | null>(null);

  const {
    today,
    nowDate,
    calendar,
    effectiveTermEnd,
    loadingData,
    effectiveTimetable,
    observations,
    polls,
    myReports,
    myPolls,
    outbox,
    services,
    refreshCommunity,
    removeCommunityObservation,
    removeCommunityPoll,
    showToast,
  } = useApp();

  const todayDow = dayOfWeekOf(today);
  const defaultDow = todayDow === 'SUNDAY' ? 'MONDAY' : todayDow;
  const nowHour = Math.min(TimeGrid.LAST_START_HOUR, Math.max(TimeGrid.FIRST_START_HOUR, nowDate.getHours()));

  const selectedDay = parseDayParam(searchParams.get('day'), todayDow);
  const rawHour = Number(searchParams.get('hour'));
  const selectedHour = TimeGrid.isValidStartHour(rawHour) ? rawHour : nowHour;

  const [searchQuery, setSearchQuery] = useState('');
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

  useEffect(() => {
    if (!reportOpen && !pollOpen) return;
    function onEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setReportOpen(false);
        setPollOpen(false);
      }
    }
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [reportOpen, pollOpen]);

  const isNonTeachingDay = !calendar.isTeachingDay(today);

  function updateFilter(nextDay: DayOfWeek, nextHour: number) {
    setSearchParams({ day: dayCodeOf(nextDay), hour: String(nextHour) }, { replace: true });
  }

  const statuses = useMemo(() => {
    if (!effectiveTimetable) return [];
    const all = RoomAvailability.statusesAt(
      effectiveTimetable.bookings,
      createSlotQuery(selectedDay, selectedHour),
    );
    const q = searchQuery.trim().toLowerCase();
    if (!q) return all;
    return all.filter(
      (s) => s.room.toLowerCase().includes(q) || s.summary.toLowerCase().includes(q) ||
        roomStatusLabel(s).toLowerCase().includes(q),
    );
  }, [effectiveTimetable, selectedDay, selectedHour, searchQuery]);

  const freeStatuses = useMemo(() => statuses.filter((s) => s.isFree), [statuses]);
  const busyStatuses = useMemo(() => statuses.filter((s) => !s.isFree), [statuses]);

  // Per-room occupied hours for the 10-hour capsule strip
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

  const activeRoomStatus = paramRoom ? statuses.find(s => s.room === paramRoom) : statuses[0];
  const activeRoom = activeRoomStatus?.room ?? null;

  // Weekly schedule for the active room
  const weeklyRoomSchedule = useMemo(() => {
    if (!activeRoom || !effectiveTimetable) return [];
    return DAY_CODES.map((d) => {
      const bookings = effectiveTimetable.bookings
        .filter((b) => b.room === activeRoom && b.dayOfWeek === d.dow)
        .sort((a, b) => a.startHour - b.startHour);
      return { day: d, bookings };
    }).filter((entry) => entry.bookings.length > 0);
  }, [activeRoom, effectiveTimetable]);

  const myReportIds = useMemo(() => new Set(myReports.map((r) => r.id)), [myReports]);
  const myPollIds = useMemo(() => new Set(myPolls.map((p) => p.id)), [myPolls]);

  const roomObservations = useMemo(
    () => observations.filter(o => activeRoom && o.room === activeRoom),
    [observations, activeRoom],
  );
  const roomPolls = useMemo(
    () => polls.filter(p => activeRoom && p.room === activeRoom),
    [polls, activeRoom],
  );

  const anchoredNow = services.communityStore?.anchoredServerNowMs() ?? null;
  const isAtNow = selectedDay === defaultDow && selectedHour === nowHour;

  // A picked weekday means its next occurrence, including today. A deferred
  // rollover can leave the old semester without a matching timetable bundle.
  const queryDate = searchParams.has('day') ? nextOrSameDayOfWeek(today, selectedDay) : today;
  if (loadingData) return <p role="status">Loading…</p>;
  if (today > effectiveTermEnd || queryDate > effectiveTermEnd) {
    const end = new Date(effectiveTermEnd).toLocaleDateString('en-GB', {
      day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
    });
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold tracking-tight text-[var(--ink-primary)]">Rooms</h1>
        <GroupedSurface className="p-4 text-sm text-[var(--ink-muted)]">
          <p>Semester ended on {end}.</p>
          {today <= effectiveTermEnd && (
            <button
              type="button"
              onClick={() => setSearchParams({}, { replace: true })}
              className="mt-2 inline-flex min-h-11 items-center gap-2 font-medium text-[var(--ink-primary)]"
            >
              <RotateCcw className="h-4 w-4" aria-hidden="true" /> Back to now
            </button>
          )}
        </GroupedSurface>
      </div>
    );
  }

  function renderRoomRow(st: (typeof statuses)[number]) {
    const occ = occupiedByRoom.get(st.room) ?? new Set<number>();
    const selected = st.room === activeRoom;
    return (
      <li key={st.room}>
        <button
          type="button"
          onClick={() => {
            navigate(
              `/rooms/${encodeURIComponent(st.room)}?day=${dayCodeOf(selectedDay)}&hour=${selectedHour}`,
            );
            if (typeof window !== 'undefined' && window.innerWidth < 1024) {
              detailRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
          }}
          className={`w-full px-4 py-3 text-left transition-colors hover:bg-[var(--bg-surface-interactive)] ${
            selected ? 'bg-[var(--accent-tint)]/60' : ''
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="min-w-0 text-sm font-semibold [overflow-wrap:anywhere] text-[var(--ink-primary)]">{st.room}</span>
            <span
              className={`shrink-0 rounded-md px-2 py-0.5 text-xs font-medium whitespace-nowrap tabular-nums ${
                st.isFree ? 'band-full' : 'band-cancelled'
              }`}
            >
              {roomStatusLabel(st)}
            </span>
          </div>

          {/* Like the badge, the strip describes the selected weekday's regular timetable. */}
          <div
            role="img"
            aria-label={`8 AM to 6 PM availability for ${st.room}`}
            className="mt-1.5 grid h-3.5 w-full grid-cols-10 items-center gap-1 px-px"
          >
            {HOURS.map((h) => {
              const booked = occ.has(h);
              return (
                <span
                  key={h}
                  title={`${TimeGrid.hourLabel(h)}: ${booked ? 'Booked' : 'Free'}`}
                  className={`room-hour ${booked ? 'band-cancelled' : 'band-full'} ${
                    h === selectedHour ? 'room-hour-selected' : ''
                  }`}
                />
              );
            })}
          </div>
        </button>
      </li>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--ink-primary)]">Rooms</h1>
          <p className="text-xs text-[var(--ink-muted)]">
            Free rooms and live campus observations.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {!isAtNow && (
            <button
              type="button"
              onClick={() => updateFilter(defaultDow, nowHour)}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--ink-primary)]"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Back to now
            </button>
          )}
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

      {isNonTeachingDay && (
        <div
          role="note"
          className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-2.5 text-xs text-[var(--ink-muted)]"
        >
          Today is a non-teaching day — regular timetable room bookings may not apply.
        </div>
      )}

      {/* 3-swatch capsule legend */}
      {legendOpen && (
        <div className="flex flex-wrap items-center gap-4 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-2.5 text-xs text-[var(--ink-muted)]">
          <span className="inline-flex items-center gap-1.5">
            <span className="room-hour band-full w-[18px]" /> Free
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="room-hour band-cancelled w-[18px]" /> Booked
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-[18px] rounded-[4px] border-[1.5px] border-[var(--accent-primary)]" />
            Selected hour
          </span>
          <span>Each block shows one hour, from 8 AM to 6 PM.</span>
        </div>
      )}

      {/* Search + Day & Hour URL-synced filters */}
      <GroupedSurface className="space-y-3 p-4">
        <div className="relative">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--ink-muted)]"
            aria-hidden="true"
          />
          <input
            type="search"
            aria-label="Find a room"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Find a room…"
            className="min-h-[40px] w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] py-2 pr-3 pl-9 text-sm text-[var(--ink-primary)]"
          />
        </div>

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

        <div className="grid grid-cols-5 gap-1.5 lg:grid-cols-10" role="group" aria-label="Hour filter">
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
        <div className="space-y-4">
          {statuses.length === 0 ? (
            <GroupedSurface>
              <p className="p-4 text-xs text-[var(--ink-muted)]">No matching rooms found.</p>
            </GroupedSurface>
          ) : (
            <>
              <GroupedSurface title={`Free · ${freeStatuses.length}`}>
                {freeStatuses.length === 0 ? (
                  <p className="p-4 text-xs text-[var(--ink-muted)]">No free rooms at this hour.</p>
                ) : (
                  <ul className="divide-y divide-[var(--border-hairline)]">
                    {freeStatuses.map(renderRoomRow)}
                  </ul>
                )}
              </GroupedSurface>

              {busyStatuses.length > 0 && (
                <GroupedSurface title={`In use · ${busyStatuses.length}`}>
                  <ul className="divide-y divide-[var(--border-hairline)]">
                    {busyStatuses.map(renderRoomRow)}
                  </ul>
                </GroupedSurface>
              )}
            </>
          )}
        </div>

        {/* Right detail pane */}
        <div ref={detailRef} className="space-y-4">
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
                <p className="text-xs text-[var(--ink-muted)]">{roomStatusLabel(activeRoomStatus)}</p>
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
                    const deadline =
                      services.communityStore?.undoDeadlineMs(obs.createdAtMs) ?? null;
                    const canUndo =
                      deadline !== null && anchoredNow !== null && anchoredNow < deadline;
                    const isMine = myReportIds.has(obs.id);
                    return (
                      <ObservationCard
                        key={obs.id}
                        obs={obs}
                        isOwn={isMine}
                        canUndo={canUndo}
                        onVerify={
                          isMine
                            ? undefined
                            : async (verdict) => {
                                const res = await services.communityTransport?.verify(
                                  obs.id,
                                  verdict,
                                );
                                await refreshCommunity();
                                if (res && !res.ok) {
                                  showToast(communityErrorMessage(res.code, 'verdict'));
                                }
                              }
                        }
                        onWithdraw={
                          isMine
                            ? async (mode) => {
                                const res = await services.communityTransport?.withdrawObservation(
                                  obs.id,
                                  mode,
                                );
                                if (!res?.ok) {
                                  await refreshCommunity();
                                  showToast(communityErrorMessage(res?.code, 'withdraw'));
                                  return;
                                }
                                removeCommunityObservation(obs.id);
                                await refreshCommunity();
                                showToast(
                                  mode === 'undo' ? 'Report undone' : 'Report withdrawn',
                                );
                              }
                            : undefined
                        }
                      />
                    );
                  })}
                  {roomPolls.map((poll) => {
                    const deadline =
                      typeof poll.createdAtMs === 'number'
                        ? (services.communityStore?.undoDeadlineMs(poll.createdAtMs) ?? null)
                        : null;
                    const canUndo =
                      deadline !== null && anchoredNow !== null && anchoredNow < deadline;
                    const isMine = myPollIds.has(poll.id);
                    return (
                      <PollCard
                        key={poll.id}
                        poll={poll}
                        isOwn={isMine}
                        canUndo={canUndo}
                        onVote={
                          isMine
                            ? undefined
                            : async (idx) => {
                                const res = await services.communityTransport?.castVote(
                                  poll.id,
                                  idx,
                                );
                                await refreshCommunity();
                                if (res && !res.ok) {
                                  showToast(communityErrorMessage(res.code, 'poll'));
                                }
                              }
                        }
                        onWithdraw={
                          isMine
                            ? async (mode) => {
                                const res = await services.communityTransport?.withdrawPoll(
                                  poll.id,
                                  mode,
                                );
                                if (!res?.ok) {
                                  await refreshCommunity();
                                  showToast(communityErrorMessage(res?.code, 'withdraw'));
                                  return;
                                }
                                removeCommunityPoll(poll.id);
                                await refreshCommunity();
                                showToast(mode === 'undo' ? 'Poll undone' : 'Poll withdrawn');
                              }
                            : undefined
                        }
                      />
                    );
                  })}
                </div>
              )}
            </div>
          </GroupedSurface>

          {/* Full weekly schedule for the selected room */}
          {activeRoom && weeklyRoomSchedule.length > 0 && (
            <GroupedSurface title="Weekly schedule">
              <div className="divide-y divide-[var(--border-hairline)]">
                {weeklyRoomSchedule.map(({ day, bookings }) => (
                  <div key={day.code} className="px-4 py-2.5 text-xs">
                    <p className="font-semibold text-[var(--ink-primary)]">{day.label}</p>
                    <ul className="mt-1 space-y-1 text-[var(--ink-muted)]">
                      {bookings.map((b, idx) => (
                        <li
                          key={`${b.startHour}-${b.subject}-${idx}`}
                          className="flex items-center justify-between gap-2"
                        >
                          <span className="truncate">
                            {b.subject}
                            {b.section ? ` · ${b.section}` : ''}
                          </span>
                          <span className="tabular-nums shrink-0">
                            {TimeGrid.rangeLabel(b.startHour, b.units)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            </GroupedSurface>
          )}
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
                const itemId = await services.communityStore?.enqueueReport({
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
                const queued = itemId ? await services.db.communityOutbox.get(itemId) : undefined;
                await refreshCommunity();
                setReportNote('');
                setReportOpen(false);
                if (
                  queued &&
                  (queued.status === 'failed' ||
                    queued.status === 'frozen' ||
                    queued.status === 'expired_offline') &&
                  queued.lastError
                ) {
                  showToast(communityErrorMessage(queued.lastError, 'report'));
                } else {
                  showToast('Report submitted');
                }
              }}
            >
              <div>
                <label
                  htmlFor="report-kind"
                  className="block text-xs font-medium text-[var(--ink-muted)]"
                >
                  Observation
                </label>
                <select
                  id="report-kind"
                  value={reportKind}
                  onChange={(e) => setReportKind(e.target.value as CommunityReportKind)}
                  className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)]"
                >
                  <option value={CommunityReportKind.ROOM_OCCUPIED_DESPITE_FREE}>
                    Room occupied
                  </option>
                  <option value={CommunityReportKind.ROOM_FREE_DESPITE_BUSY}>Room free</option>
                  <option value={CommunityReportKind.CLASS_CANCELLED}>Class cancelled</option>
                  <option value={CommunityReportKind.CLASS_ROOM_CHANGED}>Room changed</option>
                </select>
              </div>
              <div>
                <label
                  htmlFor="report-note"
                  className="block text-xs font-medium text-[var(--ink-muted)]"
                >
                  Note (optional)
                </label>
                <input
                  id="report-note"
                  type="text"
                  value={reportNote}
                  onChange={(e) => setReportNote(e.target.value)}
                  placeholder="Optional note"
                  className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)]"
                />
              </div>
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
                const itemId = await services.communityStore?.enqueuePoll({
                  room: activeRoom,
                  section: null,
                  subject: null,
                  classDate: today,
                  startHour: selectedHour,
                  question: pollQuestion.trim(),
                  options: [pollOpt1.trim() || 'Yes', pollOpt2.trim() || 'No'],
                });
                const queued = itemId ? await services.db.communityOutbox.get(itemId) : undefined;
                await refreshCommunity();
                setPollQuestion('');
                setPollOpen(false);
                if (
                  queued &&
                  (queued.status === 'failed' ||
                    queued.status === 'frozen' ||
                    queued.status === 'expired_offline') &&
                  queued.lastError
                ) {
                  showToast(communityErrorMessage(queued.lastError, 'poll'));
                } else {
                  showToast('Poll created');
                }
              }}
            >
              <div>
                <label
                  htmlFor="poll-question"
                  className="block text-xs font-medium text-[var(--ink-muted)]"
                >
                  Question
                </label>
                <input
                  id="poll-question"
                  type="text"
                  required
                  value={pollQuestion}
                  onChange={(e) => setPollQuestion(e.target.value)}
                  placeholder="Ask a quick question…"
                  className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)]"
                />
              </div>
              <div>
                <label
                  htmlFor="poll-opt1"
                  className="block text-xs font-medium text-[var(--ink-muted)]"
                >
                  Option 1
                </label>
                <input
                  id="poll-opt1"
                  type="text"
                  value={pollOpt1}
                  onChange={(e) => setPollOpt1(e.target.value)}
                  placeholder="Option 1"
                  className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)]"
                />
              </div>
              <div>
                <label
                  htmlFor="poll-opt2"
                  className="block text-xs font-medium text-[var(--ink-muted)]"
                >
                  Option 2
                </label>
                <input
                  id="poll-opt2"
                  type="text"
                  value={pollOpt2}
                  onChange={(e) => setPollOpt2(e.target.value)}
                  placeholder="Option 2"
                  className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)]"
                />
              </div>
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
    removeCommunityObservation,
    removeCommunityPoll,
    cancelOutboxItem,
    showToast,
  } = useApp();

  const anchoredNow = services.communityStore?.anchoredServerNowMs() ?? null;
  const [draining, setDraining] = useState(false);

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
      <GroupedSurface title="Reputation" bodyClassName="space-y-3 p-4">
        <div className="flex items-center justify-between text-sm">
          <span className="text-[var(--ink-muted)]">Trust score</span>
          <span className="tabular-nums font-semibold text-[var(--ink-primary)]">
            {reputation ? reputation.score : '—'}
          </span>
        </div>
        {reputation?.restricted && (
          <p className="flex items-center gap-1.5 text-xs text-[var(--error-fg)]">
            <ShieldAlert className="h-4 w-4" aria-hidden="true" />
            Reporting is temporarily restricted on this account.
          </p>
        )}
        <div className="border-t border-[var(--border-hairline)] pt-2">
          <InfoDisclosure
            label="Privacy & reporting ID"
            text="Room reports and polls are attributed only to an internal anonymous reporting ID tied to your Attendo account. Other students never see your name or GitHub profile."
            header={
              <span className="text-xs font-medium text-[var(--ink-muted)]">
                Privacy &amp; reporting ID
              </span>
            }
          />
        </div>
      </GroupedSurface>

      {/* Queued Outbox */}
      {outbox.length > 0 && (
        <GroupedSurface
          title="Queued offline"
          action={
            <button
              type="button"
              disabled={draining}
              onClick={async () => {
                setDraining(true);
                try {
                  await services.communityStore?.drainOutbox();
                  await refreshCommunity();
                  showToast('Retried queued submissions');
                } finally {
                  setDraining(false);
                }
              }}
              className="inline-flex items-center gap-1 text-xs font-medium text-[var(--ink-primary)] disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${draining ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              Retry now
            </button>
          }
        >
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
                    <p className="text-[var(--error-fg)]">
                      {communityErrorMessage(
                        item.lastError,
                        item.kind === 'poll' ? 'poll' : 'report',
                      )}
                    </p>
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
                  isOwn
                  canUndo={canUndo}
                  onWithdraw={async (mode) => {
                    const res = await services.communityTransport?.withdrawObservation(
                      obs.id,
                      mode,
                    );
                    if (!res?.ok) {
                      await refreshCommunity();
                      showToast(communityErrorMessage(res?.code, 'withdraw'));
                      return;
                    }
                    removeCommunityObservation(obs.id);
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
                  isOwn
                  canUndo={canUndo}
                  onWithdraw={async (mode) => {
                    const res = await services.communityTransport?.withdrawPoll(poll.id, mode);
                    if (!res?.ok) {
                      await refreshCommunity();
                      showToast(communityErrorMessage(res?.code, 'withdraw'));
                      return;
                    }
                    removeCommunityPoll(poll.id);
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
