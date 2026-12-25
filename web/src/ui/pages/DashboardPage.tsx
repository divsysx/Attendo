import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, CalendarDays, Download, Inbox, Sparkles } from 'lucide-react';
import {
  AttendanceEngine,
  Percent,
  TimeGrid,
} from '../../core';
import { useApp } from '../AppContext';
import {
  GroupedSurface,
  TargetMarginGauge,
  downloadTextFile,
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
    showToast,
  } = useApp();
  const navigate = useNavigate();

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

  const backlogSessions = useMemo(
    () => sessionModels.filter((s) => s.isBacklogEligibleOn(nowParts)),
    [sessionModels, nowParts],
  );

  const todaySessions = useMemo(
    () =>
      sessionModels
        .filter((s) => s.date === today)
        .sort((a, b) => a.startHour - b.startHour),
    [sessionModels, today],
  );

  const courseRows = useMemo(() => {
    return courseModels.map((course) => {
      const cSessions = sessionModels.filter((s) => s.courseId === course.id);
      const cPatterns = patternModels.filter((p) => p.courseId === course.id);
      const tally = AttendanceEngine.tallyOf(attendanceWindow.filter(cSessions));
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
      const isMet =
        tally.unitsHeld > 0 &&
        BigInt(tally.unitsAttended) * 10_000n >=
          BigInt(course.targetPercent.basisPoints) * BigInt(tally.unitsHeld);
      return { course, tally, advice, pct, isMet };
    });
  }, [
    courseModels,
    sessionModels,
    patternModels,
    attendanceWindow,
    calendar,
    activeSemesterModel,
    today,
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
      `attendo-${activeSemester?.year ?? 'term'}-${activeSemester?.type ?? 'semester'}.csv`,
      csv,
      'text/csv;charset=utf-8',
    );
    showToast('Semester attendance CSV exported');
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

  return (
    <div className="space-y-5">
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
      <div className="grid gap-5 lg:grid-cols-[1fr_340px] lg:items-start">
        {/* Primary left pane: Overall gauge + Courses ledger */}
        <div className="space-y-5">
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
              {courseRows.map(({ course, tally, pct, isMet }) => (
                <li key={course.id}>
                  <Link
                    to={`/courses/${course.id}`}
                    className="flex min-h-[56px] items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-[var(--bg-surface-interactive)]"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-[var(--ink-primary)]">
                        {course.code}{' '}
                        <span className="font-normal text-[var(--ink-muted)]">
                          · {course.name}
                        </span>
                      </p>
                      <p className="tabular-nums mt-0.5 text-xs text-[var(--ink-muted)]">
                        {tally.unitsAttended}/{tally.unitsHeld}h · Target{' '}
                        {course.targetPercent.format(0)}%
                      </p>
                    </div>
                    <span
                      className="tabular-nums w-[64px] shrink-0 text-right text-sm font-semibold"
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
                  </Link>
                </li>
              ))}
            </ul>
          </GroupedSurface>
        </div>

        {/* Right pane: Backlog triage + Today card */}
        <div className="space-y-5">
          {backlogSessions.length > 0 && (
            <GroupedSurface className="p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <Inbox
                    className="mt-0.5 h-4 w-4 shrink-0 text-[var(--band-awaiting-text)]"
                    aria-hidden="true"
                  />
                  <div>
                    <h2 className="text-sm font-semibold text-[var(--ink-primary)]">
                      Backlog review
                    </h2>
                    <p className="tabular-nums mt-0.5 text-xs text-[var(--ink-muted)]">
                      {backlogSessions.length} unreviewed{' '}
                      {backlogSessions.length === 1 ? 'session' : 'sessions'} waiting
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => navigate('/triage')}
                  className="inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-[var(--accent-primary)] px-3 text-xs font-semibold text-[var(--accent-on-primary)]"
                >
                  Triage
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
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
                <Link
                  to={`/day/${today}`}
                  className="text-xs font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                >
                  Open day
                </Link>
              }
            >
              {todaySessions.length === 0 ? (
                <p className="px-4 py-4 text-xs text-[var(--ink-muted)]">
                  No classes scheduled for today.
                </p>
              ) : (
                <ul className="divide-y divide-[var(--border-hairline)]">
                  {todaySessions.map((s) => {
                    const c = courseById.get(s.courseId);
                    return (
                      <li key={s.id}>
                        <Link
                          to={`/day/${today}`}
                          className="flex items-center justify-between gap-3 px-4 py-3 text-xs hover:bg-[var(--bg-surface-interactive)]"
                        >
                          <div className="min-w-0">
                            <p className="truncate font-medium text-[var(--ink-primary)]">
                              {c ? c.code : `Course #${s.courseId}`}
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
