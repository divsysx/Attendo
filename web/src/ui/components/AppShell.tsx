import React, { useEffect, useState } from 'react';
import { NavLink, useMatch, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  BookOpen,
  CalendarDays,
  CheckCircle2,
  CloudOff,
  Compass,
  Download,
  Keyboard,
  RefreshCw,
  Settings,
  X,
} from 'lucide-react';
import { AttendanceCsv, BackupCodec } from '../../core';
import { useApp } from '../AppContext';
import { isIosSafariNonStandalone, usePwaUpdate } from '../pwa';
import {
  AttendoMark,
  KeyboardShortcutsModal,
  downloadTextFile,
} from './Primitives';

const DESKTOP_NAV = [
  { to: '/', label: 'Attendance', icon: CheckCircle2, end: true },
  { to: '/timetable', label: 'Timetable', icon: CalendarDays, end: false },
  { to: '/rooms', label: 'Rooms', icon: Compass, end: false },
  { to: '/courses', label: 'Courses', icon: BookOpen, end: false },
  { to: '/backup', label: 'Data & backup', icon: Download, end: false },
  { to: '/settings', label: 'Settings', icon: Settings, end: false },
] as const;

const MOBILE_NAV = [
  { to: '/', label: 'Attendance', icon: CheckCircle2, end: true },
  { to: '/timetable', label: 'Timetable', icon: CalendarDays, end: false },
  { to: '/rooms', label: 'Rooms', icon: Compass, end: false },
  { to: '/settings', label: 'Settings', icon: Settings, end: false },
] as const;

function TopSyncIndicator() {
  const { syncStatus, pendingChanges, cloudClearedPaused, syncNow } = useApp();
  const navigate = useNavigate();

  if (cloudClearedPaused) {
    return (
      <button
        type="button"
        onClick={() => navigate('/account')}
        className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-hairline)] px-2.5 py-1 text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)]"
      >
        <CloudOff className="h-3.5 w-3.5" aria-hidden="true" />
        Cloud cleared · Sync paused
      </button>
    );
  }

  if (syncStatus === 'idle' && pendingChanges === 0) {
    // Quiet when synced — silent by design
    return null;
  }

  if (syncStatus === 'syncing') {
    return (
      <span
        role="status"
        className="inline-flex items-center gap-1.5 text-xs text-[var(--ink-muted)]"
      >
        <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
        Syncing…
      </span>
    );
  }

  if (syncStatus === 'offline') {
    return (
      <span
        role="status"
        className="tabular-nums inline-flex items-center gap-1.5 text-xs text-[var(--ink-muted)]"
      >
        <CloudOff className="h-3.5 w-3.5" aria-hidden="true" />
        Offline · {pendingChanges} pending
      </span>
    );
  }

  if (syncStatus === 'paused') {
    return (
      <button
        type="button"
        onClick={() => void syncNow()}
        className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-hairline)] px-2.5 py-1 text-xs font-medium text-[var(--error-fg)] hover:bg-[var(--bg-surface-interactive)]"
      >
        Sync paused · Retry
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={() => void syncNow()}
      className="tabular-nums inline-flex items-center gap-1.5 text-xs text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
    >
      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
      {pendingChanges} pending · Sync
    </button>
  );
}

function RestoreAttendanceDialog() {
  const { cancelRestore, restoreFromCloud } = useApp();
  const dialog = React.useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-labelledby="restore-title"
      aria-describedby="restore-description"
      onCancel={cancelRestore}
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 text-[var(--ink-primary)] shadow-xl backdrop:bg-black/60"
    >
      <h2 id="restore-title" className="text-lg font-semibold">Restore your attendance?</h2>
      <p id="restore-description" className="mt-2 text-sm leading-relaxed text-[var(--ink-muted)]">
        Sync paused because this browser had no attendance. We recommend restoring your saved
        cloud copy to resume sync. Cancel keeps sync paused and leaves your data unchanged.
      </p>
      <div className="mt-5 flex flex-col gap-2 sm:flex-row-reverse">
        <button
          type="button"
          onClick={() => void restoreFromCloud()}
          className="min-h-[44px] rounded-lg bg-[var(--accent-primary)] px-4 text-sm font-semibold text-[var(--accent-on-primary)]"
        >
          Restore from cloud
        </button>
        <button
          type="button"
          onClick={cancelRestore}
          className="min-h-[44px] rounded-lg border border-[var(--border-hairline)] px-4 text-sm font-medium"
        >
          Cancel
        </button>
      </div>
    </dialog>
  );
}

