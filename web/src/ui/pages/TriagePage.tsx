import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CheckCircle2 } from 'lucide-react';
import { UnitMask, type CancellationReason } from '../../core';
import { useApp } from '../AppContext';
import { GroupedSurface, SessionCard, formatShortDate } from '../components/Primitives';

export function TriagePage() {
  const { nowParts, courseModels, sessionModels, services, reload, showToast } = useApp();
  const navigate = useNavigate();

  const queue = useMemo(
    () =>
      sessionModels
        .filter((s) => s.isBacklogEligibleOn(nowParts))
        .sort((a, b) => a.date.localeCompare(b.date) || a.startHour - b.startHour),
    [sessionModels, nowParts],
  );

  const daysCount = useMemo(() => new Set(queue.map((s) => s.date)).size, [queue]);

  const [index, setIndex] = useState(0);
  const clampedIndex = queue.length === 0 ? 0 : Math.min(index, queue.length - 1);
  const current = queue[clampedIndex] ?? null;

  const courseById = useMemo(
    () => new Map(courseModels.map((c) => [c.id, c])),
    [courseModels],
  );

  const handleAction = useCallback(
    async (
      sessionId: number,
      action: () => Promise<void>,
      label: string,
    ) => {
      await action();
      await reload();
      showToast(label, async () => {
        await services.repo.reopenSession(sessionId);
        await reload();
      });
    },
    [reload, services.repo, showToast],
  );

  useEffect(() => {
    if (!current) return;
    function onKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (!current) return;

      const key = e.key.toLowerCase();
      if (key === 'p') {
        e.preventDefault();
        void handleAction(
          current.id,
          () =>
            services.repo.approveSession(
              current.id,
              UnitMask.allPresent(current.unitsPlanned).bits,
            ),
          'Marked present',
        );
      } else if (key === 'a') {
        e.preventDefault();
        void handleAction(
          current.id,
          () => services.repo.markSessionAbsent(current.id),
          'Marked absent',
        );
      } else if (key === 'c') {
        e.preventDefault();
        void handleAction(
          current.id,
          () => services.repo.cancelSession(current.id, 'FACULTY_CANCELLED', null),
          'Marked cancelled',
        );
      } else if (key === 'arrowright' || key === 'j') {
        e.preventDefault();
        setIndex((i) => Math.min(queue.length - 1, i + 1));
      } else if (key === 'arrowleft' || key === 'k') {
        e.preventDefault();
        setIndex((i) => Math.max(0, i - 1));
      } else if (key === 'escape') {
        navigate('/');
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [current, handleAction, navigate, queue.length, services.repo]);

  if (!current) {
    return (
      <div className="mx-auto max-w-lg py-10">
        <GroupedSurface className="p-8 text-center">
          <CheckCircle2
            className="mx-auto h-8 w-8 text-[var(--band-full-text)]"
            aria-hidden="true"
          />
          <h1 className="mt-3 text-lg font-semibold text-[var(--ink-primary)]">All caught up</h1>
          <p className="mt-1 text-sm text-[var(--ink-muted)]">
            Every past class has been reviewed.
          </p>
          <button
            type="button"
            onClick={() => navigate('/')}
            className="mt-5 min-h-[44px] rounded-lg bg-[var(--accent-primary)] px-5 text-sm font-semibold text-[var(--accent-on-primary)]"
          >
            Back to dashboard
          </button>
        </GroupedSurface>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-xl space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--ink-primary)]">
            Review past classes
          </h1>
          <p className="tabular-nums text-xs text-[var(--ink-muted)]">
            {daysCount} {daysCount === 1 ? 'day' : 'days'} to review · {clampedIndex + 1} of{' '}
            {queue.length} · {formatShortDate(current.date)}
          </p>
        </div>
        <button
          type="button"
          onClick={() => navigate('/')}
          className="min-h-[40px] rounded-lg border border-[var(--border-hairline)] px-3 text-xs font-medium text-[var(--ink-primary)]"
        >
          Done
        </button>
      </div>

      <SessionCard
        session={current}
        course={courseById.get(current.courseId)}
        onCourseClick={() => navigate(`/courses/${current.courseId}`)}
        onApprove={(maskBits) =>
          handleAction(
            current.id,
            () => services.repo.approveSession(current.id, maskBits),
            'Marked present',
          )
        }
        onAbsent={() =>
          handleAction(
            current.id,
            () => services.repo.markSessionAbsent(current.id),
            'Marked absent',
          )
        }
        onCancel={(reason: CancellationReason, note: string | null) =>
          handleAction(
            current.id,
            () => services.repo.cancelSession(current.id, reason, note),
            'Marked cancelled',
          )
        }
        onReopen={() =>
          handleAction(
            current.id,
            () => services.repo.reopenSession(current.id),
            'Reopened session',
          )
        }
      />

      <p className="text-center text-xs text-[var(--ink-muted)]">
        Shortcuts: <kbd className="font-mono">P</kbd> present · <kbd className="font-mono">A</kbd>{' '}
        absent · <kbd className="font-mono">C</kbd> cancel · <kbd className="font-mono">←/→</kbd>{' '}
        skip
      </p>
    </div>
  );
}
