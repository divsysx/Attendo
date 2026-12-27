import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { CalendarPlus, KeyRound, RefreshCw, Smartphone, Upload } from 'lucide-react';
import { BackupCodec, type BackupSnapshot } from '../../core';
import { useApp } from '../AppContext';
import { AttendoMark, GroupedSurface, downloadTextFile } from '../components/Primitives';

export function LoginPage() {
  const { services, auth, today, showToast } = useApp();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (auth.status === 'authenticated' || auth.status === 'owner_mismatch') {
      navigate('/', { replace: true });
    }
  }, [auth.status, navigate]);

  return (
    <main className="pt-safe pb-safe flex min-h-dvh-safe items-center justify-center bg-[var(--bg-canvas)] px-4 py-10">
      <div className="flex w-full max-w-sm flex-col items-center rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-8 py-12 text-center">
        <AttendoMark size={48} />

        <h1 className="mt-5 text-2xl font-semibold tracking-tight text-[var(--ink-primary)]">
          Attendo
        </h1>

        {auth.status === 'account_gone' ? (
          <div
            role="alert"
            className="mt-8 w-full space-y-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4 text-left text-xs"
          >
            <p className="font-semibold text-[var(--ink-primary)]">
              Your previous account was removed
            </p>
            <p className="leading-relaxed text-[var(--ink-muted)]">
              Export a backup of any local data on this browser, or clear it before signing in
              again.
            </p>
            <div className="flex flex-col gap-2 pt-1">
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
                className="min-h-[40px] w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)]"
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
                  } finally {
                    setClearing(false);
                  }
                }}
                className="min-h-[40px] w-full rounded-lg bg-[var(--accent-primary)] px-3 text-xs font-semibold text-[var(--accent-on-primary)] disabled:opacity-60"
              >
                {clearing ? 'Clearing…' : 'Clear browser data'}
              </button>
            </div>
          </div>
        ) : (
          <>
            {error && (
              <p
                role="alert"
                className="mt-6 w-full rounded-lg bg-[var(--error-container)] px-3 py-2 text-xs text-[var(--error-on-container)]"
              >
                {error}
              </p>
            )}

            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError(null);
                const res = await services.authStore.signInWithGitHub();
                if (!res.ok) {
                  setError(res.error ?? 'Could not start GitHub sign-in.');
                  setBusy(false);
                }
              }}
              className="mt-8 flex min-h-[48px] w-full items-center justify-center gap-2.5 rounded-xl bg-[var(--accent-primary)] px-4 text-sm font-semibold text-[var(--accent-on-primary)] disabled:opacity-60"
            >
              <KeyRound className="h-4 w-4" aria-hidden="true" />
              <span>{busy ? 'Redirecting to GitHub…' : 'Sign in with GitHub'}</span>
            </button>
          </>
        )}
      </div>
    </main>
  );
}

export function AuthCallbackPage() {
  const { services, auth } = useApp();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (auth.status === 'authenticated' || auth.status === 'owner_mismatch') {
      navigate('/', { replace: true });
    } else if (auth.status === 'account_gone') {
      navigate('/login', { replace: true });
    }
  }, [auth.status, navigate]);

  useEffect(() => {
    let active = true;
    void (async () => {
      const currentUrl =
        typeof window !== 'undefined' ? window.location.href : 'http://localhost/auth/callback';
      const res = await services.authStore.handleAuthCallback(currentUrl);
      if (!active) return;
      if (!res.ok) {
        const latestStatus = services.authStore.getState().status;
        if (latestStatus === 'authenticated' || latestStatus === 'owner_mismatch') {
          navigate('/', { replace: true });
          return;
        }
        if (latestStatus === 'account_gone') {
          navigate('/login', { replace: true });
          return;
        }
        setError(res.reason);
      }
    })();
    return () => {
      active = false;
    };
  }, [navigate, services.authStore]);

  return (
    <main className="pt-safe pb-safe flex min-h-dvh-safe items-center justify-center bg-[var(--bg-canvas)] p-4">
      <div className="w-full max-w-sm rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-8 py-10 text-center">
        {error ? (
          <>
            <h1 className="text-base font-semibold text-[var(--ink-primary)]">Sign-in failed</h1>
            <p className="mt-2 text-xs text-[var(--error-fg)]">{error}</p>
            <button
              type="button"
              onClick={() => navigate('/login', { replace: true })}
              className="mt-5 min-h-[44px] rounded-lg bg-[var(--accent-primary)] px-4 text-sm font-semibold text-[var(--accent-on-primary)]"
            >
              Back to sign in
            </button>
          </>
        ) : (
          <div role="status" aria-live="polite" className="flex flex-col items-center">
            <RefreshCw
              className="h-5 w-5 animate-spin text-[var(--ink-muted)]"
              aria-hidden="true"
            />
            <p className="mt-3 text-sm text-[var(--ink-primary)]">Signing in…</p>
          </div>
        )}
      </div>
    </main>
  );
}