function CloudClearedBanner() {
  const {
    cloudClearedPaused,
    today,
    services,
    resumeSyncAfterCloudClear,
    showToast,
  } = useApp();
  const navigate = useNavigate();
  const [busy, setBusy] = useState<'upload' | 'signout' | null>(null);

  if (!cloudClearedPaused) return null;

  return (
    <div
      role="status"
      className="border-b border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-3 text-xs lg:px-6"
    >
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <CloudOff className="mt-0.5 h-4 w-4 shrink-0 text-[var(--ink-primary)]" aria-hidden="true" />
          <div>
            <p className="font-semibold text-[var(--ink-primary)]">
              Cloud attendance data deleted · Sync is paused
            </p>
            <p className="mt-0.5 text-[var(--ink-muted)]">
              Your local data is still on this browser and will not re-upload automatically.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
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
            className="min-h-[36px] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)]"
          >
            Export backup (JSON)
          </button>

          <button
            type="button"
            disabled={busy !== null}
            onClick={async () => {
              setBusy('upload');
              try {
                await resumeSyncAfterCloudClear();
              } finally {
                setBusy(null);
              }
            }}
            className="min-h-[36px] rounded-lg bg-[var(--accent-primary)] px-3 text-xs font-semibold text-[var(--accent-on-primary)] disabled:opacity-60"
          >
            {busy === 'upload' ? 'Uploading…' : 'Re-upload to cloud'}
          </button>

          <button
            type="button"
            disabled={busy !== null}
            onClick={async () => {
              setBusy('signout');
              try {
                await services.authStore.signOut();
                navigate('/login', { replace: true });
              } finally {
                setBusy(null);
              }
            }}
            className="min-h-[36px] rounded-lg border border-[var(--border-hairline)] px-3 text-xs font-medium text-[var(--error-fg)] hover:bg-[var(--error-container)] disabled:opacity-60"
          >
            Sign out &amp; clear browser
          </button>
        </div>
      </div>
    </div>
  );
}

function OwnerMismatchGate() {
  const { auth, today, services, showToast } = useApp();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);

  if (auth.status !== 'owner_mismatch') return null;

  return (
    <main className="pt-safe pb-safe flex min-h-dvh-safe items-center justify-center bg-[var(--bg-canvas)] p-4">
      <div
        role="alertdialog"
        aria-modal="true"
        aria-label="Different account data on this browser"
        className="w-full max-w-md rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 shadow-2xl"
      >
        <div className="flex items-center gap-2.5">
          <AlertTriangle className="h-5 w-5 shrink-0 text-[var(--band-awaiting-text)]" aria-hidden="true" />
          <h1 className="text-lg font-semibold text-[var(--ink-primary)]">
            Local data belongs to another account
          </h1>
        </div>
        <p className="mt-2.5 text-sm leading-relaxed text-[var(--ink-muted)]">
          This browser still holds attendance data from a previous or removed account. Cloud sync
          is paused so it is never merged or uploaded into your current account.
        </p>

        <div className="mt-5 space-y-2.5">
          <button
            type="button"
            onClick={async () => {
              const json = await services.backupService.exportBackupJson();
              downloadTextFile(
                BackupCodec.suggestedFileName(today),
                json,
                'application/json;charset=utf-8',
              );
              showToast('Exported previous local data as JSON backup');
            }}
            className="flex min-h-[44px] w-full items-center justify-between rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-4 text-sm font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)]"
          >
            <span>Export backup (JSON)</span>
            <Download className="h-4 w-4 text-[var(--ink-muted)]" aria-hidden="true" />
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await services.authStore.resolveOwnerMismatchStartFresh();
              } finally {
                setBusy(false);
              }
            }}
            className="min-h-[44px] w-full rounded-lg bg-[var(--accent-primary)] px-4 text-sm font-semibold text-[var(--accent-on-primary)] disabled:opacity-60"
          >
            {busy ? 'Clearing browser data…' : 'Start fresh for this account'}
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await services.authStore.signOut();
                navigate('/login', { replace: true });
              } finally {
                setBusy(false);
              }
            }}
            className="min-h-[44px] w-full rounded-lg border border-[var(--border-hairline)] px-4 text-sm font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)] disabled:opacity-60"
          >
            Sign out
          </button>
        </div>
      </div>
    </main>
  );
}

