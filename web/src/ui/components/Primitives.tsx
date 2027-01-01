import React, { useEffect, useId, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronLeft,
  ChevronRight,
  Info,
  X,
} from 'lucide-react';
import {
  AttendanceEngine,
  ClassSession,
  Course,
  Percent,
  TimeGrid,
  UnitMask,
  addDays,
  dayOfWeekOf,
  formatIsoDate,
  type CancellationReason,
  type DayMark,
  type IsoDate,
  type TargetAdvice,
  type TermTargetAdvice,
} from '../../core';
import { useApp } from '../AppContext';

export function GroupedSurface({
  children,
  className = '',
  bodyClassName,
  title,
  action,
}: {
  children: React.ReactNode;
  className?: string;
  bodyClassName?: string;
  title?: string;
  action?: React.ReactNode;
}) {
  return (
    <section
      className={`rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] ${className}`}
    >
      {(title || action) && (
        <div className="flex items-center justify-between gap-3 border-b border-[var(--border-hairline)] px-4 py-3">
          {title && (
            <h2 className="text-sm font-medium tracking-tight text-[var(--ink-primary)]">
              {title}
            </h2>
          )}
          {action}
        </div>
      )}
      {bodyClassName ? <div className={bodyClassName}>{children}</div> : children}
    </section>
  );
}

/**
 * Reusable `ⓘ` tap-to-reveal inline disclosure honoring "Show detailed explanations".
 */
export function InfoDisclosure({
  label,
  text,
  header,
  trailing,
}: {
  label: string;
  text: string;
  header?: React.ReactNode;
  trailing?: React.ReactNode;
}) {
  const { showDetailedExplanations } = useApp();
  const [open, setOpen] = useState(false);
  const contentId = useId();
  const expanded = showDetailedExplanations || open;

  return (
    <div className={header || trailing ? 'w-full' : 'inline-flex flex-col'}>
      <div
        className={
          header || trailing
            ? 'flex items-center justify-between gap-3'
            : 'inline-flex items-center gap-1.5'
        }
      >
        <div className="flex min-w-0 items-center gap-1.5">
          {header}
          <button
            type="button"
            aria-label={`More info about ${label}`}
            aria-expanded={expanded}
            aria-controls={contentId}
            onClick={() => setOpen((v) => !v)}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--bg-surface-interactive)] hover:text-[var(--ink-primary)]"
          >
            <Info className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        {trailing}
      </div>
      {expanded && (
        <p
          id={contentId}
          className="mt-2 rounded-lg bg-[var(--bg-surface-subtle)] px-3 py-2 text-xs leading-relaxed text-[var(--ink-muted)]"
        >
          {text}
        </p>
      )}
    </div>
  );
}

function isTermAdvice(a: TermTargetAdvice | TargetAdvice): a is TermTargetAdvice {
  return 'status' in a && 'advice' in a;
}

export function formatAdviceLine(
  advice: TermTargetAdvice | TargetAdvice | null,
  target: Percent,
): string {
  if (!advice) return 'No classes counted yet';

  if (isTermAdvice(advice)) {
    switch (advice.status) {
      case 'NO_CLASSES_HELD':
        return 'No classes counted yet';
      case 'NO_TARGET':
        return 'No attendance target set';
      case 'TERM_ENDED_MET':
        return `Term ended · Met ${target.format(2)}% target`;
      case 'TERM_ENDED_MISSED':
        return `Term ended · Missed ${target.format(2)}% target`;
      case 'ON_TRACK':
        return advice.advice.unitsCanSkip === 0
          ? `Right on ${target.format(2)}% · 0h margin`
          : `Can miss ${advice.advice.unitsCanSkip}h and stay at ${target.format(2)}%`;
      case 'CATCH_UP_POSSIBLE':
        return `Attend next ${advice.advice.unitsMustAttend}h to reach ${target.format(2)}%`;
      case 'UNREACHABLE_IN_SCHEDULED_CLASSES':
        return `${target.format(2)}% unreachable in scheduled classes (${advice.advice.unitsMustAttend}h needed)`;
    }
  }

  if (advice.current === null) return 'No classes counted yet';
  if (advice.meetsTarget) {
    return advice.unitsCanSkip === 0
      ? `Right on ${target.format(2)}% · 0h margin`
      : `Can miss ${advice.unitsCanSkip}h and stay at ${target.format(2)}%`;
  }
  if (!advice.targetReachable) {
    return `${target.format(2)}% is no longer reachable`;
  }
  return `Attend next ${advice.unitsMustAttend}h to reach ${target.format(2)}%`;
}

