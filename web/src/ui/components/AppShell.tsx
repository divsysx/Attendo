import React, { useEffect, useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import {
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
import { useApp } from '../AppContext';
import { isIosSafariNonStandalone, usePwaUpdate } from '../pwa';
import {
  KeyboardShortcutsModal,
  PrintableSemesterRecord,
  downloadTextFile,
} from './Primitives';

const DESKTOP_NAV = [
  { to: '/', label: 'Attendance', icon: CheckCircle2, end: true },
  { to: '/timetable', label: 'Timetable', icon: CalendarDays, end: false },
  { to: '/rooms', label: 'Rooms', icon: Compass, end: false },
  { to: '/courses', label: 'Courses', icon: BookOpen, end: false },
  { to: '/backup', label: 'Backup', icon: Download, end: false },
  { to: '/settings', label: 'Settings', icon: Settings, end: false },
] as const;

const MOBILE_NAV = [
  { to: '/', label: 'Attendance', icon: CheckCircle2, end: true },
  { to: '/timetable', label: 'Timetable', icon: CalendarDays, end: false },
  { to: '/rooms', label: 'Rooms', icon: Compass, end: false },
  { to: '/settings', label: 'Settings', icon: Settings, end: false },
] as const;

function TopSyncIndicator() {
  const { syncStatus, pendingChanges, syncNow } = useApp();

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

function RolloverGateOverlay() {
  const {
    rolloverGateOpen,
    pendingRollover,
    activeSemester,
    window: attendanceWindow,
    services,
    deferRollover,
    startNewSemester,
    triggerPrintSemesterRecord,
    showToast,
  } = useApp();
  const navigate = useNavigate();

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
            onClick={() => triggerPrintSemesterRecord()}
            className="flex min-h-[44px] w-full items-center justify-between rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-4 text-sm font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)]"
          >
            <span>Export semester record (PDF)</span>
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
                `attendo-${activeSemester?.year ?? 'term'}-${activeSemester?.type ?? 'semester'}.csv`,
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
              downloadTextFile('attendo-backup.json', json, 'application/json;charset=utf-8');
              showToast('Full backup JSON exported');
            }}
            className="flex min-h-[44px] w-full items-center justify-between rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-4 text-sm font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)]"
          >
            <span>Export full backup (JSON)</span>
            <Download className="h-4 w-4 text-[var(--ink-muted)]" aria-hidden="true" />
          </button>
        </div>

        <div className="mt-6 flex flex-col gap-2 sm:flex-row-reverse">
          <button
            type="button"
            onClick={async () => {
              await startNewSemester();
              navigate('/seed');
            }}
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
      </div>
    </div>
  );
}

function RemovedAccountNotice() {
  const { auth, services } = useApp();
  const navigate = useNavigate();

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
          This account is no longer active
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-[var(--ink-muted)]">
          Your cloud session was revoked or the account was deleted on another device. Local private
          data has been paused to protect your privacy.
        </p>
        <div className="mt-5 flex justify-end">
          <button
            type="button"
            onClick={async () => {
              await services.authStore.signOut();
              navigate('/login', { replace: true });
            }}
            className="min-h-[44px] rounded-lg bg-[var(--accent-primary)] px-4 text-sm font-semibold text-[var(--accent-on-primary)]"
          >
            Sign in again
          </button>
        </div>
      </div>
    </div>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const { undoToast, clearToast, shortcutsOpen, setShortcutsOpen, activeSemester } = useApp();
  const { updateReady, reloadApp } = usePwaUpdate();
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

  return (
    <div className="min-h-dvh-safe bg-[var(--bg-canvas)] text-[var(--ink-primary)]">
      <a href="#main-content" className="skip-link no-print">
        Skip to main content
      </a>

      <div className="no-print flex min-h-dvh-safe">
        {/* Persistent 224px Desktop left rail (>= 1024px) */}
        <aside
          aria-label="Primary navigation"
          className="hidden lg:flex lg:w-[224px] lg:shrink-0 lg:flex-col lg:border-r lg:border-[var(--border-hairline)] lg:bg-[var(--bg-surface)]"
        >
          <div className="flex h-14 items-center justify-between border-b border-[var(--border-hairline)] px-4">
            <span className="text-base font-semibold tracking-tight text-[var(--ink-primary)]">
              Attendo
            </span>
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
          <header className="pt-safe sticky top-0 z-20 flex min-h-14 items-center justify-between border-b border-[var(--border-hairline)] bg-[var(--bg-canvas)]/95 px-4 backdrop-blur lg:px-6">
            <div className="flex items-center gap-2 lg:hidden">
              <span className="text-base font-semibold tracking-tight text-[var(--ink-primary)]">
                Attendo
              </span>
            </div>
            <div className="hidden lg:block" />
            <TopSyncIndicator />
          </header>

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
        className="no-print pb-safe fixed right-0 bottom-0 left-0 z-30 border-t border-[var(--border-hairline)] bg-[var(--bg-surface)]/95 backdrop-blur lg:hidden"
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

      {/* Non-blocking SW update toast */}
      {updateReady && (
        <div
          role="status"
          aria-live="polite"
          className="no-print fixed left-4 bottom-20 z-50 flex items-center gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-2.5 text-xs text-[var(--ink-primary)] shadow-xl lg:bottom-6"
        >
          <span>Update ready</span>
          <button
            type="button"
            onClick={reloadApp}
            className="rounded-md bg-[var(--accent-primary)] px-2.5 py-1 text-xs font-semibold text-[var(--accent-on-primary)]"
          >
            Reload
          </button>
        </div>
      )}

      {/* Live Undo Toast */}
      {undoToast && (
        <div
          role="status"
          aria-live="polite"
          className="no-print fixed right-4 bottom-20 z-50 flex items-center gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-3 text-sm text-[var(--ink-primary)] shadow-xl lg:bottom-6"
        >
          <span>{undoToast.message}</span>
          {undoToast.undo && (
            <button
              type="button"
              onClick={async () => {
                await undoToast.undo?.();
                clearToast();
              }}
              className="rounded-md bg-[var(--accent-primary)] px-2.5 py-1 text-xs font-semibold text-[var(--accent-on-primary)]"
            >
              Undo
            </button>
          )}
        </div>
      )}

      <KeyboardShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
      <RolloverGateOverlay />
      <RemovedAccountNotice />
      <PrintableSemesterRecord />
    </div>
  );
}