function RolloverGateOverlay() {
  const {
    rolloverGateOpen,
    pendingRollover,
    today,
    activeSemester,
    window: attendanceWindow,
    services,
    deferRollover,
    startNewSemester,
    exportSemesterRecordPdf,
    showToast,
  } = useApp();
  const navigate = useNavigate();
  const [confirmStart, setConfirmStart] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);

  if (!rolloverGateOpen || !pendingRollover || pendingRollover.kind !== 'RolloverRequired') {
    return null;
  }

  const nextTerm = `${pendingRollover.bundled.type} ${pendingRollover.bundled.year}`;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="New semester available"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
    >
      <div className="w-full max-w-md rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 shadow-2xl">
        <p className="text-xs font-medium uppercase tracking-wider text-[var(--ink-muted)]">
          Semester rollover
        </p>
        <h2 className="mt-1 text-xl font-semibold tracking-tight text-[var(--ink-primary)]">
          {nextTerm} timetable is ready
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-[var(--ink-muted)]">
          Before archiving your current semester, you can save a copy of your attendance record.
        </p>

        <div className="mt-5 space-y-2">
          <button
            type="button"
            disabled={exportingPdf}
            onClick={async () => {
              setExportingPdf(true);
              try {
                await exportSemesterRecordPdf();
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
        </div>

        {confirmStart ? (
          <div className="mt-5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5 text-xs">
            <p className="font-semibold text-[var(--ink-primary)]">
              Archive current semester and start {nextTerm}?
            </p>
            <p className="mt-1 text-[var(--ink-muted)]">
              Your current courses will be archived and you&apos;ll pick your new section next.
            </p>
            <div className="mt-3 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmStart(false)}
                className="min-h-[38px] rounded-lg border border-[var(--border-hairline)] px-3 text-xs font-medium text-[var(--ink-primary)]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  setConfirmStart(false);
                  await startNewSemester();
                  navigate('/seed');
                }}
                className="min-h-[38px] rounded-lg bg-[var(--accent-primary)] px-3 text-xs font-semibold text-[var(--accent-on-primary)]"
              >
                Confirm &amp; start
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-6 flex flex-col gap-2 sm:flex-row-reverse">
            <button
              type="button"
              onClick={() => setConfirmStart(true)}
              className="min-h-[44px] flex-1 rounded-lg bg-[var(--accent-primary)] px-4 text-sm font-semibold text-[var(--accent-on-primary)]"
            >
              Start new semester
            </button>
            <button
              type="button"
              onClick={() => deferRollover()}
              className="min-h-[44px] flex-1 rounded-lg border border-[var(--border-hairline)] px-4 text-sm font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)]"
            >
              Remind me later
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function RemovedAccountNotice() {
  const { auth, today, services, showToast } = useApp();
  const navigate = useNavigate();
  const [clearing, setClearing] = useState(false);

  if (auth.status !== 'account_gone') return null;

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-label="Account removed"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
    >
      <div className="w-full max-w-md rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 shadow-2xl">
        <h2 className="text-lg font-semibold text-[var(--ink-primary)]">
          Your previous account was removed
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-[var(--ink-muted)]">
          Sync has been stopped. Export a backup of any local data on this browser, or clear it
          before signing in again.
        </p>
        <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:justify-end">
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
            className="min-h-[44px] rounded-lg border border-[var(--border-hairline)] px-4 text-sm font-medium text-[var(--ink-primary)]"
          >
            Export backup (JSON)
          </button>
          <button
            type="button"
            disabled={clearing}
            onClick={async () => {
              setClearing(true);
              try {
                await services.authStore.signOut();
                navigate('/login', { replace: true });
              } finally {
                setClearing(false);
              }
            }}
            className="min-h-[44px] rounded-lg bg-[var(--accent-primary)] px-4 text-sm font-semibold text-[var(--accent-on-primary)] disabled:opacity-60"
          >
            {clearing ? 'Clearing…' : 'Clear browser data'}
          </button>
        </div>
      </div>
    </div>
  );
}

function Toast({ children, onDismiss, dismissLabel = 'Dismiss notification' }: {
  children: React.ReactNode;
  onDismiss: () => void;
  dismissLabel?: string;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (hovered || focused) return;
    const timer = window.setTimeout(onDismiss, 1400);
    return () => window.clearTimeout(timer);
  }, [hovered, focused, onDismiss]);

  return (
    <div
      role="status"
      aria-live="polite"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      className="pointer-events-auto flex max-w-full items-center gap-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] pr-1 pl-4 text-sm text-[var(--ink-primary)] shadow-xl"
    >
      {children}
      <button
        type="button"
        aria-label={dismissLabel}
        onClick={onDismiss}
        className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-[var(--ink-muted)] hover:bg-[var(--bg-surface-interactive)] hover:text-[var(--ink-primary)]"
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const accountRoute = useMatch('/account');
  const { auth, restorePromptOpen, undoToast, clearToast, shortcutsOpen, setShortcutsOpen, activeSemester } = useApp();
  const { updateReady, reloadApp } = usePwaUpdate();
  const [updateDismissed, setUpdateDismissed] = useState(false);
  const dismissUpdate = React.useCallback(() => setUpdateDismissed(true), []);
  const [iosTipDismissed, setIosTipDismissed] = useState<boolean>(() => {
    try {
      return typeof window !== 'undefined' && window.localStorage.getItem('attendo.iosTipDismissed') === 'true';
    } catch {
      return false;
    }
  });
  const showIosTip = !iosTipDismissed && isIosSafariNonStandalone();

  // Global '?' keyboard shortcut listener (ignores input/textarea/select)
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) {
        return;
      }
      if (e.key === '?') {
        e.preventDefault();
        setShortcutsOpen(!shortcutsOpen);
      } else if (e.key === 'Escape' && shortcutsOpen) {
        setShortcutsOpen(false);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setShortcutsOpen, shortcutsOpen]);

  // Strict quarantine gate: never render another account's workspace behind the dialog.
  if (auth.status === 'owner_mismatch') {
    return <OwnerMismatchGate />;
  }

  return (
    <div className="min-h-dvh-safe bg-[var(--bg-canvas)] text-[var(--ink-primary)]">
      <div className="safe-area-top" aria-hidden="true" />
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      <div className="flex min-h-dvh-safe">
        {/* Persistent 224px Desktop left rail (>= 1024px) */}
        <aside
          aria-label="Primary navigation"
          className="hidden lg:flex lg:w-[224px] lg:shrink-0 lg:flex-col lg:border-r lg:border-[var(--border-hairline)] lg:bg-[var(--bg-surface)]"
        >
          <div className="flex h-14 items-center justify-between border-b border-[var(--border-hairline)] px-4">
            <div className="flex items-center gap-2.5">
              <AttendoMark size={24} />
              <span className="text-base font-semibold tracking-tight text-[var(--ink-primary)]">
                Attendo
              </span>
            </div>
            {activeSemester && (
              <span className="tabular-nums rounded-md bg-[var(--bg-surface-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--ink-muted)]">
                {activeSemester.type} {activeSemester.year}
              </span>
            )}
          </div>

          <nav className="flex-1 space-y-1 p-3">
            {DESKTOP_NAV.map(({ to, label, icon: Icon, end }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                className={({ isActive }) =>
                  `flex min-h-[44px] items-center gap-3 rounded-lg px-3 text-sm font-medium ${
                    isActive
                      ? 'bg-[var(--accent-tint)] text-[var(--accent-on-tint)]'
                      : 'text-[var(--ink-muted)] hover:bg-[var(--bg-surface-interactive)] hover:text-[var(--ink-primary)]'
                  }`
                }
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{label}</span>
              </NavLink>
            ))}
          </nav>

          <div className="border-t border-[var(--border-hairline)] p-3">
            <button
              type="button"
              onClick={() => setShortcutsOpen(true)}
              className="flex min-h-[40px] w-full items-center gap-2.5 rounded-lg px-3 text-xs text-[var(--ink-muted)] hover:bg-[var(--bg-surface-interactive)] hover:text-[var(--ink-primary)]"
            >
              <Keyboard className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Shortcuts</span>
              <kbd className="ml-auto rounded border border-[var(--border-hairline)] px-1.5 py-0.5 font-mono text-[10px]">
                ?
              </kbd>
            </button>
          </div>
        </aside>

        {/* Main workspace column */}
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="pt-safe sticky top-0 z-20 flex min-h-[calc(3.5rem+var(--safe-area-top))] items-center justify-between border-b border-[var(--border-hairline)] bg-[var(--bg-canvas)]/95 px-4 backdrop-blur lg:px-6">
            <div className="flex items-center gap-2 lg:hidden">
              <AttendoMark size={24} />
              <span className="text-base font-semibold tracking-tight text-[var(--ink-primary)]">
                Attendo
              </span>
            </div>
            <div className="hidden lg:block" />
            <TopSyncIndicator />
          </header>

          {!accountRoute && <CloudClearedBanner />}
          {restorePromptOpen && <RestoreAttendanceDialog />}

          {showIosTip && (
            <div
              role="note"
              className="flex items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-2 text-xs text-[var(--ink-muted)]"
            >
              <span>
                Tap Share → Add to Home Screen to keep offline attendance permanently on iPhone.
              </span>
              <button
                type="button"
                aria-label="Dismiss Home Screen tip"
                onClick={() => {
                  setIosTipDismissed(true);
                  try {
                    window.localStorage.setItem('attendo.iosTipDismissed', 'true');
                  } catch {
                    // ignore
                  }
                }}
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          )}

          <main
            id="main-content"
            className="mx-auto w-full max-w-6xl flex-1 px-4 pt-5 pb-24 lg:px-8 lg:pb-10"
          >
            {children}
          </main>
        </div>
      </div>

      {/* Mobile bottom nav (< 768px / < lg) */}
      <nav
        aria-label="Mobile navigation"
        className="pb-safe fixed right-0 bottom-0 left-0 z-30 border-t border-[var(--border-hairline)] bg-[var(--bg-surface)]/95 backdrop-blur lg:hidden"
      >
        <div className="grid grid-cols-4">
          {MOBILE_NAV.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                `flex min-h-[52px] flex-col items-center justify-center gap-1 px-1 py-1.5 text-[11px] font-medium ${
                  isActive ? 'text-[var(--ink-primary)]' : 'text-[var(--ink-muted)]'
                }`
              }
            >
              <Icon className="h-5 w-5" aria-hidden="true" />
              <span>{label}</span>
            </NavLink>
          ))}
        </div>
      </nav>

      <div className="pointer-events-none fixed right-4 bottom-20 z-50 flex max-w-[calc(100%-2rem)] flex-col items-end gap-2 lg:bottom-6">
        {updateReady && !updateDismissed && (
          <Toast onDismiss={dismissUpdate} dismissLabel="Dismiss update">
            <span>Update ready</span>
            <button
              type="button"
              onClick={reloadApp}
              className="min-h-11 rounded-md px-2 text-xs font-semibold underline underline-offset-2"
            >
              Reload
            </button>
          </Toast>
        )}
        {undoToast && (
          <Toast key={undoToast.id} onDismiss={clearToast} dismissLabel={undoToast.dismissLabel}>
            <span className="min-w-0 [overflow-wrap:anywhere]">{undoToast.message}</span>
            {undoToast.undo && (
              <button
                type="button"
                onClick={() => {
                  clearToast();
                  void undoToast.undo?.();
                }}
                className="min-h-11 shrink-0 rounded-md px-2 text-xs font-semibold underline underline-offset-2"
              >
                Undo
              </button>
            )}
          </Toast>
        )}
      </div>

      <KeyboardShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
      <RolloverGateOverlay />
      <RemovedAccountNotice />
    </div>
  );
}
