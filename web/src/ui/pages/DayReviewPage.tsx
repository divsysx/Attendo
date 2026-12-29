import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Plus, X } from 'lucide-react';
import {
  TimeGrid,
  UnitMask,
  addDays,
  dayOfWeekOf,
  type IsoDate,
  type SessionKindName,
} from '../../core';
import { useApp } from '../AppContext';
import {
  GroupedSurface,
  SessionCard,
  formatShortDate,
} from '../components/Primitives';

export function DayReviewPage() {
  const { date: paramDate } = useParams<{ date: string }>();
  const navigate = useNavigate();
  const {
    auth,
    today,
    calendar,
    effectiveTermEnd,
    courseModels,
    sessionModels,
    services,
    reload,
    showToast,
    ensureSessionsForDate,
  } = useApp();

  const date: IsoDate = paramDate && /^\d{4}-\d{2}-\d{2}$/.test(paramDate) ? paramDate : today;
  const heading = useRef<HTMLHeadingElement>(null);
  // Start a dedicated review at the top. Keep focus in the date control when changing days.
  useLayoutEffect(() => {
    window.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  }, []);

  const isFutureDay = date > today;
  const isAfterTermEnd = date > effectiveTermEnd;
  const inTerm = calendar.isWithinTerm(date);

  const [addOpen, setAddOpen] = useState(false);
  const [extraCourseId, setExtraCourseId] = useState<number>(() => courseModels[0]?.id ?? 0);
  const [extraStartHour, setExtraStartHour] = useState(10);
  const [extraUnits, setExtraUnits] = useState(1);
  const [extraKind, setExtraKind] = useState<SessionKindName>('LECTURE');
  const [extraRoom, setExtraRoom] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);

  useEffect(() => {
    void ensureSessionsForDate(date);
  }, [date, ensureSessionsForDate]);

  useEffect(() => {
    if (!courseModels.some(c => c.id === extraCourseId)) {
      setExtraCourseId(courseModels[0]?.id ?? 0);
    }
  }, [courseModels, extraCourseId]);

  // Close Extra Class modal on Escape
  useEffect(() => {
    if (!addOpen) return;
    function onEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') setAddOpen(false);
    }
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [addOpen]);

  const courseById = useMemo(
    () => new Map(courseModels.map((c) => [c.id, c])),
    [courseModels],
  );

  const daySessions = useMemo(
    () =>
      sessionModels
        .filter((s) => s.date === date)
        .sort((a, b) => a.startHour - b.startHour),
    [sessionModels, date],
  );

  const nonTeachingReason = useMemo(() => {
    if (calendar.isTeachingDay(date)) return null;
    if (date < calendar.termStart) return 'Before term start';
    if (date > calendar.termEnd) return 'Term ended';
    if (calendar.holidays.has(date)) return 'Holiday';
    const dow = dayOfWeekOf(date);
    if (dow === 'SUNDAY') return 'Sunday · No scheduled classes';
    if (dow === 'SATURDAY') return 'Non-working Saturday';
    return 'Non-teaching day';
  }, [calendar, date]);

  // Keyboard shortcuts: Left / Right / T
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

      if (e.key === 'ArrowLeft') {
        navigate(`/day/${addDays(date, -1)}`);
      } else if (e.key === 'ArrowRight') {
        navigate(`/day/${addDays(date, 1)}`);
      } else if (e.key.toLowerCase() === 't') {
        navigate(`/day/${today}`);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [date, navigate, today]);

  async function handleBulkDay(mode: 'present' | 'absent' | 'cancel') {
    if (!inTerm || daySessions.length === 0 || isFutureDay || bulkBusy) return;
    setBulkBusy(true);
    try {
      for (const s of daySessions) {
        if (mode === 'present') {
          await services.repo.approveSession(s.id, UnitMask.allPresent(s.unitsPlanned).bits);
        } else if (mode === 'absent') {
          await services.repo.markSessionAbsent(s.id);
        } else {
          await services.repo.cancelSession(s.id, 'FACULTY_CANCELLED', null);
        }
      }
      await reload();
      showToast(
        mode === 'present'
          ? 'Marked all classes present'
          : mode === 'absent'
            ? 'Marked all classes absent'
            : 'Cancelled all classes for this day',
      );
    } finally {
      setBulkBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div className="flex min-w-0 w-full max-w-full box-border flex-wrap items-center justify-between gap-3">
        <div>
          <h1 ref={heading} tabIndex={-1} className="text-xl font-semibold tracking-tight text-[var(--ink-primary)]">
            {formatShortDate(date)}
          </h1>
          <p className="tabular-nums text-xs text-[var(--ink-muted)]">{date}</p>
        </div>

        <div className="grid min-w-0 w-full max-w-full box-border grid-cols-[2.5rem_minmax(0,1fr)_2.5rem] items-center gap-1.5 sm:w-auto sm:grid-cols-[11rem_2.5rem_auto_2.5rem]">
          <input
            type="date"
            aria-label="Jump to date"
            value={date}
            onChange={(e) => {
              if (/^\d{4}-\d{2}-\d{2}$/.test(e.target.value)) {
                navigate(`/day/${e.target.value}`);
              }
            }}
            className="col-span-full min-h-[40px] min-w-0 w-full max-w-full box-border rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 text-xs text-[var(--ink-primary)] sm:col-auto"
          />
          <button
            type="button"
            aria-label="Previous day"
            onClick={() => navigate(`/day/${addDays(date, -1)}`)}
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--ink-primary)]"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => navigate(`/day/${today}`)}
            className="min-h-[40px] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--ink-primary)]"
          >
            Today
          </button>
          <button
            type="button"
            aria-label="Next day"
            onClick={() => navigate(`/day/${addDays(date, 1)}`)}
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--ink-primary)]"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Day summary card */}
      <GroupedSurface className="space-y-3 p-4">
        {isAfterTermEnd ? (
          <div className="space-y-1">
            <p className="text-sm font-semibold text-[var(--ink-primary)]">Term ended</p>
            <p className="text-xs text-[var(--ink-muted)]">
              This date is after the end of the term ({formatShortDate(effectiveTermEnd)}). Extra
              classes cannot be added after term end.
            </p>
          </div>
        ) : isFutureDay && daySessions.length > 0 ? (
          <div className="space-y-1">
            <p className="text-sm font-medium text-[var(--ink-primary)]">
              Upcoming classes. Mark them on the day.
            </p>
            <p className="tabular-nums text-xs text-[var(--ink-muted)]">
              {daySessions.length} scheduled {daySessions.length === 1 ? 'session' : 'sessions'}
            </p>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="tabular-nums text-xs text-[var(--ink-muted)]">
                {daySessions.length === 0
                  ? nonTeachingReason ?? 'No classes scheduled for this day.'
                  : `${daySessions.length} ${daySessions.length === 1 ? 'class' : 'classes'} scheduled`}
              </p>
              {nonTeachingReason && daySessions.length > 0 && (
                <p className="mt-0.5 text-[11px] text-[var(--ink-muted)]">{nonTeachingReason}</p>
              )}
            </div>
            {inTerm && courseModels.length > 0 && (
              <button
                type="button"
                onClick={() => setAddOpen(true)}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)]"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Add an extra class
              </button>
            )}
          </div>
        )}

        {!isFutureDay && !isAfterTermEnd && daySessions.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border-hairline)] pt-3">
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => void handleBulkDay('present')}
              className="min-h-[36px] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)] disabled:opacity-50"
            >
              Mark all present
            </button>
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => void handleBulkDay('absent')}
              className="min-h-[36px] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)] disabled:opacity-50"
            >
              Miss all
            </button>
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => void handleBulkDay('cancel')}
              className="min-h-[36px] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)] disabled:opacity-50"
            >
              Cancel day
            </button>
          </div>
        )}
      </GroupedSurface>

      {/* Session cards */}
      <div className="space-y-3">
        {daySessions.map((session) => (
          <SessionCard
            key={session.id}
            session={session}
            course={courseById.get(session.courseId)}
            disabled={isFutureDay}
            onCourseClick={() => navigate(`/courses/${session.courseId}`)}
            onApprove={async (maskBits) => {
              await services.repo.approveSession(session.id, maskBits);
              await reload();
              showToast('Attendance updated');
            }}
            onAbsent={async () => {
              await services.repo.markSessionAbsent(session.id);
              await reload();
              showToast('Marked absent');
            }}
            onCancel={async (reason, note) => {
              await services.repo.cancelSession(session.id, reason, note);
              await reload();
              showToast('Session cancelled');
            }}
            onReopen={async () => {
              await services.repo.reopenSession(session.id, auth.userId ?? undefined);
              await reload();
              showToast('Session reopened');
            }}
            onDelete={
              session.patternId === null
                ? async () => {
                    await services.repo.deleteSession(session.id, auth.userId ?? undefined);
                    await reload();
                    showToast('Extra class removed');
                  }
                : undefined
            }
          />
        ))}
      </div>

      {/* Add extra class modal (only reachable when !isAfterTermEnd) */}
      {addOpen && inTerm && extraCourseId !== 0 && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Add an extra class"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
        >
          <div className="w-full max-w-sm rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-[var(--ink-primary)]">
                Add an extra class
              </h2>
              <button
                type="button"
                aria-label="Close extra class modal"
                onClick={() => setAddOpen(false)}
                className="rounded-md p-1 text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form
              className="mt-4 space-y-3"
              onSubmit={async (e) => {
                e.preventDefault();
                if (!courseById.has(extraCourseId)) return;
                await services.repo.createAdhocSession({
                  courseId: extraCourseId,
                  date,
                  startHour: extraStartHour,
                  unitsPlanned: extraUnits,
                  kind: extraKind,
                  room: extraRoom.trim() || null,
                });
                await reload();
                setAddOpen(false);
                showToast('Extra class added');
              }}
            >
              <div>
                <label
                  htmlFor="extra-course"
                  className="block text-xs font-medium text-[var(--ink-muted)]"
                >
                  Course
                </label>
                <select
                  id="extra-course"
                  value={extraCourseId}
                  onChange={(e) => setExtraCourseId(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)]"
                >
                  {courseModels.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.code} · {c.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="extra-start-hour"
                    className="block text-xs font-medium text-[var(--ink-muted)]"
                  >
                    Starts at
                  </label>
                  <select
                    id="extra-start-hour"
                    value={extraStartHour}
                    onChange={(e) => {
                      const h = Number(e.target.value);
                      setExtraStartHour(h);
                    }}
                    className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)]"
                  >
                    {TimeGrid.validStartHours(extraUnits).map((h) => (
                      <option key={h} value={h}>
                        {TimeGrid.rangeLabel(h, extraUnits)}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="extra-units"
                    className="block text-xs font-medium text-[var(--ink-muted)]"
                  >
                    Length
                  </label>
                  <select
                    id="extra-units"
                    value={extraUnits}
                    onChange={(e) => {
                      const nextUnits = Number(e.target.value);
                      setExtraUnits(nextUnits);
                      const validStarts = TimeGrid.validStartHours(nextUnits);
                      if (!validStarts.includes(extraStartHour) && validStarts.length > 0) {
                        setExtraStartHour(validStarts[validStarts.length - 1]!);
                      }
                    }}
                    className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)]"
                  >
                    {Array.from({ length: TimeGrid.MAX_UNITS_PER_SESSION }, (_, i) => i + 1).map(
                      (u) => (
                        <option key={u} value={u}>
                          {u}h
                        </option>
                      ),
                    )}
                  </select>
                </div>
              </div>
              <p className="tabular-nums text-xs text-[var(--ink-muted)]">
                Slot: {TimeGrid.rangeLabel(extraStartHour, extraUnits)}
              </p>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="extra-kind"
                    className="block text-xs font-medium text-[var(--ink-muted)]"
                  >
                    Kind
                  </label>
                  <select
                    id="extra-kind"
                    value={extraKind}
                    onChange={(e) => setExtraKind(e.target.value as SessionKindName)}
                    className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)]"
                  >
                    <option value="LECTURE">Lecture</option>
                    <option value="PRACTICAL">Lab</option>
                    <option value="TUTORIAL">Tutorial</option>
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="extra-room"
                    className="block text-xs font-medium text-[var(--ink-muted)]"
                  >
                    Room
                  </label>
                  <input
                    id="extra-room"
                    type="text"
                    value={extraRoom}
                    onChange={(e) => setExtraRoom(e.target.value)}
                    placeholder="Optional"
                    className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)]"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setAddOpen(false)}
                  className="min-h-[44px] rounded-lg border border-[var(--border-hairline)] px-4 text-sm text-[var(--ink-primary)]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="min-h-[44px] rounded-lg bg-[var(--accent-primary)] px-4 text-sm font-semibold text-[var(--accent-on-primary)]"
                >
                  Add class
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