export function OnboardingGrid() {
  const { services, auth, reload, syncNow, showToast } = useApp();
  const navigate = useNavigate();
  const [rawJson, setRawJson] = useState<string | null>(null);
  const [decodedSnapshot, setDecodedSnapshot] = useState<BackupSnapshot | null>(null);
  const [preview, setPreview] = useState<{
    courseCount: number;
    sessionCount: number;
    patternCount: number;
  } | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [checkingSync, setCheckingSync] = useState(false);

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    // Reset input value so picking the same file again triggers onChange.
    e.target.value = '';
    if (!file) return;
    setImportError(null);
    try {
      const text = await file.text();
      const res = await BackupCodec.decode(text);
      if (!res.ok) {
        setPreview(null);
        setRawJson(null);
        setDecodedSnapshot(null);
        setImportError(res.problems.map((p) => p.message).join(' '));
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
      setImportError(err instanceof Error ? err.message : 'Could not read backup file.');
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-[var(--ink-primary)]">
          Set up your semester
        </h1>
        <p className="mt-1 text-sm text-[var(--ink-muted)]">
          Choose how you want to bring your classes into Attendo.
        </p>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        {/* Path A: Add from timetable */}
        <GroupedSurface className="flex flex-col justify-between p-5">
          <div>
            <CalendarPlus className="h-5 w-5 text-[var(--ink-primary)]" aria-hidden="true" />
            <h2 className="mt-3 text-base font-semibold text-[var(--ink-primary)]">
              Add from timetable
            </h2>
            <p className="mt-1.5 text-xs leading-relaxed text-[var(--ink-muted)]">
              Pick your section, batch, and electives from the campus timetable with live clash
              checking.
            </p>
          </div>
          <div className="mt-5 space-y-2">
            <button
              type="button"
              onClick={() => navigate('/seed')}
              className="min-h-[44px] w-full rounded-lg bg-[var(--accent-primary)] px-4 text-sm font-semibold text-[var(--accent-on-primary)]"
            >
              Add from timetable
            </button>
            <Link
              to="/courses"
              className="block text-center text-xs font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
            >
              Or add a course by hand
            </Link>
          </div>
        </GroupedSurface>

        {/* Path B: Import Android .json backup */}
        <GroupedSurface className="flex flex-col justify-between p-5">
          <div>
            <Upload className="h-5 w-5 text-[var(--ink-primary)]" aria-hidden="true" />
            <h2 className="mt-3 text-base font-semibold text-[var(--ink-primary)]">
              Import Android .json backup
            </h2>
            <p className="mt-1.5 text-xs leading-relaxed text-[var(--ink-muted)]">
              Restore a verified JSON backup exported from Attendo on Android. SHA-256 integrity is
              checked before restoring.
            </p>
          </div>

          <div className="mt-5 space-y-2">
            <label className="flex min-h-[44px] cursor-pointer items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-4 text-sm font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)]">
              <span>Choose backup file (.json)</span>
              <input
                type="file"
                accept=".json,application/json"
                onChange={(e) => void handleFileChange(e)}
                className="sr-only"
              />
            </label>

            {importError && (
              <p role="alert" className="text-xs text-[var(--error-fg)]">
                {importError}
              </p>
            )}

            {preview && rawJson && (
              <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-subtle)] p-3 text-xs">
                <p className="font-semibold text-[var(--ink-primary)]">
                  Verified backup preview
                </p>
                <p className="tabular-nums mt-1 text-[var(--ink-muted)]">
                  {preview.courseCount} courses · {preview.sessionCount} sessions ·{' '}
                  {preview.patternCount} weekly slots
                </p>
                <button
                  type="button"
                  disabled={restoring}
                  onClick={async () => {
                    setRestoring(true);
                    setImportError(null);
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
                        showToast(`Restored ${res.coursesCount} courses`);
                      } else {
                        setImportError(res.problems.map((p) => p.message).join(' '));
                      }
                    } catch (err) {
                      services.syncEngine?.resume();
                      setImportError(
                        err instanceof Error ? err.message : 'Restore failed. Please try again.',
                      );
                    } finally {
                      setRestoring(false);
                    }
                  }}
                  className="mt-2.5 min-h-[40px] w-full rounded-lg bg-[var(--accent-primary)] px-3 text-xs font-semibold text-[var(--accent-on-primary)] disabled:opacity-60"
                >
                  {restoring ? 'Restoring…' : 'Restore backup'}
                </button>
              </div>
            )}
          </div>
        </GroupedSurface>

        {/* Path C: Already using Attendo on Android? */}
        <GroupedSurface className="flex flex-col justify-between p-5">
          <div>
            <Smartphone className="h-5 w-5 text-[var(--ink-primary)]" aria-hidden="true" />
            <h2 className="mt-3 text-base font-semibold text-[var(--ink-primary)]">
              Already using Attendo on Android?
            </h2>
            <ol className="mt-2 list-decimal space-y-1 pl-4 text-xs leading-relaxed text-[var(--ink-muted)]">
              <li>Open Attendo on Android and go to Settings → Account.</li>
              <li>Link the same GitHub account and tap Sync now.</li>
              <li>Return here and check for your synced data.</li>
            </ol>
          </div>
          <button
            type="button"
            disabled={checkingSync}
            onClick={async () => {
              setCheckingSync(true);
              await syncNow();
              setCheckingSync(false);
            }}
            className="mt-5 min-h-[44px] w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-4 text-sm font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)] disabled:opacity-60"
          >
            {checkingSync ? 'Checking…' : 'Check for synced data'}
          </button>
        </GroupedSurface>
      </div>
    </div>
  );
}
