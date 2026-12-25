import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ChevronRight,
  Download,
  LogOut,
  Moon,
  RefreshCw,
  RotateCcw,
  Sun,
  Trash2,
} from 'lucide-react';
import { BackupCodec, type AttendanceBasisName, type IsoDate } from '../../core';
import { useApp } from '../AppContext';
import {
  GroupedSurface,
  InfoDisclosure,
  PercentPicker,
  downloadTextFile,
} from '../components/Primitives';

export function SettingsPage() {
  const {
    theme,
    setTheme,
    showDetailedExplanations,
    setShowDetailedExplanations,
    pendingRollover,
    rolloverDeferred,
    openRolloverGate,
  } = useApp();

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

      {/* Navigation rows */}
      <GroupedSurface title="Attendance & Calendar">
        <ul className="divide-y divide-[var(--border-hairline)]">
          {[
            { to: '/targets', title: 'Attendance targets', sub: 'Overall target, default course target, and start basis' },
            { to: '/holidays', title: 'Holidays', sub: 'Dates excluded from scheduled attendance' },
            { to: '/working-saturdays', title: 'Working Saturdays', sub: 'Saturdays that follow a weekday schedule' },
            { to: '/backup', title: 'Backup & Export', sub: 'Export PDF, CSV, or verified JSON backups' },
            { to: '/account', title: 'Account & Sync', sub: 'GitHub sign-in status, sync, and sign out' },
          ].map((item) => (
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
      <GroupedSurface title="Preferences" className="divide-y divide-[var(--border-hairline)]">
        <div className="flex items-center justify-between gap-3 px-4 py-3.5">
          <div>
            <p className="text-sm font-medium text-[var(--ink-primary)]">Theme</p>
            <p className="text-xs text-[var(--ink-muted)]">
              {theme === 'dark' ? 'Obsidian Ink (dark)' : 'Warm Paper (light)'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs font-medium text-[var(--ink-primary)]"
          >
            {theme === 'dark' ? (
              <>
                <Sun className="h-3.5 w-3.5" aria-hidden="true" /> Switch to Warm Paper
              </>
            ) : (
              <>
                <Moon className="h-3.5 w-3.5" aria-hidden="true" /> Switch to Obsidian Ink
              </>
            )}
          </button>
        </div>

        <div className="px-4 py-3.5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-1.5">
              <label
                htmlFor="detailed-explanations-toggle"
                className="text-sm font-medium text-[var(--ink-primary)]"
              >
                Show detailed explanations
              </label>
              <InfoDisclosure
                label="Show detailed explanations"
                text="When enabled, inline helper explanations across Attendo stay expanded instead of requiring a tap on the info icon."
              />
            </div>
            <input
              id="detailed-explanations-toggle"
              type="checkbox"
              role="switch"
              aria-checked={showDetailedExplanations}
              checked={showDetailedExplanations}
              onChange={(e) => setShowDetailedExplanations(e.target.checked)}
              className="h-5 w-5 accent-[var(--accent-primary)]"
            />
          </div>
        </div>
      </GroupedSurface>
    </div>
  );
}

export function TargetsPage() {
  const { settings, updateSettings, showToast } = useApp();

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

        <div className="border-t border-[var(--border-hairline)] pt-5">
          <PercentPicker
            id="default-course-target"
            label="Default course target"
            valueBp={settings.defaultTargetBp}
            onChangeBp={(bp) => void updateSettings({ defaultTargetBp: bp })}
          />
        </div>

        <div className="border-t border-[var(--border-hairline)] pt-5 space-y-3">
          <div className="flex items-center gap-1.5">
            <p className="text-sm font-medium text-[var(--ink-primary)]">Attendance start basis</p>
            <InfoDisclosure
              label="Attendance start basis"
              text="University term counts every class from term start. Joined late excludes classes before your join date."
            />
          </div>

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
            <div>
              <label
                htmlFor="joined-on-date"
                className="block text-xs font-medium text-[var(--ink-muted)]"
              >
                Joined on date
              </label>
              <input
                id="joined-on-date"
                type="date"
                value={settings.joinedOn ?? settings.termStart}
                onChange={(e) => void updateSettings({ joinedOn: e.target.value as IsoDate })}
                className="mt-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)]"
              />
            </div>
          )}
        </div>
      </GroupedSurface>
    </div>
  );
}

