import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import {
  ClassSession,
  TimeGrid,
  UnitMask,
  addDays,
  type IsoDate,
} from '../../core';
import { useApp } from '../AppContext';
import {
  GroupedSurface,
  SessionCard,
  formatShortDate,
  getWeekStartMonday,
} from '../components/Primitives';

const MATRIX_HOURS = TimeGrid.startHours;
const DAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

export function TimetablePage() {
  const {
    today,
    nowDate,
    courseModels,
    sessionModels,
    services,
    reload,
    showToast,
    ensureSessionsForDate,
  } = useApp();
  const navigate = useNavigate();

  const [weekMonday, setWeekMonday] = useState<IsoDate>(() => getWeekStartMonday(today));
  const [selectedSessionId, setSelectedSessionId] = useState<number | null>(null);
  const [mobileDayIdx, setMobileDayIdx] = useState<number>(0);

  const weekDates = useMemo(
    () => Array.from({ length: 6 }, (_, i) => addDays(weekMonday, i)),
    [weekMonday],
  );

  // Materialize missing sessions for the visible week
  useEffect(() => {
    void ensureSessionsForDate(weekDates[0]!, weekDates[5]!);
  }, [weekDates, ensureSessionsForDate]);

  const courseById = useMemo(
    () => new Map(courseModels.map((c) => [c.id, c])),
    [courseModels],
  );

  const sessionsByDate = useMemo(() => {
    const map = new Map<IsoDate, ClassSession[]>();
    for (const d of weekDates) map.set(d, []);
    for (const s of sessionModels) {
      const list = map.get(s.date);
      if (list) list.push(s);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.startHour - b.startHour);
    }
    return map;
  }, [sessionModels, weekDates]);

  const selectedSession = useMemo(
    () => sessionModels.find(s => s.id === selectedSessionId && weekDates.includes(s.date)) ?? null,
    [sessionModels, selectedSessionId, weekDates],
  );

  // Keyboard shortcuts for Quick Review Inspector (P / A / C / 1-9, 0 / Esc)
  useEffect(() => {
    if (!selectedSession) return;
    function onKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (!selectedSession) return;

      const key = e.key.toLowerCase();
      if (key === 'escape') {
        setSelectedSessionId(null);
      } else if (selectedSession.date > today) {
        return;
      } else if (key === 'p') {
        e.preventDefault();
        void (async () => {
          await services.repo.approveSession(
            selectedSession.id,
            UnitMask.allPresent(selectedSession.unitsPlanned).bits,
          );
          await reload();
          showToast('Marked present');
        })();
      } else if (key === 'a') {
        e.preventDefault();
        void (async () => {
          await services.repo.markSessionAbsent(selectedSession.id);
          await reload();
          showToast('Marked absent');
        })();
      } else if (key === 'c') {
        e.preventDefault();
        void (async () => {
          await services.repo.cancelSession(selectedSession.id, 'FACULTY_CANCELLED', null);
          await reload();
          showToast('Marked faculty cancelled');
        })();
      } else if (/^[0-9]$/.test(key)) {
        const idx = key === '0' ? 9 : Number(key) - 1;
        if (idx < selectedSession.unitsPlanned && selectedSession.status !== 'CANCELLED') {
          e.preventDefault();
          const nextBits = selectedSession.unitsMask
            .toggled(idx)
            .clampedTo(selectedSession.unitsPlanned).bits;
          void (async () => {
            await services.repo.approveSession(selectedSession.id, nextBits);
            await reload();
          })();
        }
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [reload, selectedSession, services.repo, showToast, today]);

  const currentHour = nowDate.getHours();
  const currentMinuteFraction = nowDate.getMinutes() / 60;

  function sessionBandClass(s: ClassSession): string {
    if (s.status === 'CANCELLED') return 'band-cancelled';
    if (s.status === 'SCHEDULED') return 'band-awaiting';
    const att = s.unitsAttended;
    if (att === s.unitsPlanned) return 'band-full';
    if (att === 0) return 'band-absent';
    return 'band-partial';
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--ink-primary)]">
            Timetable
          </h1>
          <p className="tabular-nums text-xs text-[var(--ink-muted)]">
            {formatShortDate(weekDates[0]!)} – {formatShortDate(weekDates[5]!)}
          </p>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-label="Previous week"
            onClick={() => setWeekMonday((m) => addDays(m, -7))}
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--ink-primary)]"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setWeekMonday(getWeekStartMonday(today))}
            className="min-h-[40px] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--ink-primary)]"
          >
            Today
          </button>
          <button
            type="button"
            aria-label="Next week"
            onClick={() => setWeekMonday((m) => addDays(m, 7))}
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--ink-primary)]"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Mobile schedule view (< md) */}
      <div className="space-y-3 md:hidden">
        <div className="grid grid-cols-6 gap-1">
          {weekDates.map((d, idx) => (
            <button
              key={d}
              type="button"
              onClick={() => setMobileDayIdx(idx)}
              className={`min-h-[44px] rounded-lg border text-xs font-medium ${
                mobileDayIdx === idx
                  ? 'border-transparent bg-[var(--accent-primary)] text-[var(--accent-on-primary)]'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--ink-muted)]'
              }`}
            >
              {DAY_SHORT[idx]}
            </button>
          ))}
        </div>

        <div className="space-y-2.5">
          {(sessionsByDate.get(weekDates[mobileDayIdx]!) ?? []).length === 0 ? (
            <GroupedSurface className="p-4 text-center text-xs text-[var(--ink-muted)]">
              No classes scheduled for {formatShortDate(weekDates[mobileDayIdx]!)}.
            </GroupedSurface>
          ) : (
            (sessionsByDate.get(weekDates[mobileDayIdx]!) ?? []).map((s) => (
              <SessionCard
                key={s.id}
                session={s}
                disabled={s.date > today}
                course={courseById.get(s.courseId)}
                onCourseClick={() => navigate(`/courses/${s.courseId}`)}
                onApprove={async (maskBits) => {
                  await services.repo.approveSession(s.id, maskBits);
                  await reload();
                }}
                onAbsent={async () => {
                  await services.repo.markSessionAbsent(s.id);
                  await reload();
                }}
                onCancel={async (reason, note) => {
                  await services.repo.cancelSession(s.id, reason, note);
                  await reload();
                }}
                onReopen={async () => {
                  await services.repo.reopenSession(s.id);
                  await reload();
                }}
              />
            ))
          )}
        </div>
      </div>

      {/* Desktop / Tablet Mon–Sat 8 AM–6 PM Weekly Matrix */}
      <div
        className={`hidden md:grid md:grid-cols-1 md:gap-4 ${
          selectedSession ? 'xl:grid-cols-[minmax(0,1fr)_320px]' : ''
        }`}
      >
        <GroupedSurface className="overflow-hidden p-3">
          <div className="grid grid-cols-[64px_repeat(6,minmax(0,1fr))] gap-1.5">
            {/* Header row */}
            <div />
            {weekDates.map((d, idx) => {
              const isTodayCol = d === today;
              return (
                <button
                  key={d}
                  type="button"
                  onClick={() => navigate(`/day/${d}`)}
                  className={`rounded-lg px-2 py-2 text-center text-xs font-medium transition-colors hover:bg-[var(--bg-surface-interactive)] ${
                    isTodayCol
                      ? 'bg-[var(--accent-tint)] text-[var(--ink-primary)]'
                      : 'text-[var(--ink-muted)]'
                  }`}
                >
                  <div>{DAY_SHORT[idx]}</div>
                  <div className="tabular-nums text-[11px]">{d.slice(5)}</div>
                </button>
              );
            })}

            {/* Matrix body: 10 rows (8 AM .. 5 PM starting hours, ending 6 PM) */}
            <div className="grid grid-rows-10 gap-1.5">
              {MATRIX_HOURS.map((h) => (
                <div
                  key={h}
                  className="tabular-nums flex h-14 items-start justify-end pr-2 pt-1 text-[11px] text-[var(--ink-muted)]"
                >
                  {TimeGrid.hourLabel(h)}
                </div>
              ))}
            </div>

            {weekDates.map((d) => {
              const dayList = sessionsByDate.get(d) ?? [];
              const isTodayCol = d === today;
              const showHairline = isTodayCol && TimeGrid.isValidStartHour(currentHour);
              const hairlineTopPct = ((currentHour - TimeGrid.FIRST_START_HOUR + currentMinuteFraction) / MATRIX_HOURS.length) * 100;

              return (
                <div
                  key={d}
                  className="relative isolate grid auto-cols-fr grid-rows-10 gap-1.5 rounded-lg bg-[var(--bg-canvas)]/50 p-1"
                >
                  {showHairline && (
                    <div
                      aria-hidden="true"
                      className="time-rail"
                      style={{ top: `${hairlineTopPct}%` }}
                    />
                  )}

                  {dayList.map((s) => {
                    const rowStart = Math.max(1, s.startHour - TimeGrid.FIRST_START_HOUR + 1);
                    const span = Math.max(1, Math.min(TimeGrid.LAST_END_HOUR - s.startHour, s.unitsPlanned));
                    const course = courseById.get(s.courseId);
                    if (!course) return null;
                    const isSelected = s.id === selectedSessionId;

                    return (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => setSelectedSessionId(s.id)}
                        style={{ gridRow: `${rowStart} / span ${span}` }}
                        className={`relative z-[1] flex min-w-0 flex-col justify-between rounded-lg p-2 text-left text-xs transition-colors ${sessionBandClass(
                          s,
                        )} ${isSelected ? 'ring-2 ring-[var(--focus-ring)]' : ''}`}
                      >
                        <div className="min-w-0 text-balance font-semibold leading-tight [overflow-wrap:anywhere]">
                          {course.code}
                        </div>
                        <div className="tabular-nums min-w-0 text-[10px] leading-tight [overflow-wrap:anywhere]">
                          {s.room ?? TimeGrid.rangeLabel(s.startHour, s.unitsPlanned)}
                        </div>
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </GroupedSurface>

        {/* Quick Review Inspector */}
        {selectedSession && (
          <GroupedSurface
            title="Quick review"
            action={
              <button
                type="button"
                aria-label="Close inspector"
                onClick={() => setSelectedSessionId(null)}
                className="rounded-md p-1 text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            }
            className="h-fit"
          >
            <div className="p-3">
              <SessionCard
                session={selectedSession}
                disabled={selectedSession.date > today}
                course={courseById.get(selectedSession.courseId)}
                onCourseClick={() => navigate(`/courses/${selectedSession.courseId}`)}
                onApprove={async (maskBits) => {
                  await services.repo.approveSession(selectedSession.id, maskBits);
                  await reload();
                  showToast('Saved attendance');
                }}
                onAbsent={async () => {
                  await services.repo.markSessionAbsent(selectedSession.id);
                  await reload();
                  showToast('Marked absent');
                }}
                onCancel={async (reason, note) => {
                  await services.repo.cancelSession(selectedSession.id, reason, note);
                  await reload();
                  showToast('Session cancelled');
                }}
                onReopen={async () => {
                  await services.repo.reopenSession(selectedSession.id);
                  await reload();
                  showToast('Session reopened');
                }}
              />
              <p className="mt-2.5 text-[11px] text-[var(--ink-muted)]">
                Keys: <kbd className="font-mono">P</kbd> present · <kbd className="font-mono">A</kbd>{' '}
                absent · <kbd className="font-mono">C</kbd> cancel ·{' '}
                <kbd className="font-mono">1–9, 0</kbd> split hours
              </p>
            </div>
          </GroupedSurface>
        )}
      </div>
    </div>
  );
}
