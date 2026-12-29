import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, CalendarDays, CheckCheck, Download, Inbox, Sparkles } from 'lucide-react';
import {
  AttendanceCsv,
  AttendanceEngine,
  Percent,
  TimeGrid,
  UnitMask,
  compareIsoDate,
} from '../../core';
import { useApp } from '../AppContext';
import {
  GroupedSurface,
  TargetMarginGauge,
  downloadTextFile,
  formatAdviceLine,
  formatShortDate,
} from '../components/Primitives';
import { OnboardingGrid } from './LoginAndCallback';

export function DashboardPage() {
  const {
    loadingData,
    today,
    nowParts,
    activeSemester,
    activeSemesterModel,
    courseModels,
    patternModels,
    sessionModels,
    backlogSessions,
    settings,
    calendar,
    window: attendanceWindow,
    effectiveTermEnd,
    isPostTerm,
    otaNotice,
    dismissOtaNotice,
    showPostTermCsvDialog,
    dismissPostTermCsvDialog,
    services,
    reload,
    showToast,
  } = useApp();
  const navigate = useNavigate();
  const [bulkBusy, setBulkBusy] = useState(false);

  const overallTarget = useMemo(
    () => Percent.ofBasisPoints(settings.overallTargetBp),
    [settings.overallTargetBp],
  );

  const overallTally = useMemo(
    () => AttendanceEngine.tallyOf(attendanceWindow.filter(sessionModels)),
    [sessionModels, attendanceWindow],
  );

  const overallAdvice = useMemo(() => {
    const remaining = AttendanceEngine.remainingScheduledUnits({
      patterns: patternModels,
      sessions: sessionModels,
      today,
      calendar,
      semester: activeSemesterModel,
      window: attendanceWindow,
    });
    return AttendanceEngine.adviseForTerm(
      overallTally,
      overallTarget,
      remaining,
      today,
      effectiveTermEnd,
    );
  }, [
    patternModels,
    sessionModels,
    calendar,
    activeSemesterModel,
    attendanceWindow,
    today,
    overallTally,
    overallTarget,
    effectiveTermEnd,
  ]);

  const backlogDates = useMemo(() => {
    return Array.from(new Set(backlogSessions.map((s) => s.date))).sort(compareIsoDate);
  }, [backlogSessions]);

  const backlogDaysCount = backlogDates.length;
  const backlogTargetDate = backlogDates[0] ?? null;

  const todaySessions = useMemo(
    () =>
      sessionModels
        .filter((s) => s.date === today)
        .sort((a, b) => a.startHour - b.startHour),
    [sessionModels, today],
  );

  const todayScheduled = useMemo(
    () => todaySessions.filter((s) => s.status === 'SCHEDULED'),
    [todaySessions],
  );

  const scopeLabel = useMemo(() => {
    if (settings.attendanceBasis === 'PERSONAL' && settings.joinedOn) {
      return `Counting from ${formatShortDate(settings.joinedOn)}`;
    }
    if (isPostTerm) {
      return `Term ended ${formatShortDate(effectiveTermEnd)}`;
    }
    return null;
  }, [settings.attendanceBasis, settings.joinedOn, isPostTerm, effectiveTermEnd]);

  const courseRows = useMemo(() => {
    return courseModels.map((course) => {
      const cSessions = sessionModels.filter((s) => s.courseId === course.id);
      const cPatterns = patternModels.filter((p) => p.courseId === course.id);
      const tally = AttendanceEngine.tallyOf(attendanceWindow.filter(cSessions));
      const awaitingCount = cSessions.filter((s) => s.isBacklogEligibleOn(nowParts)).length;
      const remaining = AttendanceEngine.remainingScheduledUnits({
        patterns: cPatterns,
        sessions: cSessions,
        today,
        calendar,
        semester: activeSemesterModel,
        window: attendanceWindow,
      });
      const advice = AttendanceEngine.adviseForTerm(
        tally,
        course.targetPercent,
        remaining,
        today,
        effectiveTermEnd,
      );
      const pct = tally.percent;
      const fillPct =
        tally.unitsHeld > 0
          ? Math.min(100, Math.max(0, (tally.unitsAttended / tally.unitsHeld) * 100))
          : 0;
      const isMet =
        tally.unitsHeld > 0 &&
        BigInt(tally.unitsAttended) * 10_000n >=
          BigInt(course.targetPercent.basisPoints) * BigInt(tally.unitsHeld);
      return { course, tally, advice, pct, fillPct, isMet, awaitingCount };
    });
  }, [
    courseModels,
    sessionModels,
    patternModels,
    attendanceWindow,
    calendar,
    activeSemesterModel,
    today,
    nowParts,
    effectiveTermEnd,
  ]);

  const courseById = useMemo(
    () => new Map(courseModels.map((c) => [c.id, c])),
    [courseModels],
  );

  async function handleExportSemesterCsv() {
    const csv = await services.backupService.exportCsv({
      semesterId: activeSemester?.id,
      window: attendanceWindow,
    });
    downloadTextFile(
      AttendanceCsv.suggestedFileName(today),
      csv,
      'text/csv;charset=utf-8',
    );
    showToast('Semester attendance CSV exported');
  }

  async function handleMarkTodayPresent() {
    if (todayScheduled.length === 0 || bulkBusy) return;
    setBulkBusy(true);
    try {
      for (const s of todayScheduled) {
        await services.repo.approveSession(s.id, UnitMask.allPresent(s.unitsPlanned).bits);
      }
      await reload();
      showToast(`Marked ${todayScheduled.length} classes present`);
    } finally {
      setBulkBusy(false);
    }
  }

  async function handleBacklogBulk(action: 'absent' | 'cancel') {
    if (backlogSessions.length === 0 || bulkBusy) return;
    setBulkBusy(true);
    try {
      const ids = backlogSessions.map((s) => s.id);
      for (const s of backlogSessions) {
        if (action === 'absent') {
          await services.repo.markSessionAbsent(s.id);
        } else {
          await services.repo.cancelSession(s.id, 'FACULTY_CANCELLED', null);
        }
      }
      await reload();
      showToast(
        action === 'absent'
          ? `Marked ${ids.length} past classes absent`
          : `Cancelled ${ids.length} past classes`,
        async () => {
          for (const id of ids) {
            await services.repo.reopenSession(id);
          }
          await reload();
        },
      );
    } finally {
      setBulkBusy(false);
    }
  }

  if (loadingData) {
    return (
      <div className="py-12 text-center text-sm text-[var(--ink-muted)]">
        Loading attendance…
      </div>
    );
  }

  if (courseModels.length === 0) {
    return <OnboardingGrid />;
  }

  const greeting = settings.displayName?.trim()
    ? `Hi, ${settings.displayName.trim()}`
    : 'Attendance';
  const subtitleParts = [
    formatShortDate(today),
    activeSemesterModel ? activeSemesterModel.label : null,
    settings.section ? settings.section : null,
  ].filter(Boolean);

  return (
    <div className="space-y-5">
      {/* Greeting & context header */}
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--ink-primary)]">
            {greeting}
          </h1>
          <p className="text-xs text-[var(--ink-muted)]">{subtitleParts.join(' · ')}</p>
        </div>
        {scopeLabel && (
          <span className="rounded-md bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--ink-muted)] border border-[var(--border-hairline)]">
            {scopeLabel}
          </span>
        )}
      </div>

      {/* One-time OTA Timetable updated banner */}
      {otaNotice && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-3"
        >
          <div className="flex items-center gap-2.5 text-sm">
            <Sparkles className="h-4 w-4 text-[var(--ink-primary)]" aria-hidden="true" />
            <div>
              <span className="font-semibold text-[var(--ink-primary)]">Timetable updated</span>
              <span className="ml-2 text-xs text-[var(--ink-muted)]">{otaNotice.summary}</span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void dismissOtaNotice()}
            className="min-h-[36px] rounded-lg bg-[var(--accent-primary)] px-3 text-xs font-semibold text-[var(--accent-on-primary)]"
          >
            Got it
          </button>
        </div>
      )}

      {/* Calm post-term Export attendance CSV strip */}
      {isPostTerm && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-3">
          <div className="text-sm">
            <p className="font-medium text-[var(--ink-primary)]">
              Term ended on {formatShortDate(effectiveTermEnd)}
            </p>
            <p className="text-xs text-[var(--ink-muted)]">
              Save a spreadsheet copy of this semester&apos;s attendance record.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleExportSemesterCsv()}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)]"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            Export attendance CSV
          </button>
        </div>
      )}

      {/* Focused 2-pane Desktop split */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        {/* Primary left pane: Overall gauge + Courses */}
        <div className="contents lg:block lg:space-y-5">
          <GroupedSurface className="p-5">
            <TargetMarginGauge
              attendedUnits={overallTally.unitsAttended}
              conductedUnits={overallTally.unitsHeld}
              target={overallTarget}
              advice={overallAdvice}
              label="Overall attendance"
            />
          </GroupedSurface>

          <GroupedSurface
            title="Courses"
            className="order-last"
            action={
              <Link
                to="/courses"
                className="text-xs font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
              >
                Manage
              </Link>
            }
          >
            <ul className="divide-y divide-[var(--border-hairline)]">
              {courseRows.map(({ course, tally, advice, pct, fillPct, isMet, awaitingCount }) => {
                const targetMarker = Math.min(100, Math.max(0, course.targetPercent.basisPoints / 100));
                const barColor =
                  tally.unitsHeld === 0
                    ? 'var(--border-strong)'
                    : isMet
                      ? 'var(--band-full-text)'
                      : 'var(--band-absent-text)';

                return (
                  <li key={course.id}>
                    <Link
                      to={`/courses/${course.id}`}
                      className="block px-4 py-3.5 transition-colors hover:bg-[var(--bg-surface-interactive)]"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="min-w-0 text-pretty text-sm font-medium [overflow-wrap:anywhere] text-[var(--ink-primary)]">
                              {course.code}{' '}
                              <span className="font-normal text-[var(--ink-muted)]">
                                · {course.name}
                              </span>
                            </p>
                            {awaitingCount > 0 && (
                              <span className="band-awaiting tabular-nums rounded px-1.5 py-0.5 text-[10px] font-medium">
                                {awaitingCount} to review
                              </span>
                            )}
                          </div>
                          <p className="tabular-nums mt-0.5 text-xs text-[var(--ink-muted)]">
                            {tally.unitsAttended}/{tally.unitsHeld}h · Target{' '}
                            {course.targetPercent.format(2)}%
                          </p>
                        </div>
                        <span
                          className="tabular-nums w-[68px] shrink-0 text-right text-sm font-semibold"
                          style={{
                            color:
                              tally.unitsHeld === 0
                                ? 'var(--ink-muted)'
                                : isMet
                                  ? 'var(--band-full-text)'
                                  : 'var(--band-absent-text)',
                          }}
                        >
                          {pct ? `${pct.format(2)}%` : '—'}
                        </span>
                      </div>

                      <div className="relative mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-surface-subtle)]">
                        <div
                          className="h-full rounded-full"
                          style={{ width: `${fillPct}%`, backgroundColor: barColor }}
                        />
                        <div
                          aria-hidden="true"
                          className="target-notch absolute top-0 bottom-0 w-0.5"
                          style={{ left: `clamp(0px, ${targetMarker}%, 100% - 2px)` }}
                        />
                      </div>

                      <p className="mt-1.5 text-[11px] text-[var(--ink-muted)]">
                        {formatAdviceLine(advice, course.targetPercent)}
                      </p>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </GroupedSurface>
        </div>

        {/* Right pane: Backlog review + Today card */}
        <div className="space-y-5">
          {backlogSessions.length > 0 && (
            <GroupedSurface className="space-y-3 p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <Inbox
                    className="mt-0.5 h-4 w-4 shrink-0 text-[var(--band-awaiting-text)]"
                    aria-hidden="true"
                  />
                  <div>
                    <h2 className="text-sm font-semibold text-[var(--ink-primary)]">
                      {backlogDaysCount} {backlogDaysCount === 1 ? 'day' : 'days'} to review
                    </h2>
                    <p className="tabular-nums mt-0.5 text-xs text-[var(--ink-muted)]">
                      {backlogSessions.length} unreviewed{' '}
                      {backlogSessions.length === 1 ? 'class' : 'classes'} waiting
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (backlogTargetDate) navigate(`/day/${backlogTargetDate}`);
                  }}
                  title={
                    backlogTargetDate
                      ? `Review ${formatShortDate(backlogTargetDate)}`
                      : 'Review backlog'
                  }
                  className="inline-flex min-h-11 items-center gap-1 rounded-lg bg-[var(--accent-primary)] px-3 text-xs font-semibold text-[var(--accent-on-primary)] lg:min-h-9"
                >
                  Review
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>

              <div className="flex items-center gap-2 border-t border-[var(--border-hairline)] pt-2.5">
                <button
                  type="button"
                  disabled={bulkBusy}
                  onClick={() => void handleBacklogBulk('absent')}
                  className="min-h-[34px] flex-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)] disabled:opacity-50"
                >
                  Mark all missed
                </button>
                <button
                  type="button"
                  disabled={bulkBusy}
                  onClick={() => void handleBacklogBulk('cancel')}
                  className="min-h-[34px] flex-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)] disabled:opacity-50"
                >
                  Cancel all
                </button>
              </div>

              <div className="flex justify-end">
                <Link
                  to="/triage"
                  className="text-[11px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:underline"
                >
                  Quick triage queue
                </Link>
              </div>
            </GroupedSurface>
          )}

          {/* Today / Post-term collapse */}
          {isPostTerm ? (
            <GroupedSurface className="p-4">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <CalendarDays
                    className="h-4 w-4 shrink-0 text-[var(--ink-muted)]"
                    aria-hidden="true"
                  />
                  <p className="text-sm text-[var(--ink-primary)]">
                    Term ended on {formatShortDate(effectiveTermEnd)} ·{' '}
                    <Link
                      to={`/day/${effectiveTermEnd}`}
                      className="font-medium underline underline-offset-2"
                    >
                      Browse past days
                    </Link>
                  </p>
                </div>
              </div>
            </GroupedSurface>
          ) : (
            <GroupedSurface
              title={`Today · ${formatShortDate(today)}`}
              action={
                <>
                  <Link
                    to={`/day/${today}`}
                    aria-label="Review today"
                    className="inline-flex min-h-11 items-center gap-1 rounded-lg bg-[var(--accent-primary)] px-3 text-xs font-semibold text-[var(--accent-on-primary)] lg:hidden"
                  >
                    Review <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </Link>
                  <Link
                    to={`/day/${today}`}
                    className="hidden text-xs font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)] lg:inline"
                  >
                    Open day
                  </Link>
                </>
              }
            >
              {todaySessions.length === 0 ? (
                <p className="px-4 py-4 text-xs text-[var(--ink-muted)]">
                  No classes scheduled for today.
                </p>
              ) : (
                <div>
                  <p className="px-4 py-3 text-xs text-[var(--ink-muted)] lg:hidden">
                    {todayScheduled.length === 0 ? 'All caught up for today' :
                      `${todayScheduled.length} ${todayScheduled.length === 1 ? 'class' : 'classes'} to review`}
                  </p>
                  <div className="hidden lg:block">
                    {todayScheduled.length > 0 ? (
                      <div className="border-b border-[var(--border-hairline)] px-4 py-2.5">
                        <button
                          type="button"
                          disabled={bulkBusy}
                          onClick={() => void handleMarkTodayPresent()}
                          className="inline-flex min-h-[36px] w-full items-center justify-center gap-1.5 rounded-lg bg-[var(--accent-primary)] px-3 text-xs font-semibold text-[var(--accent-on-primary)] disabled:opacity-60"
                        >
                          <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
                          Mark all present ({todayScheduled.length})
                        </button>
                      </div>
                    ) : (
                      <p className="border-b border-[var(--border-hairline)] px-4 py-2 text-xs text-[var(--band-full-text)]">
                        All caught up for today
                      </p>
                    )}
                    <ul className="divide-y divide-[var(--border-hairline)]">
                      {todaySessions.map((s) => {
                        const c = courseById.get(s.courseId);
                        if (!c) return null;
                        return (
                          <li key={s.id}>
                            <Link
                              to={`/day/${today}`}
                              className="flex items-center justify-between gap-3 px-4 py-3 text-xs hover:bg-[var(--bg-surface-interactive)]"
                            >
                              <div className="min-w-0">
                                <p className="truncate font-medium text-[var(--ink-primary)]">
                                  {c.code}
                                </p>
                                <p className="tabular-nums text-[var(--ink-muted)]">
                                  {TimeGrid.rangeLabel(s.startHour, s.unitsPlanned)}
                                  {s.room ? ` · ${s.room}` : ''}
                                </p>
                              </div>
                              <span className="shrink-0 text-[11px] text-[var(--ink-muted)]">
                                {s.status === 'SCHEDULED'
                                  ? 'Review'
                                  : s.status === 'CANCELLED'
                                    ? 'Cancelled'
                                    : `${s.unitsAttended}/${s.unitsPlanned}h`}
                              </span>
                            </Link>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                </div>
              )}
            </GroupedSurface>
          )}
        </div>
      </div>

      {/* One-time post-term CSV dialog (non-outside-dismissible) */}
      {showPostTermCsvDialog && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Export semester attendance CSV"
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-4"
        >
          <div className="w-full max-w-sm rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 shadow-xl">
            <h2 className="text-base font-semibold text-[var(--ink-primary)]">
              Semester finished
            </h2>
            <p className="mt-1.5 text-sm text-[var(--ink-muted)]">
              Your term ended on {formatShortDate(effectiveTermEnd)}. Export your attendance as a
              CSV file for your records.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => dismissPostTermCsvDialog()}
                className="min-h-[44px] rounded-lg border border-[var(--border-hairline)] px-4 text-sm text-[var(--ink-primary)]"
              >
                Dismiss
              </button>
              <button
                type="button"
                onClick={async () => {
                  await handleExportSemesterCsv();
                  dismissPostTermCsvDialog();
                }}
                className="min-h-[44px] rounded-lg bg-[var(--accent-primary)] px-4 text-sm font-semibold text-[var(--accent-on-primary)]"
              >
                Export CSV
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