export function DateListSettingsPage({
  mode,
}: {
  mode: 'holidays' | 'working-saturdays';
}) {
  const { settings, updateSettings, showToast } = useApp();
  const [dateInput, setDateInput] = useState('');

  const isHolidays = mode === 'holidays';
  const title = isHolidays ? 'Holidays' : 'Working Saturdays';
  const dates = isHolidays ? settings.holidays : settings.workingSaturdays;

  async function addDate(e: React.FormEvent) {
    e.preventDefault();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateInput)) return;
    const next = Array.from(new Set([...dates, dateInput])).sort();
    await updateSettings(isHolidays ? { holidays: next } : { workingSaturdays: next });
    setDateInput('');
    showToast(`Added ${dateInput}`);
  }

  async function removeDate(d: IsoDate) {
    const next = dates.filter((x) => x !== d);
    await updateSettings(isHolidays ? { holidays: next } : { workingSaturdays: next });
    showToast(`Removed ${d}`);
  }

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <h1 className="text-xl font-semibold tracking-tight text-[var(--ink-primary)]">{title}</h1>

      <GroupedSurface className="p-4">
        <form onSubmit={(e) => void addDate(e)} className="flex flex-wrap gap-2">
          <input
            type="date"
            aria-label={`Add ${title.toLowerCase()} date`}
            value={dateInput}
            onChange={(e) => setDateInput(e.target.value)}
            className="min-h-[44px] flex-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-sm text-[var(--ink-primary)]"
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
          <p className="p-4 text-xs text-[var(--ink-muted)]">No dates configured.</p>
        ) : (
          <ul className="divide-y divide-[var(--border-hairline)]">
            {dates.map((d) => (
              <li key={d} className="flex items-center justify-between px-4 py-3 text-sm">
                <span className="tabular-nums text-[var(--ink-primary)]">{d}</span>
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
    </div>
  );
}

export function BackupPage() {
  const { services, auth, reload, showToast, triggerPrintSemesterRecord } = useApp();
  const [rawJson, setRawJson] = useState<string | null>(null);
  const [preview, setPreview] = useState<{
    courseCount: number;
    sessionCount: number;
    patternCount: number;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function onFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    const text = await file.text();
    const res = await BackupCodec.decode(text);
    if (!res.ok) {
      setPreview(null);
      setRawJson(null);
      setError(res.problems.map((p) => p.message).join(' '));
      return;
    }
    setRawJson(text);
    setPreview({
      courseCount: res.backup.snapshot.courses.length,
      sessionCount: res.backup.snapshot.sessions.length,
      patternCount: res.backup.snapshot.patterns.length,
    });
  }

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <h1 className="text-xl font-semibold tracking-tight text-[var(--ink-primary)]">
        Backup &amp; Export
      </h1>

      <GroupedSurface title="Export" className="space-y-2.5 p-4">
        <button
          type="button"
          onClick={() => triggerPrintSemesterRecord()}
          className="flex min-h-[44px] w-full items-center justify-between rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-4 text-sm font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)]"
        >
          <span>Export semester record (PDF)</span>
          <Download className="h-4 w-4 text-[var(--ink-muted)]" aria-hidden="true" />
        </button>

        <button
          type="button"
          onClick={async () => {
            // Full-install CSV on Backup screen (no semesterId filter)
            const csv = await services.backupService.exportCsv();
            downloadTextFile('attendo-attendance.csv', csv, 'text/csv;charset=utf-8');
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
            downloadTextFile('attendo-backup.json', json, 'application/json;charset=utf-8');
            showToast('Full backup JSON exported');
          }}
          className="flex min-h-[44px] w-full items-center justify-between rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-4 text-sm font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)]"
        >
          <span>Export full backup (JSON)</span>
          <Download className="h-4 w-4 text-[var(--ink-muted)]" aria-hidden="true" />
        </button>
      </GroupedSurface>

      <GroupedSurface title="Restore from JSON backup" className="space-y-3 p-4">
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
              onClick={async () => {
                const res = await services.backupService.importBackupJson(rawJson, {
                  ownerUserId: auth.userId ?? undefined,
                });
                if (res.ok) {
                  await reload();
                  setPreview(null);
                  setRawJson(null);
                  showToast(`Restored ${res.coursesCount} courses`);
                } else {
                  setError(res.problems.map((p) => p.message).join(' '));
                }
              }}
              className="mt-3 min-h-[40px] rounded-lg bg-[var(--accent-primary)] px-4 text-xs font-semibold text-[var(--accent-on-primary)]"
            >
              Confirm restore
            </button>
          </div>
        )}

        <div className="border-t border-[var(--border-hairline)] pt-3">
          <button
            type="button"
            onClick={async () => {
              const ok = await services.backupService.undoLastRestore(auth.userId ?? undefined);
              if (ok) {
                await reload();
                showToast('Restored previous snapshot');
              } else {
                showToast('No previous restore snapshot available');
              }
            }}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-[var(--border-hairline)] px-3 text-xs font-medium text-[var(--ink-primary)]"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            Undo last restore
          </button>
        </div>
      </GroupedSurface>
    </div>
  );
}

export function AccountPage() {
  const { auth, syncStatus, lastSyncedAtMs, syncNow, services } = useApp();
  const navigate = useNavigate();
  const [confirmSignOut, setConfirmSignOut] = useState(false);

  const maskedId = auth.userId ? `${auth.userId.slice(0, 8)}…` : 'Not signed in';

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <h1 className="text-xl font-semibold tracking-tight text-[var(--ink-primary)]">
        Account &amp; Sync
      </h1>

      <GroupedSurface className="divide-y divide-[var(--border-hairline)]">
        <div className="flex items-center justify-between px-4 py-3.5 text-sm">
          <div>
            <p className="font-medium text-[var(--ink-primary)]">GitHub account</p>
            <p className="tabular-nums text-xs text-[var(--ink-muted)]">
              Linked · ID {maskedId} (no profile metadata stored)
            </p>
          </div>
          <span className="band-full rounded-md px-2 py-0.5 text-xs font-medium">Linked</span>
        </div>

        <div className="flex items-center justify-between px-4 py-3.5 text-sm">
          <div>
            <p className="font-medium text-[var(--ink-primary)]">Cloud sync</p>
            <p className="text-xs text-[var(--ink-muted)]">
              {lastSyncedAtMs
                ? `Last synced ${new Date(lastSyncedAtMs).toLocaleTimeString()}`
                : 'Automatic sync enabled'}
            </p>
          </div>
          <button
            type="button"
            disabled={syncStatus === 'syncing'}
            onClick={() => void syncNow()}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs font-medium text-[var(--ink-primary)] disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${syncStatus === 'syncing' ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            Sync now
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