export function TargetMarginGauge({
  attendedUnits,
  conductedUnits,
  target,
  advice,
  label = 'Overall attendance',
  compact = false,
}: {
  attendedUnits: number;
  conductedUnits: number;
  target: Percent;
  advice: TermTargetAdvice | TargetAdvice | null;
  label?: string;
  compact?: boolean;
}) {
  const ratioPct =
    conductedUnits > 0 ? Percent.ofRatio(attendedUnits, conductedUnits) : null;
  const fillWidth =
    conductedUnits > 0 ? Math.min(100, Math.max(0, (attendedUnits / conductedUnits) * 100)) : 0;
  const targetMarker = Math.min(100, Math.max(0, target.basisPoints / 100));

  const isMet =
    conductedUnits > 0 &&
    BigInt(attendedUnits) * 10_000n >= BigInt(target.basisPoints) * BigInt(conductedUnits);

  const barColor =
    conductedUnits === 0
      ? 'var(--border-strong)'
      : isMet
        ? 'var(--band-full-text)'
        : 'var(--band-absent-text)';

  const statusTextColor =
    conductedUnits === 0
      ? 'var(--ink-muted)'
      : isMet
        ? 'var(--band-full-text)'
        : 'var(--band-absent-text)';

  return (
    <div className={compact ? 'space-y-1.5' : 'space-y-2.5'}>
      <div className="flex items-baseline justify-between gap-3">
        <div>
          <p className="text-xs font-medium text-[var(--ink-muted)]">{label}</p>
          <p className="tabular-nums text-xs text-[var(--ink-muted)]">
            {attendedUnits}/{conductedUnits} hours · Target {target.format(2)}%
          </p>
        </div>
        <div className="text-right">
          <span
            className="tabular-nums text-2xl font-semibold tracking-tight"
            style={{ color: statusTextColor }}
          >
            {ratioPct ? `${ratioPct.format(2)}%` : '—'}
          </span>
        </div>
      </div>

      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={
          conductedUnits > 0 ? Number(((attendedUnits / conductedUnits) * 100).toFixed(2)) : 0
        }
        aria-valuetext={
          ratioPct
            ? `${ratioPct.format(2)}% (${attendedUnits} of ${conductedUnits} hours)`
            : 'No classes yet'
        }
        className="relative h-2.5 w-full overflow-hidden rounded-full bg-[var(--bg-surface-subtle)]"
      >
        <div
          className="gauge-fill h-full rounded-full"
          style={{ width: `${fillWidth}%`, backgroundColor: barColor }}
        />
        <div
          aria-hidden="true"
          className="target-notch absolute top-0 bottom-0 w-0.5"
          style={{ left: `clamp(0px, ${targetMarker}%, 100% - 2px)` }}
        />
      </div>

      <p className="tabular-nums text-xs text-[var(--ink-muted)]">
        {formatAdviceLine(advice, target)}
      </p>
    </div>
  );
}

/**
 * Lossless 2-decimal PercentPicker without cursor jumps.
 */
