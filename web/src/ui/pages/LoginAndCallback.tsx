import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CalendarPlus, KeyRound, RefreshCw, Smartphone, Upload } from 'lucide-react';
import { BackupCodec } from '../../core';
import { useApp } from '../AppContext';
import { GroupedSurface } from '../components/Primitives';

export function LoginPage() {
  const { services, auth } = useApp();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (auth.status === 'authenticated') {
      navigate('/', { replace: true });
    }
  }, [auth.status, navigate]);

  return (
    <main className="pt-safe pb-safe flex min-h-dvh-safe items-center justify-center bg-[var(--bg-canvas)] p-4">
      <div className="w-full max-w-md rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-7">
        <p className="text-xs font-medium uppercase tracking-wider text-[var(--ink-muted)]">
          Attendo Web
        </p>
        <h1 className="mt-1.5 text-2xl font-semibold tracking-tight text-[var(--ink-primary)]">
          Attendance ledger
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-[var(--ink-muted)]">
          Sign in with GitHub to sync your attendance across Android and Web.
        </p>

        {error && (
          <p
            role="alert"
            className="mt-4 rounded-lg bg-[var(--error-container)] px-3 py-2 text-xs text-[var(--error-on-container)]"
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
          className="mt-6 flex min-h-[48px] w-full items-center justify-center gap-2.5 rounded-xl bg-[var(--accent-primary)] px-4 text-sm font-semibold text-[var(--accent-on-primary)] disabled:opacity-60"
        >
          <KeyRound className="h-4 w-4" aria-hidden="true" />
          <span>{busy ? 'Redirecting to GitHub…' : 'Sign in with GitHub'}</span>
        </button>

        <p className="mt-5 border-t border-[var(--border-hairline)] pt-4 text-xs leading-relaxed text-[var(--ink-muted)]">
          Privacy note: GitHub is used only as an authentication key. Your GitHub username, email,
          avatar, and profile details are never stored or displayed.
        </p>
      </div>
    </main>
  );
}

export function AuthCallbackPage() {
  const { services, auth } = useApp();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (auth.status === 'authenticated') {
      navigate('/', { replace: true });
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
        setError(res.reason);
      }
    })();
    return () => {
      active = false;
    };
  }, [services.authStore]);

  return (
    <main className="pt-safe pb-safe flex min-h-dvh-safe items-center justify-center bg-[var(--bg-canvas)] p-4">
      <div className="w-full max-w-sm rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 text-center">
        {error ? (
          <>
            <h1 className="text-base font-semibold text-[var(--ink-primary)]">Sign-in failed</h1>
            <p className="mt-2 text-xs text-[var(--error-fg)]">{error}</p>
            <button
              type="button"
              onClick={() => navigate('/login', { replace: true })}
              className="mt-4 min-h-[44px] rounded-lg bg-[var(--accent-primary)] px-4 text-sm font-semibold text-[var(--accent-on-primary)]"
            >
              Back to sign in
            </button>
          </>
        ) : (
          <>
            <RefreshCw
              className="mx-auto h-5 w-5 animate-spin text-[var(--ink-muted)]"
              aria-hidden="true"
            />
            <p className="mt-3 text-sm text-[var(--ink-primary)]">Completing sign-in…</p>
          </>
        )}
      </div>
    </main>
  );
}

export function OnboardingGrid() {
  const { services, auth, reload, syncNow, showToast } = useApp();
  const navigate = useNavigate();
  const [rawJson, setRawJson] = useState<string | null>(null);
  const [preview, setPreview] = useState<{
    courseCount: number;
    sessionCount: number;
    patternCount: number;
  } | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [checkingSync, setCheckingSync] = useState(false);

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportError(null);
    const text = await file.text();
    const res = await BackupCodec.decode(text);
    if (!res.ok) {
      setPreview(null);
      setRawJson(null);
      setImportError(res.problems.map((p) => p.message).join(' '));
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
          <button
            type="button"
            onClick={() => navigate('/seed')}
            className="mt-5 min-h-[44px] w-full rounded-lg bg-[var(--accent-primary)] px-4 text-sm font-semibold text-[var(--accent-on-primary)]"
          >
            Add from timetable
          </button>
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
                  onClick={async () => {
                    const res = await services.backupService.importBackupJson(rawJson, {
                      ownerUserId: auth.userId ?? undefined,
                    });
                    if (res.ok) {
                      await reload();
                      showToast(`Restored ${res.coursesCount} courses`);
                    } else {
                      setImportError(res.problems.map((p) => p.message).join(' '));
                    }
                  }}
                  className="mt-2.5 min-h-[40px] w-full rounded-lg bg-[var(--accent-primary)] px-3 text-xs font-semibold text-[var(--accent-on-primary)]"
                >
                  Restore backup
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
