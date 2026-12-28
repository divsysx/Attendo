import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, Check } from 'lucide-react';
import {
  AcademicCalendar,
  Percent,
  RoomAvailability,
  RoomBooking,
  SectionSeeder,
  TimetableMigration,
  TimeGrid,
} from '../../core';
import { useApp } from '../AppContext';
import { GroupedSurface } from '../components/Primitives';

interface SelectionOverrides {
  readonly defaultSelected: boolean;
  readonly included: ReadonlySet<string>;
  readonly excluded: ReadonlySet<string>;
}

const DEFAULT_SELECTION: SelectionOverrides = {
  defaultSelected: true,
  included: new Set(),
  excluded: new Set(),
};

function isCodeSelected(code: string, sel: SelectionOverrides): boolean {
  if (sel.defaultSelected) return !sel.excluded.has(code);
  return sel.included.has(code);
}

export function SeedPage() {
  const {
    today,
    effectiveTimetable,
    activeSemester,
    courseModels,
    patternModels,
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
  const [selection, setSelection] = useState<SelectionOverrides>(DEFAULT_SELECTION);
  const [creating, setCreating] = useState(false);

  const existingCodes = useMemo(
    () => new Set(courseModels.map((c) => c.code.trim().toLowerCase())),
    [courseModels],
  );

  const termStart =
    activeSemester?.startDate ?? effectiveTimetable?.termHint?.startDate ?? settings.termStart;

  const plan = useMemo(() => {
    if (!effectiveTimetable || !effectiveSection) return null;
    const cutovers = effectiveTimetable.migrations;
    return SectionSeeder.plan(
      effectiveTimetable.bookings,
      effectiveSection,
      termStart,
      batch,
      effectiveTimetable.subjects,
      Percent.ofBasisPoints(settings.defaultTargetBp),
      (code) => TimetableMigration.effectiveFromFor(code, termStart, cutovers),
      effectiveTimetable.stemExceptions,
    );
  }, [effectiveTimetable, effectiveSection, termStart, batch, settings.defaultTargetBp]);

  const selectableProposals = useMemo(() => {
    if (!plan) return [];
    return plan.proposals.filter((p) => !existingCodes.has(p.course.code.trim().toLowerCase()));
  }, [plan, existingCodes]);

  const selectedProposals = useMemo(() => {
    return selectableProposals.filter((p) => isCodeSelected(p.course.code, selection));
  }, [selectableProposals, selection]);

  const existingBookings = useMemo<Array<[string, RoomBooking]>>(() => {
    if (!effectiveTimetable || courseModels.length === 0) return [];
    const courseById = new Map(courseModels.map((c) => [c.id, c]));
    const out: Array<[string, RoomBooking]> = [];
    for (const pat of patternModels) {
      if (!pat.isOpenEnded) continue;
      const course = courseById.get(pat.courseId);
      if (!course || course.archived) continue;
      if (!TimeGrid.fits(pat.startHour, pat.units)) continue;
      const base = SectionSeeder.baseCode(
        course.code,
        effectiveTimetable.subjects,
        effectiveTimetable.stemExceptions,
      );
      out.push([
        base,
        new RoomBooking({
          dayOfWeek: pat.dayOfWeek,
          startHour: pat.startHour,
          units: pat.units,
          room: pat.room && pat.room.trim().length > 0 ? pat.room : null,
          subject: course.code,
          section: effectiveSection || 'TRACKED',
          kind: pat.kind,
        }),
      ]);
    }
    return out;
  }, [courseModels, effectiveSection, effectiveTimetable, patternModels]);

  // Live selection-aware range-merged clashes (including clashes against existing open-ended courses)
  const liveClashes = useMemo(
    () => SectionSeeder.clashesFor(selectedProposals, existingBookings),
    [selectedProposals, existingBookings],
  );

  const selectedUnitsPerWeek = useMemo(
    () => selectedProposals.reduce((sum, p) => sum + p.unitsPerWeek, 0),
    [selectedProposals],
  );

  // Suppress top batch banner once user picks a primary batch (Android SeedScreen parity).
  const needsBatchCheck = useMemo(() => {
    if (!plan) return false;
    return plan.needsBatchChoice;
  }, [plan]);

  function toggleProposal(code: string) {
    setSelection((prev) => {
      if (prev.defaultSelected) {
        const nextExcluded = new Set(prev.excluded);
        if (nextExcluded.has(code)) nextExcluded.delete(code);
        else nextExcluded.add(code);
        return { defaultSelected: true, included: new Set(), excluded: nextExcluded };
      }
      const nextIncluded = new Set(prev.included);
      if (nextIncluded.has(code)) nextIncluded.delete(code);
      else nextIncluded.add(code);
      return { defaultSelected: false, included: nextIncluded, excluded: new Set() };
    });
  }

  async function handleCreate() {
    if (!effectiveTimetable || selectedProposals.length === 0) return;
    setCreating(true);
    try {
      let semesterId = activeSemester?.id ?? null;
      const hint = effectiveTimetable.termHint;
      const seedTermStart = activeSemester?.startDate ?? hint?.startDate ?? settings.termStart;
      const seedTermEnd = activeSemester?.endDate ?? hint?.endDate ?? settings.termEnd;
      if (semesterId === null) {
        semesterId = await services.repo.promoteOrCreateSemester({
          year: hint?.year ?? 2026,
          type: hint?.type ?? 'EVEN',
          startDate: seedTermStart,
          endDate: seedTermEnd,
        });
      }

      const createdCourseIds = new Set<number>();
      for (const proposal of selectedProposals) {
        const courseId = await services.repo.createCourse({
          semesterId,
          code: proposal.course.code,
          name: proposal.course.name,
          targetBasisPoints: proposal.course.targetPercent.basisPoints,
          colorArgb: proposal.course.colorArgb,
        });
        createdCourseIds.add(courseId);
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
        termStart: seedTermStart,
        termEnd: seedTermEnd,
        activeSemesterId: semesterId,
        appliedTimetableSequence: effectiveTimetable.sequence,
      });

      const seedCalendar = new AcademicCalendar({
        termStart: seedTermStart,
        termEnd: seedTermEnd,
        holidays: new Set(settings.holidays),
        workingSaturdays: new Set(settings.workingSaturdays),
      });
      await services.repo.materializeScheduledSessions(today, seedCalendar, createdCourseIds);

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
              setSelection(DEFAULT_SELECTION);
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
                <p className="font-medium text-[var(--band-absent-text)]">{clash.label}</p>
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
                onClick={() => setSelection(DEFAULT_SELECTION)}
                className="font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
              >
                All
              </button>
              <span className="text-[var(--ink-muted)]">·</span>
              <button
                type="button"
                onClick={() =>
                  setSelection({
                    defaultSelected: false,
                    included: new Set(),
                    excluded: new Set(),
                  })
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
            const checked = !alreadyTracked && isCodeSelected(proposal.course.code, selection);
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
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="min-w-0 text-pretty text-sm font-medium [overflow-wrap:anywhere] text-[var(--ink-primary)]">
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
                      {batch !== null && proposal.needsBatchCheck && proposal.batches.length > 0 && (
                        <p className="mt-0.5 text-[11px] font-medium text-[var(--band-partial-text)]">
                          {proposal.batches.join(' / ')} · Check your batch
                        </p>
                      )}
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