export function PercentPicker({
  id,
  label,
  valueBp,
  onChangeBp,
}: {
  id: string;
  label: string;
  valueBp: number;
  onChangeBp: (nextBp: number) => void;
}) {
  const [text, setText] = useState(() => Percent.ofBasisPoints(valueBp).format(2).replace('%', ''));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) {
      setText(Percent.ofBasisPoints(valueBp).format(2).replace('%', ''));
    }
  }, [valueBp, focused]);

  const parsed = Percent.parseInput(text);
  const invalid = text.trim().length > 0 && parsed === null;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={id} className="text-sm font-medium text-[var(--ink-primary)]">
          {label}
        </label>
        <div className="flex items-center gap-1.5">
          <input
            id={id}
            type="text"
            inputMode="decimal"
            value={text}
            onFocus={() => setFocused(true)}
            onBlur={() => {
              setFocused(false);
              const p = Percent.parseInput(text);
              if (p) {
                onChangeBp(p.basisPoints);
                setText(p.format(2).replace('%', ''));
              } else {
                setText(Percent.ofBasisPoints(valueBp).format(2).replace('%', ''));
              }
            }}
            onChange={(e) => {
              const raw = e.target.value;
              setText(raw);
              const p = Percent.parseInput(raw);
              if (p) {
                onChangeBp(p.basisPoints);
              }
            }}
            className="tabular-nums w-24 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-right text-sm text-[var(--ink-primary)]"
          />
          <span className="text-sm text-[var(--ink-muted)]">%</span>
        </div>
      </div>

      <input
        type="range"
        aria-label={`${label} slider`}
        min={0}
        max={10000}
        step={50}
        value={valueBp}
        onChange={(e) => {
          const bp = Number(e.target.value);
          onChangeBp(bp);
          setText(Percent.ofBasisPoints(bp).format(2).replace('%', ''));
        }}
        className="w-full accent-[var(--accent-primary)]"
      />

      {invalid && (
        <p className="text-xs text-[var(--error-fg)]">
          Enter a percentage between 0 and 100 (up to 2 decimal places).
        </p>
      )}
    </div>
  );
}

export function cancellationLabel(reason: CancellationReason | null): string {
  switch (reason) {
    case 'FACULTY_CANCELLED':
      return 'Faculty cancelled';
    case 'HOLIDAY':
      return 'Holiday';
    case 'RESCHEDULED':
      return 'Moved';
    case 'OTHER':
    default:
      return 'Cancelled';
  }
}

