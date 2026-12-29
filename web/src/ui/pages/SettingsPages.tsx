import React, { useEffect, useMemo, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import {
  ChevronRight,
  CloudOff,
  Coffee,
  Download,
  ExternalLink,
  LogOut,
  RefreshCw,
  RotateCcw,
  Star,
  Trash2,
} from 'lucide-react';
import {
  AttendanceCsv,
  AttendanceEngine,
  BackupCodec,
  addDays,
  dayOfWeekOf,
  type AttendanceBasisName,
  type BackupSnapshot,
  type IsoDate,
} from '../../core';
import { useApp, type ThemeMode } from '../AppContext';
import {
  GroupedSurface,
  InfoDisclosure,
  PercentPicker,
  downloadTextFile,
  formatShortDate,
} from '../components/Primitives';

export function SettingsPage() {
  const {
    today,
    settings,
    calendar,
    saturdayIsRecurring,
    effectiveTimetable,
    theme,
    setTheme,
    showDetailedExplanations,
    setShowDetailedExplanations,
    pendingRollover,
    rolloverDeferred,
    openRolloverGate,
    updateSettings,
    checkTimetableUpdate,
    showToast,
  } = useApp();

  const [nameDraft, setNameDraft] = useState(settings.displayName ?? '');
  const [checkingTimetable, setCheckingTimetable] = useState(false);

  useEffect(() => {
    setNameDraft(settings.displayName ?? '');
  }, [settings.displayName]);

  const termStats = useMemo(() => {
    const allDays = calendar.teachingDaysBetween(calendar.termStart, calendar.termEnd);
    const elapsedEnd = today < calendar.termEnd ? today : calendar.termEnd;
    const elapsedDays =
      elapsedEnd >= calendar.termStart
        ? calendar.teachingDaysBetween(calendar.termStart, elapsedEnd).length
        : 0;
    return { total: allDays.length, elapsed: elapsedDays };
  }, [calendar, today]);

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <h1 className="text-xl font-semibold tracking-tight text-[var(--ink-primary)]">Settings</h1>

      {/* Deferred rollover row */}
      {pendingRollover?.kind === 'RolloverRequired' && rolloverDeferred && (
        <GroupedSurface className="p-4">
          <button
            type="button"
            onClick={() => openRolloverGate()}
            className="flex w-full items-center justify-between gap-3 text-left"
          >
            <div>
              <p className="text-sm font-semibold text-[var(--ink-primary)]">
                New semester available · Start rollover
              </p>
              <p className="text-xs text-[var(--ink-muted)]">
                {pendingRollover.bundled.type} {pendingRollover.bundled.year} timetable is ready.
              </p>
            </div>
            <ChevronRight className="h-4 w-4 text-[var(--ink-muted)]" aria-hidden="true" />
          </button>
        </GroupedSurface>
      )}

      {/* Profile & Term */}
      <GroupedSurface title="Profile & Term" className="divide-y divide-[var(--border-hairline)]">
        <div className="space-y-2 px-4 py-3.5">
          <label
            htmlFor="settings-display-name"
            className="block text-sm font-medium text-[var(--ink-primary)]"
          >
            Your name
          </label>
          <div className="flex gap-2">
            <input
              id="settings-display-name"
              type="text"
              maxLength={24}
              value={nameDraft}
              onChange={(e) => setNameDraft(e.target.value)}
              onBlur={() => {
                const trimmed = nameDraft.trim() || null;
                if (trimmed !== (settings.displayName ?? null)) {
                  void updateSettings({ displayName: trimmed });
                  showToast('Name updated');
                }
              }}
              placeholder="Optional (shown on dashboard and PDF)"
              className="min-h-[40px] flex-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-sm text-[var(--ink-primary)]"
            />
          </div>
        </div>

        <div className="min-w-0 space-y-3 px-4 py-3.5">
          <div className="grid min-w-0 w-full max-w-full box-border grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="min-w-0 w-full max-w-full box-border">
              <label
                htmlFor="settings-term-start"
                className="block text-xs font-medium text-[var(--ink-muted)]"
              >
                Term start
              </label>
              <input
                id="settings-term-start"
                type="date"
                value={calendar.termStart}
                onChange={(e) => {
                  const val = e.target.value as IsoDate;
                  if (/^\d{4}-\d{2}-\d{2}$/.test(val) && val <= calendar.termEnd) {
                    void updateSettings({ termStart: val });
                    showToast('Term start updated');
                  }
                }}
                className="mt-1 min-h-[40px] min-w-0 w-full max-w-full box-border rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 text-sm text-[var(--ink-primary)]"
              />
            </div>
            <div className="min-w-0 w-full max-w-full box-border">
              <label
                htmlFor="settings-term-end"
                className="block text-xs font-medium text-[var(--ink-muted)]"
              >
                Term end
              </label>
              <input
                id="settings-term-end"
                type="date"
                value={calendar.termEnd}
                onChange={(e) => {
                  const val = e.target.value as IsoDate;
                  if (/^\d{4}-\d{2}-\d{2}$/.test(val) && val >= calendar.termStart) {
                    void updateSettings({ termEnd: val });
                    showToast('Term end updated');
                  }
                }}
                className="mt-1 min-h-[40px] min-w-0 w-full max-w-full box-border rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 text-sm text-[var(--ink-primary)]"
              />
            </div>
          </div>
          <p className="tabular-nums text-xs text-[var(--ink-muted)]">
            {termStats.total} teaching days · {termStats.elapsed} elapsed
          </p>
        </div>

        <div className="space-y-2.5 px-4 py-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-sm font-medium text-[var(--ink-primary)]">Your section</p>
              <p className="text-xs text-[var(--ink-muted)]">
                {settings.section
                  ? `${settings.section}${settings.batch ? ` · Batch ${settings.batch}` : ''}`
                  : 'Not set'}
                {effectiveTimetable?.revision ? ` · Timetable ${effectiveTimetable.revision}` : ''}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Link
                to="/seed"
                className="inline-flex min-h-[36px] items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs font-medium text-[var(--ink-primary)]"
              >
                Add from timetable
              </Link>
              {settings.section && (
                <button
                  type="button"
                  onClick={async () => {
                    await updateSettings({ section: null, batch: null });
                    showToast('Section cleared');
                  }}
                  className="min-h-[36px] rounded-lg border border-[var(--border-hairline)] px-3 text-xs text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                >
                  Clear
                </button>
              )}
            </div>
          </div>
          <button
            type="button"
            disabled={checkingTimetable}
            onClick={async () => {
              setCheckingTimetable(true);
              try {
                const res = await checkTimetableUpdate();
                showToast(
                  res.rolloverTriggered
                    ? `New semester timetable ready (${res.revision ?? 'update'})`
                    : res.migrationApplied || res.updated
                      ? `Updated to timetable ${res.revision ?? ''}`.trim()
                      : 'Timetable is up to date',
                  undefined,
                  'Dismiss timetable update',
                );
              } finally {
                setCheckingTimetable(false);
              }
            }}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs font-medium text-[var(--ink-primary)] disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${checkingTimetable ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            {checkingTimetable ? 'Checking…' : 'Check for timetable update'}
          </button>
        </div>
      </GroupedSurface>

      {/* Navigation rows */}
      <GroupedSurface title="Attendance & Data">
        <ul className="divide-y divide-[var(--border-hairline)]">
          {[
            {
              to: '/targets',
              title: 'Attendance targets',
              sub: 'Overall target, default course target, and start basis',
            },
            {
              to: '/holidays',
              title: 'Holidays',
              sub: 'Dates excluded from scheduled attendance',
            },
            {
              to: '/working-saturdays',
              title: 'Working Saturdays',
              sub: 'Saturdays that follow a weekday schedule',
            },
            {
              to: '/backup',
              title: 'Data & backup',
              sub: 'Export PDF, CSV, or verified JSON backups',
            },
            {
              to: '/account',
              title: 'Account',
              sub: 'Sign-in and sync',
            },
            {
              to: '/community',
              title: 'My reports and polls',
              sub: 'Queued reports, active submissions, and reputation',
            },
          ].filter(item => !saturdayIsRecurring || item.to !== '/working-saturdays').map((item) => (
            <li key={item.to}>
              <Link
                to={item.to}
                className="flex min-h-[56px] items-center justify-between gap-3 px-4 py-3 hover:bg-[var(--bg-surface-interactive)]"
              >
                <div>
                  <p className="text-sm font-medium text-[var(--ink-primary)]">{item.title}</p>
                  <p className="text-xs text-[var(--ink-muted)]">{item.sub}</p>
                </div>
                <ChevronRight className="h-4 w-4 text-[var(--ink-muted)]" aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
      </GroupedSurface>

      {/* Appearance & Explanations */}
      <GroupedSurface title="Appearance" className="divide-y divide-[var(--border-hairline)]">
        <div className="space-y-2.5 px-4 py-3.5">
          <div>
            <p className="text-sm font-medium text-[var(--ink-primary)]">Theme</p>
            <p className="text-xs text-[var(--ink-muted)]">
              Choose how Attendo looks on this browser.
            </p>
          </div>
          <div className="grid grid-cols-3 gap-2" role="group" aria-label="Theme">
            {(
              [
                ['system', 'System'],
                ['light', 'Light'],
                ['dark', 'Dark'],
              ] as Array<[ThemeMode, string]>
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                aria-pressed={theme === mode}
                onClick={() => setTheme(mode)}
                className={`min-h-[40px] whitespace-nowrap rounded-lg border px-2 text-xs font-medium ${
                  theme === mode
                    ? 'border-transparent bg-[var(--accent-primary)] text-[var(--accent-on-primary)]'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--ink-primary)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="px-4 py-3.5">
          <InfoDisclosure
            label="Show detailed explanations"
            text="When enabled, inline helper explanations across Attendo stay expanded instead of requiring a tap on the info icon."
            header={
              <label
                htmlFor="detailed-explanations-toggle"
                className="text-sm font-medium text-[var(--ink-primary)]"
              >
                Show detailed explanations
              </label>
            }
            trailing={
              <input
                id="detailed-explanations-toggle"
                type="checkbox"
                role="switch"
                aria-checked={showDetailedExplanations}
                checked={showDetailedExplanations}
                onChange={(e) => setShowDetailedExplanations(e.target.checked)}
                className="h-5 w-5 shrink-0 accent-[var(--accent-primary)]"
              />
            }
          />
        </div>
      </GroupedSurface>

      {/* Help & About */}
      <GroupedSurface title="About" className="divide-y divide-[var(--border-hairline)]">
        <div className="px-4 py-3.5">
          <InfoDisclosure
            label="How attendance is calculated"
            text="Attendance is counted strictly in class hours (1-hour lectures, 2- or 3-hour labs). Cancelled classes and unreviewed future classes are excluded. Threshold comparisons use exact integer arithmetic so 74.99% never rounds up to 75%."
            header={
              <span className="text-sm font-medium text-[var(--ink-primary)]">
                How attendance is calculated
              </span>
            }
          />
        </div>

        <a
          href="https://github.com/divsysx/Attendo/issues"
          target="_blank"
          rel="noopener noreferrer"
          className="flex min-h-[52px] items-center justify-between gap-3 px-4 py-3 text-sm text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)]"
        >
          <span>Report a bug or suggest an improvement</span>
          <ExternalLink className="h-4 w-4 text-[var(--ink-muted)]" aria-hidden="true" />
        </a>

        <a
          href="https://github.com/divsysx/Attendo"
          target="_blank"
          rel="noopener noreferrer"
          className="flex min-h-[52px] items-center justify-between gap-3 px-4 py-3 text-sm text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)]"
        >
          <span className="inline-flex items-center gap-2">
            <Star className="h-4 w-4 text-[var(--ink-muted)]" aria-hidden="true" />
            Star Attendo on GitHub
          </span>
          <ExternalLink className="h-4 w-4 text-[var(--ink-muted)]" aria-hidden="true" />
        </a>

        <a
          href="https://buymeacoffee.com/divsysx"
          target="_blank"
          rel="noopener noreferrer"
          className="flex min-h-[52px] items-center justify-between gap-3 px-4 py-3 text-sm text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)]"
        >
          <span className="inline-flex items-center gap-2">
            <Coffee className="h-4 w-4 text-[var(--ink-muted)]" aria-hidden="true" />
            Buy me a coffee
          </span>
          <ExternalLink className="h-4 w-4 text-[var(--ink-muted)]" aria-hidden="true" />
        </a>

        <div className="flex min-h-[52px] items-center justify-between gap-3 px-4 py-3 text-sm text-[var(--ink-primary)]">
          <span>Version</span>
          <span className="tabular-nums text-xs text-[var(--ink-muted)]">{__APP_VERSION__}</span>
        </div>
      </GroupedSurface>
    </div>
  );
}

export function TargetsPage() {
  const {
    settings,
    calendar,
    courseModels,
    updateSettings,
    applyDefaultTargetToActiveCourses,
    showToast,
  } = useApp();
  const [confirmApply, setConfirmApply] = useState(false);

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <h1 className="text-xl font-semibold tracking-tight text-[var(--ink-primary)]">
        Attendance targets
      </h1>

      <GroupedSurface className="space-y-6 p-5">
        <PercentPicker
          id="overall-target"
          label="Overall target"
          valueBp={settings.overallTargetBp}
          onChangeBp={(bp) => void updateSettings({ overallTargetBp: bp })}
        />

        <div className="space-y-3 border-t border-[var(--border-hairline)] pt-5">
          <PercentPicker
            id="default-course-target"
            label="Default course target"
            valueBp={settings.defaultTargetBp}
            onChangeBp={(bp) => void updateSettings({ defaultTargetBp: bp })}
          />
          {courseModels.length > 0 && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setConfirmApply(true)}
                className="min-h-[38px] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)]"
              >
                Apply to active courses ({courseModels.length})
              </button>
            </div>
          )}
        </div>

        <div className="space-y-3 border-t border-[var(--border-hairline)] pt-5">
          <InfoDisclosure
            label="Attendance counted from"
            text="University term counts every class from term start. Joined late excludes classes before your joining date."
            header={
              <p className="text-sm font-medium text-[var(--ink-primary)]">
                Attendance counted from
              </p>
            }
          />

          <div className="grid grid-cols-2 gap-2">
            {(
              [
                ['UNIVERSITY', 'University term'],
                ['PERSONAL', 'Joined late'],
              ] as Array<[AttendanceBasisName, string]>
            ).map(([basis, label]) => (
              <button
                key={basis}
                type="button"
                aria-pressed={settings.attendanceBasis === basis}
                onClick={() => {
                  void updateSettings({ attendanceBasis: basis });
                  showToast('Attendance basis updated');
                }}
                className={`min-h-[44px] rounded-lg border px-3 text-xs font-medium ${
                  settings.attendanceBasis === basis
                    ? 'border-transparent bg-[var(--accent-primary)] text-[var(--accent-on-primary)]'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--ink-primary)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {settings.attendanceBasis === 'PERSONAL' && (
            <div className="min-w-0 w-full max-w-full box-border space-y-2">
              <label
                htmlFor="joined-on-date"
                className="block text-xs font-medium text-[var(--ink-muted)]"
              >
                Your joining date
              </label>
              <input
                id="joined-on-date"
                type="date"
                min={calendar.termStart}
                max={calendar.termEnd}
                value={settings.joinedOn ?? ''}
                onChange={(e) =>
                  void updateSettings({
                    joinedOn: e.target.value ? (e.target.value as IsoDate) : null,
                  })
                }
                className="mt-1 min-w-0 w-full max-w-full box-border rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-sm text-[var(--ink-primary)]"
              />
              {!settings.joinedOn && (
                <p role="alert" className="text-xs text-[var(--band-awaiting-text)]">
                  Pick your joining date between {formatShortDate(calendar.termStart)} and{' '}
                  {formatShortDate(calendar.termEnd)} so earlier classes are excluded.
                </p>
              )}
            </div>
          )}
        </div>
      </GroupedSurface>

      {confirmApply && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Apply default target to active courses"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
        >
          <div className="w-full max-w-sm rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 shadow-xl">
            <h2 className="text-base font-semibold text-[var(--ink-primary)]">
              Apply to all active courses?
            </h2>
            <p className="mt-1.5 text-sm text-[var(--ink-muted)]">
              This updates the target for all {courseModels.length} active courses in this semester.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmApply(false)}
                className="min-h-[44px] rounded-lg border border-[var(--border-hairline)] px-4 text-sm text-[var(--ink-primary)]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  const count = await applyDefaultTargetToActiveCourses(settings.defaultTargetBp);
                  setConfirmApply(false);
                  showToast(`Updated target on ${count} courses`);
                }}
                className="min-h-[44px] rounded-lg bg-[var(--accent-primary)] px-4 text-sm font-semibold text-[var(--accent-on-primary)]"
              >
                Apply
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function DateListSettingsPage({
  mode,
}: {
  mode: 'holidays' | 'working-saturdays';
}) {
  const { settings, calendar, saturdayIsRecurring, updateSettings, showToast } = useApp();
  const [dateInput, setDateInput] = useState('');

  const isHolidays = mode === 'holidays';
  const title = isHolidays ? 'Holidays' : 'Working Saturdays';
  const dates = isHolidays ? settings.holidays : settings.workingSaturdays;

  const termSaturdays = useMemo(() => {
    if (isHolidays) return [];
    const list: IsoDate[] = [];
    let cur = calendar.termStart;
    let guard = 0;
    while (cur <= calendar.termEnd && guard < 400) {
      if (dayOfWeekOf(cur) === 'SATURDAY') {
        list.push(cur);
      }
      cur = addDays(cur, 1);
      guard += 1;
    }
    return list;
  }, [isHolidays, calendar.termStart, calendar.termEnd]);

  if (!isHolidays && saturdayIsRecurring) return <Navigate to="/settings" replace />;

  async function addDate(e: React.FormEvent) {
    e.preventDefault();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateInput)) return;
    const next = Array.from(new Set([...dates, dateInput])).sort();
    await updateSettings(isHolidays ? { holidays: next } : { workingSaturdays: next });
    setDateInput('');
    showToast(`Added ${formatShortDate(dateInput)}`);
  }

  async function toggleSaturday(sat: IsoDate) {
    const exists = dates.includes(sat);
    const next = exists ? dates.filter((d) => d !== sat) : [...dates, sat].sort();
    await updateSettings({ workingSaturdays: next });
    showToast(
      exists
        ? `Removed ${formatShortDate(sat)}`
        : `Marked ${formatShortDate(sat)} as working Saturday`,
    );
  }

  async function removeDate(d: IsoDate) {
    const next = dates.filter((x) => x !== d);
    await updateSettings(isHolidays ? { holidays: next } : { workingSaturdays: next });
    showToast(`Removed ${formatShortDate(d)}`);
  }

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <h1 className="text-xl font-semibold tracking-tight text-[var(--ink-primary)]">{title}</h1>

      {isHolidays ? (
        <>
          <GroupedSurface className="p-4">
            <form
              onSubmit={(e) => void addDate(e)}
              className="grid min-w-0 w-full max-w-full box-border grid-cols-1 items-center gap-2 sm:grid-cols-[minmax(0,1fr)_auto]"
            >
              <input
                type="date"
                min={calendar.termStart}
                max={calendar.termEnd}
                aria-label="Add holiday date"
                value={dateInput}
                onChange={(e) => setDateInput(e.target.value)}
                className="min-w-0 w-full max-w-full box-border rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-sm text-[var(--ink-primary)]"
              />
              <button
                type="submit"
                className="min-h-[44px] rounded-lg bg-[var(--accent-primary)] px-4 text-sm font-semibold text-[var(--accent-on-primary)]"
              >
                Add date
              </button>
            </form>
          </GroupedSurface>

          <GroupedSurface>
            {dates.length === 0 ? (
              <p className="p-4 text-xs text-[var(--ink-muted)]">No holidays configured.</p>
            ) : (
              <ul className="divide-y divide-[var(--border-hairline)]">
                {dates.map((d) => (
                  <li key={d} className="flex items-center justify-between px-4 py-3 text-sm">
                    <div>
                      <p className="font-medium text-[var(--ink-primary)]">{formatShortDate(d)}</p>
                      <p className="tabular-nums text-xs text-[var(--ink-muted)]">{d}</p>
                    </div>
                    <button
                      type="button"
                      aria-label={`Remove ${d}`}
                      onClick={() => void removeDate(d)}
                      className="inline-flex h-9 w-9 items-center justify-center rounded-md text-[var(--ink-muted)] hover:text-[var(--error-fg)]"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </GroupedSurface>
        </>
      ) : (
        <GroupedSurface className="space-y-4 p-4">
          <p className="text-xs text-[var(--ink-muted)]">
            Tap any Saturday in this term ({formatShortDate(calendar.termStart)} –{' '}
            {formatShortDate(calendar.termEnd)}) to mark it as a working Saturday.
          </p>
          {termSaturdays.length === 0 ? (
            <p className="text-xs text-[var(--ink-muted)]">No Saturdays in current term range.</p>
          ) : (
            <div className="flex flex-wrap gap-2" role="group" aria-label="Term Saturdays">
              {termSaturdays.map((sat) => {
                const active = dates.includes(sat);
                return (
                  <button
                    key={sat}
                    type="button"
                    aria-pressed={active}
                    onClick={() => void toggleSaturday(sat)}
                    className={`tabular-nums min-h-[40px] rounded-lg border px-3 text-xs font-medium ${
                      active
                        ? 'border-transparent bg-[var(--accent-primary)] text-[var(--accent-on-primary)]'
                        : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--ink-primary)]'
                    }`}
                  >
                    {formatShortDate(sat)}
                  </button>
                );
              })}
            </div>
          )}
        </GroupedSurface>
      )}
    </div>
  );
}

export function BackupPage() {
  const {
    services,
    auth,
    today,
    courseModels,
    sessionModels,
    window: attendanceWindow,
    hasSafetySnapshot,
    reload,
    undoLastRestore,
    showToast,
    exportSemesterRecordPdf,
    clearAllLocalData,
  } = useApp();

  const [rawJson, setRawJson] = useState<string | null>(null);
  const [decodedSnapshot, setDecodedSnapshot] = useState<BackupSnapshot | null>(null);
  const [preview, setPreview] = useState<{
    courseCount: number;
    sessionCount: number;
    patternCount: number;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [confirmUndoRestore, setConfirmUndoRestore] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [confirmClearLocal, setConfirmClearLocal] = useState(false);

  useEffect(() => {
    if (!confirmUndoRestore) return;
    function onEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') setConfirmUndoRestore(false);
    }
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [confirmUndoRestore]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const summary = useMemo(() => {
    const tally = AttendanceEngine.tallyOf(attendanceWindow.filter(sessionModels));
    const dates = sessionModels.map((s) => s.date).sort();
    return {
      courses: courseModels.length,
      sessions: sessionModels.length,
      pct: tally.percent ? `${tally.percent.format(2)}%` : '—',
      range:
        dates.length > 0
          ? `${formatShortDate(dates[0]!)} – ${formatShortDate(dates[dates.length - 1]!)}`
          : 'No sessions yet',
    };
  }, [courseModels.length, attendanceWindow, sessionModels]);

  async function onFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    try {
      const text = await file.text();
      const res = await BackupCodec.decode(text);
      if (!res.ok) {
        setPreview(null);
        setRawJson(null);
        setDecodedSnapshot(null);
        setError(res.problems.map((p) => p.message).join(' '));
        return;
      }
      setRawJson(text);
      setDecodedSnapshot(res.backup.snapshot);
      setPreview({
        courseCount: res.backup.snapshot.courses.length,
        sessionCount: res.backup.snapshot.sessions.length,
        patternCount: res.backup.snapshot.patterns.length,
      });
    } catch (err) {
      setPreview(null);
      setRawJson(null);
      setDecodedSnapshot(null);
      setError(err instanceof Error ? err.message : 'Could not read backup file.');
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <h1 className="text-xl font-semibold tracking-tight text-[var(--ink-primary)]">
        Data &amp; backup
      </h1>

      {/* On this browser summary */}
      <GroupedSurface title="On this browser" bodyClassName="p-4">
        <p className="mb-2 text-xs text-[var(--ink-muted)]">Current semester</p>
        <dl className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
          <div>
            <dt className="text-[var(--ink-muted)]">Courses</dt>
            <dd className="tabular-nums mt-0.5 text-sm font-semibold text-[var(--ink-primary)]">
              {summary.courses}
            </dd>
          </div>
          <div>
            <dt className="text-[var(--ink-muted)]">Classes</dt>
            <dd className="tabular-nums mt-0.5 text-sm font-semibold text-[var(--ink-primary)]">
              {summary.sessions}
            </dd>
          </div>
          <div>
            <dt className="text-[var(--ink-muted)]">Overall</dt>
            <dd className="tabular-nums mt-0.5 text-sm font-semibold text-[var(--ink-primary)]">
              {summary.pct}
            </dd>
          </div>
          <div>
            <dt className="text-[var(--ink-muted)]">History</dt>
            <dd className="mt-0.5 text-xs font-medium text-[var(--ink-primary)]">
              {summary.range}
            </dd>
          </div>
        </dl>
      </GroupedSurface>

      <GroupedSurface title="Export" bodyClassName="space-y-2.5 p-4">
        <button
          type="button"
          disabled={exportingPdf}
          onClick={async () => {
            setExportingPdf(true);
            try {
              await exportSemesterRecordPdf();
            } catch {
              showToast('Could not export PDF. Connect to download any missing fonts and try again.');
            } finally {
              setExportingPdf(false);
            }
          }}
          className="flex min-h-[44px] w-full items-center justify-between rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-4 text-sm font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)] disabled:opacity-60"
        >
          <span>{exportingPdf ? 'Generating PDF…' : 'Export semester record (PDF)'}</span>
          <Download className="h-4 w-4 text-[var(--ink-muted)]" aria-hidden="true" />
        </button>

        <button
          type="button"
          onClick={async () => {
            // Full-install CSV on Backup screen (no semesterId filter)
            const csv = await services.backupService.exportCsv();
            downloadTextFile(
              AttendanceCsv.suggestedFileName(today),
              csv,
              'text/csv;charset=utf-8',
            );
            showToast('Attendance CSV exported');
          }}
          className="flex min-h-[44px] w-full items-center justify-between rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-4 text-sm font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)]"
        >
          <span>Export attendance (CSV)</span>
          <Download className="h-4 w-4 text-[var(--ink-muted)]" aria-hidden="true" />
        </button>

        <button
          type="button"
          onClick={async () => {
            const json = await services.backupService.exportBackupJson();
            downloadTextFile(
              BackupCodec.suggestedFileName(today),
              json,
              'application/json;charset=utf-8',
            );
            showToast('Full backup JSON exported');
          }}
          className="flex min-h-[44px] w-full items-center justify-between rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-4 text-sm font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)]"
        >
          <span>Export full backup (JSON)</span>
          <Download className="h-4 w-4 text-[var(--ink-muted)]" aria-hidden="true" />
        </button>
      </GroupedSurface>

      <GroupedSurface title="Restore from JSON backup" bodyClassName="space-y-3 p-4">
        <label className="flex min-h-[44px] cursor-pointer items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-4 text-sm font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)]">
          <span>Choose backup file (.json)</span>
          <input
            type="file"
            accept=".json,application/json"
            onChange={(e) => void onFileSelect(e)}
            className="sr-only"
          />
        </label>

        {error && (
          <p role="alert" className="text-xs text-[var(--error-fg)]">
            {error}
          </p>
        )}

        {preview && rawJson && (
          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-subtle)] p-3 text-xs">
            <p className="font-semibold text-[var(--ink-primary)]">SHA-256 verified preview</p>
            <p className="tabular-nums mt-1 text-[var(--ink-muted)]">
              {preview.courseCount} courses · {preview.sessionCount} sessions ·{' '}
              {preview.patternCount} weekly slots
            </p>
            <button
              type="button"
              disabled={restoring}
              onClick={async () => {
                setRestoring(true);
                setError(null);
                try {
                  const res = await services.backupService.importBackupJson(rawJson, {
                    ownerUserId: auth.userId ?? undefined,
                    predecodedSnapshot: decodedSnapshot ?? undefined,
                    beforeReplace: async () => {
                      await services.syncEngine?.stopAndDrain();
                    },
                    afterReplace: () => {
                      services.syncEngine?.resume();
                    },
                  });
                  if (res.ok) {
                    await reload();
                    setPreview(null);
                    setRawJson(null);
                    setDecodedSnapshot(null);
                    showToast(`Restored ${res.coursesCount} courses`);
                  } else {
                    setError(res.problems.map((p) => p.message).join(' '));
                  }
                } catch (err) {
                  services.syncEngine?.resume();
                  setError(
                    err instanceof Error ? err.message : 'Restore failed. Please try again.',
                  );
                } finally {
                  setRestoring(false);
                }
              }}
              className="mt-3 min-h-[40px] rounded-lg bg-[var(--accent-primary)] px-4 text-xs font-semibold text-[var(--accent-on-primary)] disabled:opacity-60"
            >
              {restoring ? 'Restoring…' : 'Confirm restore'}
            </button>
          </div>
        )}
      </GroupedSurface>

      {/* Undo last restore (matches Android BackupScreen) */}
      {hasSafetySnapshot && (
        <GroupedSurface title="Undo" bodyClassName="space-y-3 p-4">
          <InfoDisclosure
            label="Undo last restore"
            text="A safety snapshot of your attendance was saved before the last backup restore. Restoring it replaces the current data with your previous snapshot and syncs the change."
            header={
              <p className="text-xs font-medium text-[var(--ink-primary)]">
                Restore the snapshot saved before your last import
              </p>
            }
          />
          <button
            type="button"
            disabled={undoing}
            onClick={() => setConfirmUndoRestore(true)}
            className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-4 text-sm font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)] disabled:opacity-60"
          >
            <RotateCcw className="h-4 w-4 text-[var(--ink-muted)]" aria-hidden="true" />
            <span>{undoing ? 'Restoring previous data…' : 'Restore previous data'}</span>
          </button>
        </GroupedSurface>
      )}

      {confirmUndoRestore && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Restore previous data"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
        >
          <div className="w-full max-w-sm rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 shadow-xl">
            <h2 className="text-base font-semibold text-[var(--ink-primary)]">
              Restore previous data?
            </h2>
            <p className="mt-1.5 text-sm text-[var(--ink-muted)]">
              This reverts your browser to the safety snapshot captured right before your last
              backup restore.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={undoing}
                onClick={() => setConfirmUndoRestore(false)}
                className="min-h-[44px] rounded-lg border border-[var(--border-hairline)] px-4 text-sm text-[var(--ink-primary)] disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={undoing}
                onClick={async () => {
                  setUndoing(true);
                  try {
                    const ok = await undoLastRestore();
                    setConfirmUndoRestore(false);
                    if (ok) {
                      showToast('Restored previous data');
                    }
                  } finally {
                    setUndoing(false);
                  }
                }}
                className="min-h-[44px] rounded-lg bg-[var(--accent-primary)] px-4 text-sm font-semibold text-[var(--accent-on-primary)] disabled:opacity-60"
              >
                {undoing ? 'Restoring…' : 'Restore'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Local-only destructive reset */}
      <GroupedSurface title="Clear local data" bodyClassName="space-y-2.5 p-4">
        <p className="text-xs leading-relaxed text-[var(--ink-muted)]">
          Removes all courses, sessions, and settings stored in this browser only. Your cloud
          account is not erased (use Settings → Account to delete cloud attendance data).
        </p>
        <button
          type="button"
          onClick={() => setConfirmClearLocal(true)}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[var(--border-hairline)] px-4 text-sm font-medium text-[var(--error-fg)] hover:bg-[var(--error-container)]"
        >
          <Trash2 className="h-4 w-4" aria-hidden="true" />
          Clear all Attendo data
        </button>
      </GroupedSurface>

      {confirmClearLocal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Confirm clear local data"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
        >
          <div className="w-full max-w-sm rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 shadow-xl">
            <h2 className="text-base font-semibold text-[var(--ink-primary)]">
              Clear all Attendo data on this browser?
            </h2>
            <p className="mt-1.5 text-sm text-[var(--ink-muted)]">
              Export a JSON backup first if you want to keep a copy. This clears local browser
              storage immediately.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmClearLocal(false)}
                className="min-h-[44px] rounded-lg border border-[var(--border-hairline)] px-4 text-sm text-[var(--ink-primary)]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  setConfirmClearLocal(false);
                  await clearAllLocalData();
                }}
                className="min-h-[44px] rounded-lg bg-[var(--error-container)] px-4 text-sm font-semibold text-[var(--error-on-container)]"
              >
                Clear local data
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function AccountPage() {
  const {
    today,
    syncStatus,
    lastSyncedAtMs,
    cloudClearedPaused,
    syncNow,
    deleteCloudAttendanceData,
    resumeSyncAfterCloudClear,
    services,
    showToast,
  } = useApp();
  const navigate = useNavigate();
  const githubUsername = services.authStore.getGithubUsername();

  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [cloudClearStep, setCloudClearStep] = useState<0 | 1 | 2>(0);
  const [cloudClearBusy, setCloudClearBusy] = useState(false);
  const [cloudClearError, setCloudClearError] = useState<string | null>(null);

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-[var(--ink-primary)]">Account</h1>
        <p className="mt-1 text-xs leading-relaxed text-[var(--ink-muted)]">
          An account backs up your attendance and syncs it across Android and Web. Your GitHub
          username appears only here and stays out of attendance, community data, and backups.
        </p>
      </div>

      {cloudClearedPaused && (
        <GroupedSurface className="space-y-3 p-4">
          <div className="flex items-start gap-2.5">
            <CloudOff className="mt-0.5 h-4 w-4 shrink-0 text-[var(--ink-primary)]" aria-hidden="true" />
            <div>
              <p className="text-sm font-semibold text-[var(--ink-primary)]">
                Cloud attendance data deleted · Sync is paused
              </p>
              <p className="mt-1 text-xs leading-relaxed text-[var(--ink-muted)]">
                Your attendance rows were erased from the cloud. Your local copy is still on this
                browser and will not re-upload automatically.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={async () => {
                const json = await services.backupService.exportBackupJson();
                downloadTextFile(
                  BackupCodec.suggestedFileName(today),
                  json,
                  'application/json;charset=utf-8',
                );
                showToast('Backup exported');
              }}
              className="min-h-[40px] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs font-medium text-[var(--ink-primary)]"
            >
              Export backup (JSON)
            </button>
            <button
              type="button"
              onClick={() => void resumeSyncAfterCloudClear()}
              className="min-h-[40px] rounded-lg bg-[var(--accent-primary)] px-3 text-xs font-semibold text-[var(--accent-on-primary)]"
            >
              Re-upload to cloud
            </button>
            <button
              type="button"
              onClick={async () => {
                await services.authStore.signOut();
                navigate('/login', { replace: true });
              }}
              className="min-h-[40px] rounded-lg border border-[var(--border-hairline)] px-3 text-xs font-medium text-[var(--error-fg)]"
            >
              Sign out &amp; clear browser
            </button>
          </div>
        </GroupedSurface>
      )}

      <GroupedSurface className="divide-y divide-[var(--border-hairline)]">
        <div className="flex items-center justify-between gap-3 px-4 py-3.5 text-sm">
          <p className="min-w-0 font-medium text-[var(--ink-primary)] [overflow-wrap:anywhere]">
            Signed in with GitHub{githubUsername && ` · @${githubUsername}`}
          </p>
          <span className="band-full rounded-md px-2 py-0.5 text-xs font-medium">Linked</span>
        </div>

        <div className="flex items-center justify-between gap-3 px-4 py-3.5 text-sm">
          <div>
            <p className="font-medium text-[var(--ink-primary)]">Cloud sync</p>
            <p className="text-xs text-[var(--ink-muted)]">
              {cloudClearedPaused
                ? 'Paused after deleting cloud attendance data'
                : syncStatus === 'paused'
                  ? 'Sync paused. Select Sync now to retry.'
                  : lastSyncedAtMs
                    ? `Last synced ${new Date(lastSyncedAtMs).toLocaleTimeString()}`
                    : 'Automatic sync enabled'}
            </p>
          </div>
          <button
            type="button"
            disabled={syncStatus === 'syncing' || cloudClearedPaused}
            onClick={() => void syncNow()}
            className="inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs font-medium text-[var(--ink-primary)] disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${syncStatus === 'syncing' ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            Sync now
          </button>
        </div>

        {/* Delete cloud attendance data (server-side only, distinct from local clear) */}
        <div className="space-y-2.5 px-4 py-4">
          <div>
            <p className="text-sm font-medium text-[var(--ink-primary)]">
              Delete cloud attendance data
            </p>
            <p className="mt-0.5 text-xs leading-relaxed text-[var(--ink-muted)]">
              Permanently erases your semesters, courses, weekly slots, sessions, and synced
              settings from the Attendo cloud server. Your local data stays on this browser with
              sync paused until you choose what to do next.
            </p>
          </div>
          {cloudClearError && (
            <p role="alert" className="text-xs text-[var(--error-fg)]">
              {cloudClearError}
            </p>
          )}
          <button
            type="button"
            onClick={() => {
              setCloudClearError(null);
              setCloudClearStep(1);
            }}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[var(--border-hairline)] px-4 text-sm font-medium text-[var(--error-fg)] hover:bg-[var(--error-container)]"
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            Delete cloud attendance data
          </button>
        </div>

        <div className="px-4 py-4">
          <button
            type="button"
            onClick={() => setConfirmSignOut(true)}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[var(--border-hairline)] px-4 text-sm font-medium text-[var(--error-fg)] hover:bg-[var(--error-container)]"
          >
            <LogOut className="h-4 w-4" aria-hidden="true" />
            Sign out
          </button>
        </div>
      </GroupedSurface>

      {/* Double-confirmed Delete cloud attendance data dialog */}
      {cloudClearStep > 0 && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-label="Delete cloud attendance data"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
        >
          <div className="w-full max-w-md rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 shadow-xl">
            {cloudClearStep === 1 ? (
              <>
                <h2 className="text-base font-semibold text-[var(--ink-primary)]">
                  Delete all cloud attendance data?
                </h2>
                <p className="mt-2 text-sm leading-relaxed text-[var(--ink-muted)]">
                  This erases all of your synced semesters, courses, weekly slots, sessions, and
                  account settings from the server.
                </p>
                <p className="mt-2 text-xs leading-relaxed text-[var(--ink-muted)]">
                  Your local copy stays on this browser with sync paused so it will not re-upload
                  automatically.
                </p>
                <div className="mt-5 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setCloudClearStep(0)}
                    className="min-h-[44px] rounded-lg border border-[var(--border-hairline)] px-4 text-sm text-[var(--ink-primary)]"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => setCloudClearStep(2)}
                    className="min-h-[44px] rounded-lg bg-[var(--error-container)] px-4 text-sm font-semibold text-[var(--error-on-container)]"
                  >
                    Continue
                  </button>
                </div>
              </>
            ) : (
              <>
                <h2 className="text-base font-semibold text-[var(--ink-primary)]">
                  Confirm permanent cloud erasure
                </h2>
                <p className="mt-2 text-sm leading-relaxed text-[var(--ink-muted)]">
                  This cannot be undone on the server. Other signed-in devices will no longer pull
                  your deleted cloud data.
                </p>
                <div className="mt-5 flex justify-end gap-2">
                  <button
                    type="button"
                    disabled={cloudClearBusy}
                    onClick={() => setCloudClearStep(0)}
                    className="min-h-[44px] rounded-lg border border-[var(--border-hairline)] px-4 text-sm text-[var(--ink-primary)]"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={cloudClearBusy}
                    onClick={async () => {
                      setCloudClearBusy(true);
                      setCloudClearError(null);
                      try {
                        const res = await deleteCloudAttendanceData();
                        if (res.ok) {
                          setCloudClearStep(0);
                          showToast('Cloud attendance data deleted. Sync is paused.');
                        } else {
                          setCloudClearError('Could not delete cloud data. Please try again.');
                          setCloudClearStep(0);
                        }
                      } finally {
                        setCloudClearBusy(false);
                      }
                    }}
                    className="min-h-[44px] rounded-lg bg-[var(--error-container)] px-4 text-sm font-semibold text-[var(--error-on-container)] disabled:opacity-60"
                  >
                    {cloudClearBusy ? 'Deleting…' : 'Delete cloud data'}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {confirmSignOut && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Confirm sign out"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
        >
          <div className="w-full max-w-sm rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 shadow-xl">
            <h2 className="text-base font-semibold text-[var(--ink-primary)]">Sign out?</h2>
            <p className="mt-1.5 text-sm text-[var(--ink-muted)]">
              Signing out clears all local private attendance data from this browser. Your synced
              cloud data stays safe.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmSignOut(false)}
                className="min-h-[44px] rounded-lg border border-[var(--border-hairline)] px-4 text-sm text-[var(--ink-primary)]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  await services.authStore.signOut();
                  setConfirmSignOut(false);
                  navigate('/login', { replace: true });
                }}
                className="min-h-[44px] rounded-lg bg-[var(--error-container)] px-4 text-sm font-semibold text-[var(--error-on-container)]"
              >
                Sign out
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
