import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, Check } from 'lucide-react';
import {
  Percent,
  RoomAvailability,
  SectionSeeder,
  TimeGrid,
  type DayOfWeek,
} from '../../core';
import { useApp } from '../AppContext';
import { GroupedSurface } from '../components/Primitives';

const SHORT_DAY: Record<DayOfWeek, string> = {
  MONDAY: 'Mon',
  TUESDAY: 'Tue',
  WEDNESDAY: 'Wed',
  THURSDAY: 'Thu',
  FRIDAY: 'Fri',
  SATURDAY: 'Sat',
  SUNDAY: 'Sun',
};

export function SeedPage() {
  const {
    effectiveTimetable,
    activeSemester,
    courseModels,
    settings,
    services,
    reload,
    updateSettings,
    showToast,
  } = useApp();
  const navigate = useNavigate();

  const sections = useMemo(() => {
    if (!effectiveTimetable) return [];
    return RoomAvailability.sections(effectiveTimetable.bookings);
  }, [effectiveTimetable]);

  const [selectedSection, setSelectedSection] = useState<string>(
    () => settings.section ?? sections[0] ?? '',
  );
  const effectiveSection =
    selectedSection && sections.includes(selectedSection) ? selectedSection : (sections[0] ?? '');

  const [batch, setBatch] = useState<string | null>(settings.batch ?? null);
  const [excludedCodes, setExcludedCodes] = useState<ReadonlySet<string>>(() => new Set());
  const [creating, setCreating] = useState(false);

  const existingCodes = useMemo(
    () => new Set(courseModels.map((c) => c.code.trim().toLowerCase())),
    [courseModels],
  );

  const termStart =
    activeSemester?.startDate ?? effectiveTimetable?.termHint?.startDate ?? settings.termStart;

  const plan = useMemo(() => {
    if (!effectiveTimetable || !effectiveSection) return null;
    return SectionSeeder.plan(
      effectiveTimetable.bookings,
      effectiveSection,
      termStart,
      batch,
      effectiveTimetable.subjects,
      Percent.ofBasisPoints(settings.defaultTargetBp),
      () => termStart,
      effectiveTimetable.stemExceptions,
    );
  }, [effectiveTimetable, effectiveSection, termStart, batch, settings.defaultTargetBp]);

  const selectableProposals = useMemo(() => {
    if (!plan) return [];
    return plan.proposals.filter((p) => !existingCodes.has(p.course.code.trim().toLowerCase()));
  }, [plan, existingCodes]);

  const selectedProposals = useMemo(() => {
    return selectableProposals.filter((p) => !excludedCodes.has(p.course.code));
  }, [selectableProposals, excludedCodes]);

  // Live selection-aware range-merged clashes
  const liveClashes = useMemo(
    () => SectionSeeder.clashesFor(selectedProposals),
    [selectedProposals],
  );

  const selectedUnitsPerWeek = useMemo(
    () => selectedProposals.reduce((sum, p) => sum + p.unitsPerWeek, 0),
    [selectedProposals],
  );

  const needsBatchCheck = useMemo(() => {
    if (!plan) return false;
    return plan.needsBatchChoice || selectedProposals.some((p) => p.needsBatchCheck);
  }, [plan, selectedProposals]);

  function toggleProposal(code: string) {
    setExcludedCodes((prev) => {
      const next = new Set(prev);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
  }

  async function handleCreate() {
    if (!effectiveTimetable || selectedProposals.length === 0) return;
    setCreating(true);
    try {
      let semesterId = activeSemester?.id ?? null;
      if (semesterId === null) {
        const hint = effectiveTimetable.termHint;
        semesterId = await services.repo.promoteOrCreateSemester({
          year: hint?.year ?? 2026,
          type: hint?.type ?? 'EVEN',
          startDate: hint?.startDate ?? settings.termStart,
          endDate: hint?.endDate ?? settings.termEnd,
        });
      }

      for (const proposal of selectedProposals) {
        const courseId = await services.repo.createCourse({
          semesterId,
          code: proposal.course.code,
          name: proposal.course.name,
          targetBasisPoints: proposal.course.targetPercent.basisPoints,
          colorArgb: proposal.course.colorArgb,
        });
        for (const pattern of proposal.patterns) {
          await services.repo.createPattern({
            courseId,
            dayOfWeek: pattern.dayOfWeek,
            startHour: pattern.startHour,
            units: pattern.units,
            kind: pattern.kind,
            room: pattern.room,
            effectiveFrom: pattern.effectiveFrom,
          });
        }
      }

      await updateSettings({
        section: effectiveSection,
        batch,
        activeSemesterId: semesterId,
      });
      await reload();
      showToast(`Created ${selectedProposals.length} courses`);
      navigate('/', { replace: true });
    } finally {
      setCreating(false);
    }
  }

  if (!effectiveTimetable || sections.length === 0) {
    return (
      <div className="mx-auto max-w-2xl py-10">
        <GroupedSurface className="p-6 text-center text-sm text-[var(--ink-muted)]">
          Timetable data is not loaded yet. Check your connection or try again later.
        </GroupedSurface>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-[var(--ink-primary)]">
          Add from timetable
        </h1>
        <p className="mt-1 text-xs text-[var(--ink-muted)]">
          Pick your section, batch, and electives. Clashes update live as you toggle courses.
        </p>
      </div>

      {/* Section & Batch selector */}
      <GroupedSurface className="space-y-4 p-4">
        <div>
          <label
            htmlFor="seed-section"
            className="block text-xs font-medium text-[var(--ink-muted)]"
          >
            Section
          </label>
          <select
            id="seed-section"
            value={effectiveSection}
            onChange={(e) => {
              setSelectedSection(e.target.value);
              setBatch(null);
              setExcludedCodes(new Set());
            }}
            className="mt-1.5 w-full max-w-xs rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)]"
          >
            {sections.map((sec) => (
              <option key={sec} value={sec}>
                {sec}
              </option>
            ))}
          </select>
        </div>

        {plan && plan.batchOptions.length > 0 && (
          <div>
            <p className="text-xs font-medium text-[var(--ink-muted)]">Batch</p>
            <div className="mt-1.5 flex flex-wrap gap-2" role="group" aria-label="Batch selection">
              <button
                type="button"
                aria-pressed={batch === null}
                onClick={() => setBatch(null)}
                className={`min-h-[38px] rounded-lg border px-3 text-xs font-medium ${
                  batch === null
                    ? 'border-transparent bg-[var(--accent-primary)] text-[var(--accent-on-primary)]'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--ink-primary)]'
                }`}
              >
                All
              </button>
              {plan.batchOptions.map((b) => (
                <button
                  key={b}
                  type="button"
                  aria-pressed={batch === b}
                  onClick={() => setBatch(b)}
                  className={`min-h-[38px] rounded-lg border px-3 text-xs font-medium ${
                    batch === b
                      ? 'border-transparent bg-[var(--accent-primary)] text-[var(--accent-on-primary)]'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--ink-primary)]'
                  }`}
                >
                  {b}
                </button>
              ))}
            </div>
          </div>
        )}
      </GroupedSurface>

      {/* needsBatchCheck alert */}
      {needsBatchCheck && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--band-partial-bg)] px-4 py-3 text-xs text-[var(--band-partial-fg)]"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div>
            <p className="font-semibold">Check your lab or tutorial batch</p>
            <p className="mt-0.5 opacity-90">
              Some courses in {effectiveSection} split by batch. Pick your batch above to remove
              slots for other batches.
            </p>
          </div>
        </div>
      )}

      {/* Live range-merged clashes */}
      {liveClashes.length > 0 && (
        <GroupedSurface title={`Clashes to check (${liveClashes.length})`} className="border-[var(--band-absent-text)]/40">
          <ul className="divide-y divide-[var(--border-hairline)]">
            {liveClashes.map((clash, idx) => (
              <li
                key={`${clash.dayOfWeek}-${clash.startHour}-${idx}`}
                className="flex items-start justify-between gap-3 px-4 py-3 text-xs"
              >
                <div>
                  <p className="font-semibold text-[var(--band-absent-text)]">
                    {SHORT_DAY[clash.dayOfWeek]} · {TimeGrid.rangeLabel(clash.startHour, clash.units)}
                  </p>
                  <p className="mt-0.5 text-[var(--ink-muted)]">
                    {clash.subjects.join(' vs ')}
                  </p>
                </div>
                <span className="tabular-nums shrink-0 text-[var(--ink-muted)]">
                  {clash.units}h overlap
                </span>
              </li>
            ))}
          </ul>
        </GroupedSurface>
      )}

      {/* Proposed courses list */}
      <GroupedSurface
        title="Courses in this section"
        action={
          selectableProposals.length > 0 && (
            <div className="flex items-center gap-2 text-xs">
              <button
                type="button"
                onClick={() => setExcludedCodes(new Set())}
                className="font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
              >
                All
              </button>
              <span className="text-[var(--border-strong)]">·</span>
              <button
                type="button"
                onClick={() =>
                  setExcludedCodes(new Set(selectableProposals.map((p) => p.course.code)))
                }
                className="font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
              >
                None
              </button>
            </div>
          )
        }
      >
        <ul className="divide-y divide-[var(--border-hairline)]">
          {(plan?.proposals ?? []).map((proposal) => {
            const alreadyTracked = existingCodes.has(proposal.course.code.trim().toLowerCase());
            const checked = !alreadyTracked && !excludedCodes.has(proposal.course.code);
            return (
              <li key={proposal.course.code}>
                <label
                  className={`flex min-h-[56px] items-center justify-between gap-3 px-4 py-3 ${
                    alreadyTracked
                      ? 'cursor-default opacity-60'
                      : 'cursor-pointer hover:bg-[var(--bg-surface-interactive)]'
                  }`}
                >
                  <div className="flex items-start gap-3 min-w-0">
                    <span
                      className={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border ${
                        checked || alreadyTracked
                          ? 'border-transparent bg-[var(--accent-primary)] text-[var(--accent-on-primary)]'
                          : 'border-[var(--border-strong)] bg-transparent'
                      }`}
                    >
                      {(checked || alreadyTracked) && (
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                    </span>
                    <input
                      type="checkbox"
                      disabled={alreadyTracked}
                      checked={checked}
                      onChange={() => toggleProposal(proposal.course.code)}
                      className="sr-only"
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <p className="truncate text-sm font-medium text-[var(--ink-primary)]">
                          {proposal.course.code} · {proposal.course.name}
                        </p>
                        {alreadyTracked && (
                          <span className="rounded bg-[var(--bg-surface-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--ink-muted)]">
                            Already added
                          </span>
                        )}
                      </div>
                      <p className="truncate text-xs text-[var(--ink-muted)]">
                        {proposal.scheduleLabel}
                      </p>
                    </div>
                  </div>
                  <span className="tabular-nums shrink-0 text-xs text-[var(--ink-muted)]">
                    {proposal.unitsPerWeek}h/wk
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      </GroupedSurface>

      {/* Summary directly above Create N courses */}
      <div className="flex flex-col items-end gap-2">
        <p className="tabular-nums text-xs font-medium text-[var(--ink-muted)]">
          {selectedProposals.length} {selectedProposals.length === 1 ? 'course' : 'courses'} ·{' '}
          {selectedUnitsPerWeek} hours/week
        </p>
        <button
          type="button"
          disabled={creating || selectedProposals.length === 0}
          onClick={() => void handleCreate()}
          className="min-h-[48px] w-full rounded-xl bg-[var(--accent-primary)] px-6 text-sm font-semibold text-[var(--accent-on-primary)] disabled:opacity-50 sm:w-auto"
        >
          {creating ? 'Creating…' : `Create ${selectedProposals.length} courses`}
        </button>
      </div>
    </div>
  );
}