export function SessionCard({
  session,
  course,
  onApprove,
  onAbsent,
  onCancel,
  onReopen,
  onCourseClick,
  onDelete,
  disabled = false,
}: {
  session: ClassSession;
  course: Course | undefined;
  onApprove: (maskBits: number) => Promise<void> | void;
  onAbsent: () => Promise<void> | void;
  onCancel: (reason: CancellationReason, note: string | null) => Promise<void> | void;
  onReopen: () => Promise<void> | void;
  onCourseClick?: () => void;
  onDelete?: () => Promise<void> | void;
  disabled?: boolean;
}) {
  const [cancelModalOpen, setCancelModalOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState<CancellationReason>(
    session.cancellationReason ?? 'FACULTY_CANCELLED',
  );
  const [cancelNote, setCancelNote] = useState(
    session.cancellationReason === 'OTHER' ? (session.note ?? '') : '',
  );

  useEffect(() => {
    if (!cancelModalOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setCancelModalOpen(false);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cancelModalOpen]);

  if (!course || course.archived || course.id !== session.courseId) return null;
  const isCancelled = session.status === 'CANCELLED';
  const isHeld = session.status === 'HELD';
  const attendedCount = session.unitsAttended;
  const isFullPresent = isHeld && attendedCount === session.unitsPlanned;
  const isFullAbsent = isHeld && attendedCount === 0;
  const isPartial = isHeld && attendedCount > 0 && attendedCount < session.unitsPlanned;

  const fullMask = UnitMask.allPresent(session.unitsPlanned).bits;

  const badgeClass = isCancelled
    ? 'band-cancelled'
    : isFullPresent
      ? 'band-full'
      : isPartial
        ? 'band-partial'
        : isFullAbsent
          ? 'band-absent'
          : 'band-awaiting';

  const statusText = isCancelled
    ? cancellationLabel(session.cancellationReason)
    : isFullPresent
      ? 'Present'
      : isPartial
        ? `${attendedCount}/${session.unitsPlanned}h`
        : isFullAbsent
          ? 'Absent'
          : 'Awaiting review';

  return (
    <article className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          {onCourseClick ? (
            <button
              type="button"
              onClick={onCourseClick}
              className="text-left text-sm font-semibold text-[var(--ink-primary)] underline-offset-2 hover:underline"
            >
              {course.code} · {course.name}
            </button>
          ) : (
            <p className="text-sm font-semibold text-[var(--ink-primary)]">
              {course.code} · {course.name}
            </p>
          )}
          <p className="tabular-nums mt-0.5 text-xs text-[var(--ink-muted)]">
            {TimeGrid.rangeLabel(session.startHour, session.unitsPlanned)}
            {session.room ? ` · ${session.room}` : ''}
            {session.kind === 'PRACTICAL'
              ? ' · Lab'
              : session.kind === 'TUTORIAL'
                ? ' · Tutorial'
                : ''}
          </p>
        </div>

        <span className={`shrink-0 rounded-md px-2 py-0.5 text-xs font-medium ${badgeClass}`}>
          {statusText}
        </span>
      </div>

      {isCancelled && session.note && (
        <p className="mt-2 rounded-md bg-[var(--bg-surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--ink-muted)]">
          Note: {session.note}
        </p>
      )}

      {/* Full-width Present / Absent / Cancel segmented control */}
      <div
        role="group"
        aria-label={`Attendance actions for ${course.code}`}
        className="mt-3 grid grid-cols-3 gap-1.5 rounded-lg bg-[var(--bg-surface-subtle)] p-1"
      >
        <button
          type="button"
          disabled={disabled}
          onClick={() => void onApprove(fullMask)}
          aria-pressed={isFullPresent}
          className={`min-h-[44px] rounded-md px-2 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
            isFullPresent
              ? 'band-full font-semibold'
              : 'text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)]'
          }`}
        >
          Present
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => void onAbsent()}
          aria-pressed={isFullAbsent}
          className={`min-h-[44px] rounded-md px-2 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
            isFullAbsent
              ? 'band-absent font-semibold'
              : 'text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)]'
          }`}
        >
          Absent
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            setCancelReason(session.cancellationReason ?? 'FACULTY_CANCELLED');
            setCancelNote(session.cancellationReason === 'OTHER' ? (session.note ?? '') : '');
            setCancelModalOpen(true);
          }}
          aria-pressed={isCancelled}
          className={`min-h-[44px] rounded-md px-2 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
            isCancelled
              ? 'band-cancelled font-semibold'
              : 'text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)]'
          }`}
        >
          Cancel
        </button>
      </div>

      {/* Inline Split hour pills (disabled-visible when cancelled or future) */}
      {session.unitsPlanned > 1 && (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-[var(--ink-muted)]">Split:</span>
          {Array.from({ length: session.unitsPlanned }, (_, idx) => {
            const present = !isCancelled && session.unitsMask.isAttended(idx);
            const hourLabel = TimeGrid.hourLabel(session.startHour + idx);
            return (
              <button
                key={idx}
                type="button"
                disabled={isCancelled || disabled}
                aria-pressed={present}
                aria-label={`${hourLabel}, Hour ${idx + 1}`}
                onClick={() => {
                  const nextBits = session.unitsMask
                    .toggled(idx)
                    .clampedTo(session.unitsPlanned).bits;
                  void onApprove(nextBits);
                }}
                className={`tabular-nums min-h-[36px] rounded-md border px-2.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                  present
                    ? 'band-full border-transparent'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--ink-muted)]'
                }`}
              >
                {hourLabel}
              </button>
            );
          })}
          {isCancelled && !disabled && (
            <button
              type="button"
              onClick={() => void onReopen()}
              className="ml-auto text-xs font-medium text-[var(--ink-primary)] underline underline-offset-2"
            >
              Reopen
            </button>
          )}
        </div>
      )}

      {((session.unitsPlanned === 1 && isCancelled && !disabled) || (onDelete && session.patternId === null)) && (
        <div className="mt-2 flex items-center justify-end gap-3">
          {onDelete && session.patternId === null && (
            <button
              type="button"
              onClick={() => void onDelete()}
              className="text-xs font-medium text-[var(--error-fg)] underline underline-offset-2"
            >
              Delete extra class
            </button>
          )}
          {session.unitsPlanned === 1 && isCancelled && !disabled && (
            <button
              type="button"
              onClick={() => void onReopen()}
              className="text-xs font-medium text-[var(--ink-primary)] underline underline-offset-2"
            >
              Reopen session
            </button>
          )}
        </div>
      )}

      {/* Cancel reason modal */}
      {cancelModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Cancel session reason"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
        >
          <div className="w-full max-w-sm rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-[var(--ink-primary)]">
                Why was this class cancelled?
              </h3>
              <button
                type="button"
                aria-label="Close cancel modal"
                onClick={() => setCancelModalOpen(false)}
                className="rounded-md p-1 text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-2">
              {(
                [
                  ['FACULTY_CANCELLED', 'Faculty cancelled'],
                  ['HOLIDAY', 'Holiday'],
                  ['RESCHEDULED', 'Moved'],
                  ['OTHER', 'Something else'],
                ] as const
              ).map(([reason, label]) => (
                <label
                  key={reason}
                  className="flex min-h-[44px] cursor-pointer items-center gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)]"
                >
                  <input
                    type="radio"
                    name={`cancel-reason-${session.id}`}
                    checked={cancelReason === reason}
                    onChange={() => setCancelReason(reason)}
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>

            {cancelReason === 'OTHER' && (
              <div className="mt-3">
                <label
                  htmlFor={`cancel-note-${session.id}`}
                  className="block text-xs font-medium text-[var(--ink-muted)]"
                >
                  Optional note
                </label>
                <input
                  id={`cancel-note-${session.id}`}
                  type="text"
                  value={cancelNote}
                  onChange={(e) => setCancelNote(e.target.value)}
                  placeholder="e.g. Lab equipment maintenance"
                  className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)]"
                />
              </div>
            )}

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCancelModalOpen(false)}
                className="min-h-[44px] rounded-lg border border-[var(--border-hairline)] px-4 text-sm text-[var(--ink-primary)]"
              >
                Keep class
              </button>
              <button
                type="button"
                onClick={async () => {
                  const trimmed = cancelReason === 'OTHER' ? cancelNote.trim() || null : null;
                  await onCancel(cancelReason, trimmed);
                  setCancelModalOpen(false);
                }}
                className="min-h-[44px] rounded-lg bg-[var(--accent-primary)] px-4 text-sm font-semibold text-[var(--accent-on-primary)]"
              >
                Confirm cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </article>
  );
}

/**
 * MonthCalendar showing 7 DayMark semantic states with non-color cues + Partial legend.
 */
export function MonthCalendar({
  sessions,
  initialMonthIso,
  onSelectDate,
}: {
  sessions: readonly ClassSession[];
  initialMonthIso: IsoDate;
  onSelectDate?: (date: IsoDate) => void;
}) {
  const { window: attendanceWindow, today } = useApp();
  const [yearPart, monthPart] = initialMonthIso.split('-').map(Number);
  const [year, setYear] = useState<number>(yearPart ?? 2026);
  const [month, setMonth] = useState<number>((monthPart ?? 1) - 1); // 0..11

  const monthStart = new Date(Date.UTC(year, month, 1));
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const firstDow = (monthStart.getUTCDay() + 6) % 7; // Mon = 0 .. Sun = 6

  const { dayMarks, monthlyTally } = useMemo(() => {
    const marks = new Map<IsoDate, DayMark>();
    const monthSessions: ClassSession[] = [];
    for (let d = 1; d <= daysInMonth; d++) {
      const iso = formatIsoDate(year, month + 1, d);
      const dayAtt = AttendanceEngine.dayAttendance(iso, sessions, attendanceWindow, today);
      marks.set(iso, dayAtt.mark);
      if (attendanceWindow.containsDate(iso)) {
        monthSessions.push(...dayAtt.sessions);
      }
    }
    return {
      dayMarks: marks,
      monthlyTally: AttendanceEngine.tallyOf(monthSessions),
    };
  }, [attendanceWindow, daysInMonth, month, sessions, today, year]);

  const monthLabel = monthStart.toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });

  const markStyle: Record<DayMark, { cls: string; cue: string }> = {
    FULL: { cls: 'band-full', cue: '●' },
    PARTIAL: { cls: 'band-partial', cue: '◐' },
    ABSENT: { cls: 'band-absent', cue: '×' },
    AWAITING_REVIEW: { cls: 'band-awaiting', cue: '•' },
    ALL_CANCELLED: { cls: 'band-cancelled', cue: '—' },
    NOT_COUNTED: { cls: 'band-not-counted', cue: '◌' },
    NO_CLASS: { cls: 'band-no-class', cue: '' },
  };

  const monthlyPct = monthlyTally.percent;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <button
          type="button"
          aria-label="Previous month"
          onClick={() => {
            if (month === 0) {
              setYear((y) => y - 1);
              setMonth(11);
            } else {
              setMonth((m) => m - 1);
            }
          }}
          className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border-hairline)] text-[var(--ink-primary)]"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>

        <div className="text-center">
          <p className="text-sm font-semibold text-[var(--ink-primary)]">{monthLabel}</p>
          <p className="tabular-nums text-xs text-[var(--ink-muted)]">
            {monthlyTally.unitsHeld > 0 && monthlyPct
              ? `${monthlyTally.unitsAttended}/${monthlyTally.unitsHeld}h (${monthlyPct.format(2)}%)`
              : 'No counted hours this month'}
          </p>
        </div>

        <button
          type="button"
          aria-label="Next month"
          onClick={() => {
            if (month === 11) {
              setYear((y) => y + 1);
              setMonth(0);
            } else {
              setMonth((m) => m + 1);
            }
          }}
          className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border-hairline)] text-[var(--ink-primary)]"
        >
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>

      <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-medium text-[var(--ink-muted)]">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
          <div key={d} className="py-1">
            {d}
          </div>
        ))}
      </div>

      <div className="grid grid-cols-7 gap-1">
        {Array.from({ length: firstDow }, (_, i) => (
          <div key={`pad-${i}`} />
        ))}
        {Array.from({ length: daysInMonth }, (_, i) => {
          const dayNum = i + 1;
          const iso = formatIsoDate(year, month + 1, dayNum);
          const mark = dayMarks.get(iso) ?? 'NO_CLASS';
          const { cls, cue } = markStyle[mark];
          return (
            <button
              key={iso}
              type="button"
              onClick={() => onSelectDate?.(iso)}
              aria-label={`${dayNum} ${monthLabel}: ${mark.toLowerCase().replace('_', ' ')}`}
              className={`tabular-nums flex h-10 flex-col items-center justify-center rounded-lg text-xs font-medium ${cls}`}
            >
              <span>{dayNum}</span>
              {cue && (
                <span aria-hidden="true" className="text-[9px] leading-none">
                  {cue}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 pt-1 text-[11px] text-[var(--ink-muted)]">
        <span className="inline-flex items-center gap-1">
          <span className="band-full calendar-key inline-block h-2.5 w-2.5 rounded-sm" /> Full
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="band-partial calendar-key inline-block h-2.5 w-2.5 rounded-sm" /> Partial
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="band-absent calendar-key inline-block h-2.5 w-2.5 rounded-sm" /> Absent
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="band-awaiting calendar-key inline-block h-2.5 w-2.5 rounded-sm" /> Awaiting
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="band-cancelled calendar-key inline-block h-2.5 w-2.5 rounded-sm" /> Cancelled
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="band-not-counted inline-block h-2.5 w-2.5 rounded-sm" /> Not counted
        </span>
      </div>
    </div>
  );
}

export function KeyboardShortcutsModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  if (!open) return null;
  const rows: Array<[string, string]> = [
    ['P', 'Mark selected session Present'],
    ['A', 'Mark selected session Absent'],
    ['C', 'Open Cancel reason dialog'],
    ['1 – 9, 0', 'Toggle individual hour pills in a multi-hour session'],
    ['← / →', 'Previous / Next day or triage item'],
    ['J / K', 'Move selection down / up'],
    ['T', 'Jump to Today'],
    ['Esc', 'Close active modal or drawer'],
    ['?', 'Toggle this shortcuts reference'],
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Keyboard shortcuts"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
    >
      <div className="w-full max-w-md rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 shadow-xl">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-[var(--ink-primary)]">
            Keyboard shortcuts
          </h2>
          <button
            type="button"
            aria-label="Close shortcuts"
            onClick={onClose}
            className="rounded-md p-1 text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <dl className="mt-4 divide-y divide-[var(--border-hairline)] text-sm">
          {rows.map(([key, desc]) => (
            <div key={key} className="flex items-center justify-between py-2">
              <dt className="text-[var(--ink-muted)]">{desc}</dt>
              <dd>
                <kbd className="rounded border border-[var(--border-hairline)] bg-[var(--bg-surface-subtle)] px-2 py-0.5 font-mono text-xs text-[var(--ink-primary)]">
                  {key}
                </kbd>
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}

/**
 * Exact 1:1 SVG recreation of Android's Obsidian Ink (`#0B0D10`) adaptive launcher icon
 * (3 rounded ledger lines + bold rounded checkmark from `ic_launcher_foreground.xml`).
 */
export function AttendoMark({ size = 28, className = '' }: { size?: number; className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 108 108"
      width={size}
      height={size}
      className={className}
      aria-hidden="true"
    >
      <rect
        x="1"
        y="1"
        width="106"
        height="106"
        rx="23"
        fill="#0B0D10"
        stroke="rgba(255,255,255,0.14)"
        strokeWidth="2"
      />
      <path
        d="M30 41 H56"
        fill="none"
        stroke="#8E95A0"
        strokeWidth="5.5"
        strokeLinecap="round"
      />
      <path
        d="M30 54 H45"
        fill="none"
        stroke="#8E95A0"
        strokeWidth="5.5"
        strokeLinecap="round"
      />
      <path
        d="M30 67 H41"
        fill="none"
        stroke="#8E95A0"
        strokeWidth="5.5"
        strokeLinecap="round"
      />
      <path
        d="M54 60 L62 68 L78 43"
        fill="none"
        stroke="#FFFFFF"
        strokeWidth="8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function downloadBinaryFile(filename: string, bytes: Uint8Array, mimeType: string): void {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: mimeType });
  downloadBlobFile(filename, blob, mimeType);
}

export function downloadTextFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  downloadBlobFile(filename, blob, mimeType);
}

function downloadBlobFile(filename: string, blob: Blob, mimeType: string): void {
  // On iOS Safari, prefer Web Share API (`navigator.share({ files })`) when supported
  // so users can save `.pdf`, `.json`, and `.csv` exports straight to Files / iCloud Drive.
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    const ua = navigator.userAgent || '';
    const isIos =
      /iPhone|iPad|iPod/i.test(ua) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (isIos && typeof File !== 'undefined') {
      const file = new File([blob], filename, { type: mimeType });
      const nav = navigator as Navigator & {
        canShare?: (data: ShareData) => boolean;
      };
      if (!nav.canShare || nav.canShare({ files: [file] })) {
        void navigator.share({ files: [file], title: filename }).catch((err: unknown) => {
          // Do not trigger a duplicate fallback download if the user dismissed the iOS share sheet.
          if (err instanceof DOMException && err.name === 'AbortError') return;
          triggerAnchorDownload(blob, filename);
        });
        return;
      }
    }
  }

  triggerAnchorDownload(blob, filename);
}

function triggerAnchorDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Defer revocation so Safari/WebKit does not abort the download before reading the blob.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function formatShortDate(iso: IsoDate): string {
  const [year = 2026, month = 1, day = 1] = iso.split('-').map(Number);
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

export function getWeekStartMonday(iso: IsoDate): IsoDate {
  const dow = dayOfWeekOf(iso);
  const offsets: Record<string, number> = {
    MONDAY: 0,
    TUESDAY: -1,
    WEDNESDAY: -2,
    THURSDAY: -3,
    FRIDAY: -4,
    SATURDAY: -5,
    SUNDAY: -6,
  };
  return addDays(iso, offsets[dow] ?? 0);
}

export { AlertCircle, Check };
