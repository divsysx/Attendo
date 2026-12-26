import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArchiveRestore, Calculator, CalendarPlus, Pencil, Plus, Trash2, X } from 'lucide-react';
import {
  ALL_DAYS_OF_WEEK,
  AttendanceEngine,
  Glossary,
  InstructorResolver,
  Percent,
  Tally,
  TimeGrid,
  type DayOfWeek,
  type SessionKindName,
} from '../../core';
import { useApp } from '../AppContext';
import {
  GroupedSurface,
  InfoDisclosure,
  MonthCalendar,
  PercentPicker,
  TargetMarginGauge,
  formatAdviceLine,
  formatShortDate,
} from '../components/Primitives';

const SHORT_DAY: Record<DayOfWeek, string> = {
  MONDAY: 'Mon',
  TUESDAY: 'Tue',
  WEDNESDAY: 'Wed',
  THURSDAY: 'Thu',
  FRIDAY: 'Fri',
  SATURDAY: 'Sat',
  SUNDAY: 'Sun',
};

function formatMonthHeading(ym: string): string {
  const [y = 2026, m = 1] = ym.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export function CoursesPage() {
  const {
    today,
    activeSemester,
    activeSemesterModel,
    courseModels,
    allCourseModels,
    patternModels,
    sessionModels,
    calendar,
    window: attendanceWindow,
    effectiveTermEnd,
    services,
    reload,
    updateCourse,
    deleteCourse,
    showToast,
  } = useApp();
  const navigate = useNavigate();

  const [newOpen, setNewOpen] = useState(false);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [instructor, setInstructor] = useState('');
  const [targetBp, setTargetBp] = useState(7500);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);

  useEffect(() => {
    if (!newOpen) return;
    function onEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') setNewOpen(false);
    }
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [newOpen]);

  const archivedCourses = useMemo(
    () => allCourseModels.filter((c) => c.archived),
    [allCourseModels],
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold tracking-tight text-[var(--ink-primary)]">Courses</h1>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => navigate('/seed')}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--ink-primary)]"
          >
            <CalendarPlus className="h-3.5 w-3.5" aria-hidden="true" />
            Add from timetable
          </button>
          <button
            type="button"
            onClick={() => setNewOpen(true)}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[var(--accent-primary)] px-3 text-xs font-semibold text-[var(--accent-on-primary)]"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            New course
          </button>
        </div>
      </div>

      <GroupedSurface>
        {courseModels.length === 0 ? (
          <p className="p-6 text-center text-sm text-[var(--ink-muted)]">
            No courses yet. Add from timetable or create one manually.
          </p>
        ) : (
          <ul className="divide-y divide-[var(--border-hairline)]">
            {courseModels.map((course) => {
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
              const pct = tally.percent ? `${tally.percent.format(2)}%` : '—';
              const fillPct =
                tally.unitsHeld > 0
                  ? Math.min(100, Math.max(0, (tally.unitsAttended / tally.unitsHeld) * 100))
                  : 0;
              const isMet =
                tally.unitsHeld > 0 &&
                BigInt(tally.unitsAttended) * 10_000n >=
                  BigInt(course.targetPercent.basisPoints) * BigInt(tally.unitsHeld);
              const barColor =
                tally.unitsHeld === 0
                  ? 'var(--border-strong)'
                  : isMet
                    ? 'var(--band-full-text)'
                    : 'var(--band-absent-text)';

              return (
                <li key={course.id}>
                  <Link
                    to={`/courses/${course.id}`}
                    className="block px-4 py-3.5 hover:bg-[var(--bg-surface-interactive)]"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-[var(--ink-primary)]">
                          {course.code} · {course.name}
                        </p>
                        <p className="tabular-nums mt-0.5 text-xs text-[var(--ink-muted)]">
                          {tally.unitsAttended}/{tally.unitsHeld}h · Target{' '}
                          {course.targetPercent.format(2)}%
                          {course.instructor ? ` · ${course.instructor}` : ''}
                        </p>
                      </div>
                      <span
                        className="tabular-nums w-[68px] shrink-0 text-right text-sm font-semibold"
                        style={{
                          color:
                            tally.unitsHeld === 0
                              ? 'var(--ink-muted)'
                              : isMet
                                ? 'var(--band-full-text)'
                                : 'var(--band-absent-text)',
                        }}
                      >
                        {pct}
                      </span>
                    </div>
                    <div className="relative mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-surface-subtle)]">
                      <div
                        className="h-full rounded-full"
                        style={{ width: `${fillPct}%`, backgroundColor: barColor }}
                      />
                    </div>
                    <p className="mt-1.5 text-[11px] text-[var(--ink-muted)]">
                      {formatAdviceLine(advice, course.targetPercent)}
                    </p>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </GroupedSurface>

      {/* Archived courses */}
      {archivedCourses.length > 0 && (
        <GroupedSurface title={`Archived (${archivedCourses.length})`}>
          <ul className="divide-y divide-[var(--border-hairline)]">
            {archivedCourses.map((course) => (
              <li
                key={course.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs"
              >
                <div className="min-w-0">
                  <p className="truncate font-medium text-[var(--ink-primary)]">
                    {course.code} · {course.name}
                  </p>
                  {course.instructor && (
                    <p className="text-[var(--ink-muted)]">{course.instructor}</p>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      await updateCourse(course.id, { archived: false });
                      showToast(`Restored ${course.code}`);
                    }}
                    className="inline-flex min-h-[34px] items-center gap-1 rounded-md border border-[var(--border-hairline)] px-2.5 text-xs font-medium text-[var(--ink-primary)]"
                  >
                    <ArchiveRestore className="h-3.5 w-3.5" aria-hidden="true" />
                    Unarchive
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteId(course.id)}
                    className="inline-flex min-h-[34px] items-center gap-1 rounded-md border border-[var(--border-hairline)] px-2.5 text-xs font-medium text-[var(--error-fg)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Delete
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </GroupedSurface>
      )}

      {confirmDeleteId !== null && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Delete course"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
        >
          <div className="w-full max-w-sm rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 shadow-xl">
            <h2 className="text-base font-semibold text-[var(--ink-primary)]">Delete course?</h2>
            <p className="mt-1.5 text-sm text-[var(--ink-muted)]">
              This permanently removes the course, its weekly slots, and all recorded sessions.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteId(null)}
                className="min-h-[44px] rounded-lg border border-[var(--border-hairline)] px-4 text-sm text-[var(--ink-primary)]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  const id = confirmDeleteId;
                  setConfirmDeleteId(null);
                  await deleteCourse(id);
                  showToast('Course deleted');
                }}
                className="min-h-[44px] rounded-lg bg-[var(--error-container)] px-4 text-sm font-semibold text-[var(--error-on-container)]"
              >
                Delete course
              </button>
            </div>
          </div>
        </div>
      )}

      {newOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Create course"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
        >
          <div className="w-full max-w-sm rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-[var(--ink-primary)]">New course</h2>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setNewOpen(false)}
                className="rounded-md p-1 text-[var(--ink-muted)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form
              className="mt-4 space-y-3"
              onSubmit={async (e) => {
                e.preventDefault();
                if (!code.trim() || !name.trim()) return;
                await services.repo.createCourse({
                  semesterId: activeSemester?.id ?? null,
                  code: code.trim(),
                  name: name.trim(),
                  instructor: instructor.trim() ? instructor.trim().slice(0, 120) : null,
                  targetBasisPoints: targetBp,
                  colorArgb: 0xff8e95a0,
                });
                await reload();
                setCode('');
                setName('');
                setInstructor('');
                setNewOpen(false);
                showToast('Course created');
              }}
            >
              <div>
                <label
                  htmlFor="new-course-code"
                  className="block text-xs font-medium text-[var(--ink-muted)]"
                >
                  Code
                </label>
                <input
                  id="new-course-code"
                  type="text"
                  required
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="e.g. CS301"
                  className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)]"
                />
              </div>
              <div>
                <label
                  htmlFor="new-course-name"
                  className="block text-xs font-medium text-[var(--ink-muted)]"
                >
                  Name
                </label>
                <input
                  id="new-course-name"
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Operating Systems"
                  className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)]"
                />
              </div>
              <div>
                <label
                  htmlFor="new-course-instructor"
                  className="block text-xs font-medium text-[var(--ink-muted)]"
                >
                  Instructor (optional)
                </label>
                <input
                  id="new-course-instructor"
                  type="text"
                  maxLength={120}
                  value={instructor}
                  onChange={(e) => setInstructor(e.target.value)}
                  placeholder="e.g. Dr. R. Sharma"
                  className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)]"
                />
              </div>
              <PercentPicker
                id="new-course-target"
                label="Target"
                valueBp={targetBp}
                onChangeBp={setTargetBp}
              />
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setNewOpen(false)}
                  className="min-h-[44px] rounded-lg border border-[var(--border-hairline)] px-4 text-sm text-[var(--ink-primary)]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="min-h-[44px] rounded-lg bg-[var(--accent-primary)] px-4 text-sm font-semibold text-[var(--accent-on-primary)]"
                >
                  Create
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export function CourseEditorPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { allCourseModels, updateCourse, deleteCourse, showToast } = useApp();

  const courseId = Number(id);
  const course = allCourseModels.find((c) => c.id === courseId) ?? null;

  const [code, setCode] = useState(() => course?.code ?? '');
  const [name, setName] = useState(() => course?.name ?? '');
  const [instructor, setInstructor] = useState(() => course?.instructor ?? '');
  const [targetBp, setTargetBp] = useState(() => course?.targetPercent.basisPoints ?? 7500);
  const [archived, setArchived] = useState(() => course?.archived ?? false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (!course) return;
    setCode(course.code);
    setName(course.name);
    setInstructor(course.instructor ?? '');
    setTargetBp(course.targetPercent.basisPoints);
    setArchived(course.archived);
  }, [course]);

  if (!course) {
    return (
      <div className="py-10 text-center text-sm text-[var(--ink-muted)]">
        Course not found.{' '}
        <Link to="/courses" className="underline">
          Back to courses
        </Link>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-xl space-y-5">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold tracking-tight text-[var(--ink-primary)]">
          Edit course
        </h1>
        <Link
          to={`/courses/${course.id}`}
          className="text-xs font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
        >
          Back to course
        </Link>
      </div>

      <GroupedSurface className="p-5">
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!code.trim() || !name.trim()) return;
            await updateCourse(course.id, {
              code: code.trim(),
              name: name.trim(),
              instructor: instructor.trim() ? instructor.trim().slice(0, 120) : null,
              targetBasisPoints: targetBp,
              archived,
            });
            showToast('Course saved');
            navigate(`/courses/${course.id}`, { replace: true });
          }}
        >
          <div>
            <label
              htmlFor="edit-course-code"
              className="block text-xs font-medium text-[var(--ink-muted)]"
            >
              Code
            </label>
            <input
              id="edit-course-code"
              type="text"
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)]"
            />
          </div>

          <div>
            <label
              htmlFor="edit-course-name"
              className="block text-xs font-medium text-[var(--ink-muted)]"
            >
              Name
            </label>
            <input
              id="edit-course-name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)]"
            />
          </div>

          <div>
            <label
              htmlFor="edit-course-instructor"
              className="block text-xs font-medium text-[var(--ink-muted)]"
            >
              Instructor (optional)
            </label>
            <input
              id="edit-course-instructor"
              type="text"
              maxLength={120}
              value={instructor}
              onChange={(e) => setInstructor(e.target.value)}
              placeholder="Leave blank to use timetable instructor"
              className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)]"
            />
          </div>

          <PercentPicker
            id="edit-course-target"
            label="Target"
            valueBp={targetBp}
            onChangeBp={setTargetBp}
          />

          <label className="flex min-h-[44px] cursor-pointer items-center justify-between rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)]">
            <span>Archived</span>
            <input
              type="checkbox"
              checked={archived}
              onChange={(e) => setArchived(e.target.checked)}
              className="h-4 w-4 accent-[var(--accent-primary)]"
            />
          </label>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-4">
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] px-3.5 text-sm font-medium text-[var(--error-fg)] hover:bg-[var(--error-container)]"
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              Delete course
            </button>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => navigate(`/courses/${course.id}`)}
                className="min-h-[44px] rounded-lg border border-[var(--border-hairline)] px-4 text-sm text-[var(--ink-primary)]"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="min-h-[44px] rounded-lg bg-[var(--accent-primary)] px-4 text-sm font-semibold text-[var(--accent-on-primary)]"
              >
                Save changes
              </button>
            </div>
          </div>
        </form>
      </GroupedSurface>

      {confirmDelete && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Confirm delete course"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
        >
          <div className="w-full max-w-sm rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 shadow-xl">
            <h2 className="text-base font-semibold text-[var(--ink-primary)]">
              Delete {course.code}?
            </h2>
            <p className="mt-1.5 text-sm text-[var(--ink-muted)]">
              This removes the course, its weekly slots, and all recorded sessions permanently.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="min-h-[44px] rounded-lg border border-[var(--border-hairline)] px-4 text-sm text-[var(--ink-primary)]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  await deleteCourse(course.id);
                  showToast(`Deleted ${course.code}`);
                  navigate('/courses', { replace: true });
                }}
                className="min-h-[44px] rounded-lg bg-[var(--error-container)] px-4 text-sm font-semibold text-[var(--error-on-container)]"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function CourseDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const {
    today,
    activeSemesterModel,
    allCourseModels,
    patternModels,
    sessionModels,
    settings,
    calendar,
    window: attendanceWindow,
    effectiveTermEnd,
    effectiveTimetable,
    updateCourse,
    retirePattern,
    addPattern,
    showToast,
  } = useApp();

  const courseId = Number(id);
  const course = allCourseModels.find((c) => c.id === courseId) ?? null;

  const [draftTargetBp, setDraftTargetBp] = useState<number>(
    () => course?.targetPercent.basisPoints ?? 7500,
  );
  useEffect(() => {
    if (course) {
      setDraftTargetBp(course.targetPercent.basisPoints);
    }
  }, [course]);

  const [whatIfOpen, setWhatIfOpen] = useState(false);
  const [simAttendHours, setSimAttendHours] = useState(0);
  const [simMissHours, setSimMissHours] = useState(0);

  const [addSlotOpen, setAddSlotOpen] = useState(false);
  const [slotDay, setSlotDay] = useState<DayOfWeek>('MONDAY');
  const [slotHour, setSlotHour] = useState(10);
  const [slotUnits, setSlotUnits] = useState(1);
  const [slotKind, setSlotKind] = useState<SessionKindName>('LECTURE');
  const [slotRoom, setSlotRoom] = useState('');

  useEffect(() => {
    if (!whatIfOpen && !addSlotOpen) return;
    function onEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setWhatIfOpen(false);
        setAddSlotOpen(false);
      }
    }
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [whatIfOpen, addSlotOpen]);

  const courseSessions = useMemo(
    () =>
      sessionModels
        .filter((s) => s.courseId === courseId)
        .sort((a, b) => a.date.localeCompare(b.date) || a.startHour - b.startHour),
    [sessionModels, courseId],
  );

  const coursePatterns = useMemo(
    () => patternModels.filter((p) => p.courseId === courseId),
    [patternModels, courseId],
  );

  // Strict single-instructor resolution: manual course.instructor first, else filtered by (section, batch, code, kind, active patterns)
  const instructors = useMemo(() => {
    if (!course) return [];
    return InstructorResolver.resolve({
      course,
      patterns: coursePatterns,
      section: settings.section,
      batch: settings.batch,
      bookings: effectiveTimetable?.bookings ?? [],
      subjects: effectiveTimetable?.subjects ?? Glossary.EMPTY,
      faculty: effectiveTimetable?.faculty ?? Glossary.EMPTY,
      stemExceptions: effectiveTimetable?.stemExceptions,
    });
  }, [course, coursePatterns, settings.section, settings.batch, effectiveTimetable]);

  const tally = useMemo(
    () => AttendanceEngine.tallyOf(attendanceWindow.filter(courseSessions)),
    [courseSessions, attendanceWindow],
  );

  const remainingUnits = useMemo(() => {
    if (!course) return 0;
    return AttendanceEngine.remainingScheduledUnits({
      patterns: coursePatterns,
      sessions: courseSessions,
      today,
      calendar,
      semester: activeSemesterModel,
      window: attendanceWindow,
    });
  }, [course, coursePatterns, courseSessions, today, calendar, activeSemesterModel, attendanceWindow]);

  const advice = useMemo(() => {
    if (!course) return null;
    return AttendanceEngine.adviseForTerm(
      tally,
      course.targetPercent,
      remainingUnits,
      today,
      effectiveTermEnd,
    );
  }, [course, tally, remainingUnits, today, effectiveTermEnd]);

  // End-of-term "Attend all remaining" vs "Miss all remaining" projections
  const attendAllPct = useMemo(
    () => Percent.ofRatio(tally.unitsAttended + remainingUnits, tally.unitsHeld + remainingUnits),
    [tally, remainingUnits],
  );
  const missAllPct = useMemo(
    () => Percent.ofRatio(tally.unitsAttended, tally.unitsHeld + remainingUnits),
    [tally, remainingUnits],
  );

  // Chronological log grouped by month with running tabular-nums %
  const logGroups = useMemo(() => {
    let runAtt = 0;
    let runCond = 0;
    const rows = courseSessions.map((s) => {
      const counted = s.status === 'HELD' && attendanceWindow.containsDate(s.date);
      const att = counted ? s.unitsAttended : 0;
      const cond = counted ? s.unitsPlanned : 0;
      runAtt += att;
      runCond += cond;
      const pctObj = Percent.ofRatio(runAtt, runCond);
      const runningPct = pctObj ? `${pctObj.format(2)}%` : '—';
      return { session: s, att, cond, runningPct };
    });
    const byMonth = new Map<string, typeof rows>();
    for (const r of rows) {
      const ym = r.session.date.slice(0, 7);
      const list = byMonth.get(ym) ?? [];
      list.push(r);
      byMonth.set(ym, list);
    }
    return [...byMonth.entries()].map(([ym, items]) => ({
      ym,
      label: formatMonthHeading(ym),
      items,
    }));
  }, [courseSessions, attendanceWindow]);

  // Non-mutating What-If BigInt projection
  const projectedAttended = tally.unitsAttended + simAttendHours;
  const projectedConducted = tally.unitsHeld + simAttendHours + simMissHours;
  const projectedAdvice = useMemo(() => {
    if (!course) return null;
    return AttendanceEngine.advise(
      new Tally(projectedAttended, projectedConducted),
      course.targetPercent,
    );
  }, [course, projectedAttended, projectedConducted]);

  if (!course) {
    return (
      <div className="py-10 text-center text-sm text-[var(--ink-muted)]">
        Course not found.{' '}
        <Link to="/courses" className="underline">
          Back to courses
        </Link>
      </div>
    );
  }

  const targetChanged = draftTargetBp !== course.targetPercent.basisPoints;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs font-medium text-[var(--ink-muted)]">{course.code}</p>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--ink-primary)]">
            {course.name}
          </h1>
          {instructors.length > 0 && (
            <p className="mt-1 text-xs text-[var(--ink-muted)]">
              Instructor{instructors.length > 1 ? 's' : ''}: {instructors.join(', ')}
            </p>
          )}
        </div>

        <div className="flex items-center gap-2">
          <Link
            to={`/courses/${course.id}/edit`}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)]"
          >
            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
            Edit
          </Link>
          <button
            type="button"
            onClick={() => {
              setSimAttendHours(0);
              setSimMissHours(0);
              setWhatIfOpen(true);
            }}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3.5 text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--bg-surface-interactive)]"
          >
            <Calculator className="h-3.5 w-3.5" aria-hidden="true" />
            What-If simulator
          </button>
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-[1fr_340px] lg:items-start">
        <div className="space-y-5">
          <GroupedSurface className="space-y-5 p-5">
            <TargetMarginGauge
              attendedUnits={tally.unitsAttended}
              conductedUnits={tally.unitsHeld}
              target={course.targetPercent}
              advice={advice}
              label={`${course.code} attendance`}
            />

            {remainingUnits > 0 && (
              <div className="grid grid-cols-2 gap-3 border-t border-[var(--border-hairline)] pt-4 text-xs">
                <div className="rounded-lg bg-[var(--bg-canvas)] p-3">
                  <p className="text-[var(--ink-muted)]">Attend all remaining ({remainingUnits}h)</p>
                  <p className="tabular-nums mt-1 text-sm font-semibold text-[var(--band-full-text)]">
                    {attendAllPct ? `${attendAllPct.format(2)}%` : '—'}
                  </p>
                </div>
                <div className="rounded-lg bg-[var(--bg-canvas)] p-3">
                  <p className="text-[var(--ink-muted)]">Miss all remaining ({remainingUnits}h)</p>
                  <p className="tabular-nums mt-1 text-sm font-semibold text-[var(--ink-primary)]">
                    {missAllPct ? `${missAllPct.format(2)}%` : '—'}
                  </p>
                </div>
              </div>
            )}

            <div className="space-y-2.5 border-t border-[var(--border-hairline)] pt-4">
              <PercentPicker
                id="course-target-picker"
                label="Course target"
                valueBp={draftTargetBp}
                onChangeBp={setDraftTargetBp}
              />
              {targetChanged && (
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setDraftTargetBp(course.targetPercent.basisPoints)}
                    className="min-h-[36px] rounded-lg border border-[var(--border-hairline)] px-3 text-xs text-[var(--ink-muted)]"
                  >
                    Reset
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await updateCourse(course.id, { targetBasisPoints: draftTargetBp });
                      showToast('Course target saved');
                    }}
                    className="min-h-[36px] rounded-lg bg-[var(--accent-primary)] px-3 text-xs font-semibold text-[var(--accent-on-primary)]"
                  >
                    Save target
                  </button>
                </div>
              )}
            </div>
          </GroupedSurface>

          {/* Weekly slots with retire-don't-mutate disclosure */}
          <GroupedSurface>
            <div className="border-b border-[var(--border-hairline)] px-4 py-3">
              <InfoDisclosure
                label="Weekly slots"
                text="Retiring a slot sets an end date instead of editing it in place, so past attendance history stays intact."
                header={
                  <h2 className="text-sm font-medium tracking-tight text-[var(--ink-primary)]">
                    Weekly slots
                  </h2>
                }
                trailing={
                  <button
                    type="button"
                    onClick={() => setAddSlotOpen(true)}
                    className="shrink-0 whitespace-nowrap text-xs font-medium text-[var(--ink-primary)] underline underline-offset-2"
                  >
                    + Add slot
                  </button>
                }
              />
            </div>
            {coursePatterns.length === 0 ? (
              <p className="p-4 text-xs text-[var(--ink-muted)]">No weekly slots configured.</p>
            ) : (
              <ul className="divide-y divide-[var(--border-hairline)]">
                {coursePatterns.map((p) => {
                  const isRetired = p.effectiveTo !== null && p.effectiveTo < today;
                  return (
                    <li
                      key={p.id}
                      className="flex items-center justify-between gap-3 px-4 py-3 text-xs"
                    >
                      <div>
                        <p className="font-medium text-[var(--ink-primary)]">
                          {SHORT_DAY[p.dayOfWeek]} · {TimeGrid.rangeLabel(p.startHour, p.units)}
                          {p.room ? ` · ${p.room}` : ''}
                        </p>
                        <p className="tabular-nums text-[var(--ink-muted)]">
                          Effective {p.effectiveFrom}
                          {p.effectiveTo ? ` to ${p.effectiveTo}` : ' onwards'}
                        </p>
                      </div>
                      {!isRetired ? (
                        <button
                          type="button"
                          onClick={async () => {
                            await retirePattern(p.id, today);
                            showToast('Slot retired from today onwards');
                          }}
                          className="rounded-md border border-[var(--border-hairline)] px-2.5 py-1 text-xs text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                        >
                          Retire
                        </button>
                      ) : (
                        <span className="text-[11px] text-[var(--ink-muted)]">Retired</span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </GroupedSurface>

          {/* Chronological log grouped by month with running % */}
          <GroupedSurface title="Attendance log">
            {logGroups.length === 0 ? (
              <p className="p-4 text-xs text-[var(--ink-muted)]">No sessions recorded yet.</p>
            ) : (
              <div className="divide-y divide-[var(--border-hairline)]">
                {logGroups.map((group) => (
                  <div key={group.ym}>
                    <p className="bg-[var(--bg-surface-subtle)] px-4 py-1.5 text-[11px] font-medium text-[var(--ink-muted)]">
                      {group.label}
                    </p>
                    <ul className="divide-y divide-[var(--border-hairline)]">
                      {group.items.map(({ session, att, cond, runningPct }) => (
                        <li key={session.id}>
                          <Link
                            to={`/day/${session.date}`}
                            className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs hover:bg-[var(--bg-surface-interactive)]"
                          >
                            <div>
                              <p className="font-medium text-[var(--ink-primary)]">
                                {formatShortDate(session.date)} ·{' '}
                                {TimeGrid.rangeLabel(session.startHour, session.unitsPlanned)}
                              </p>
                              <p className="tabular-nums text-[var(--ink-muted)]">
                                {session.status === 'HELD'
                                  ? `${att}/${cond}h`
                                  : session.status === 'CANCELLED'
                                    ? 'Cancelled'
                                    : 'Awaiting review'}
                              </p>
                            </div>
                            <span className="tabular-nums w-[64px] text-right font-semibold text-[var(--ink-primary)]">
                              {runningPct}
                            </span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </GroupedSurface>
        </div>

        {/* Right pane: MonthCalendar */}
        <GroupedSurface title="Monthly calendar" className="p-4">
          <MonthCalendar
            sessions={courseSessions}
            initialMonthIso={today}
            onSelectDate={(d) => navigate(`/day/${d}`)}
          />
        </GroupedSurface>
      </div>

      {/* Non-mutating Desktop Slide-over What-If Simulator Drawer */}
      {whatIfOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="What-If simulator"
          className="fixed inset-0 z-50 flex justify-end bg-black/60"
        >
          <div className="h-dvh-safe pt-safe pb-safe flex w-full max-w-md flex-col overflow-y-auto border-l border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 shadow-2xl">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-[var(--ink-primary)]">
                What-If simulator
              </h2>
              <button
                type="button"
                aria-label="Close What-If simulator"
                onClick={() => setWhatIfOpen(false)}
                className="rounded-md p-1 text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mt-1 text-xs text-[var(--ink-muted)]">
              Preview how upcoming classes affect {course.code}. Nothing here changes your saved
              attendance.
            </p>

            <div className="mt-5 space-y-4">
              <div className="flex items-center justify-between gap-3">
                <label
                  htmlFor="sim-attend"
                  className="text-sm font-medium text-[var(--ink-primary)]"
                >
                  Attend next hours
                </label>
                <input
                  id="sim-attend"
                  type="number"
                  min={0}
                  max={200}
                  value={simAttendHours}
                  onChange={(e) => setSimAttendHours(Math.max(0, Number(e.target.value) || 0))}
                  className="tabular-nums w-24 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 text-right text-sm text-[var(--ink-primary)]"
                />
              </div>

              <div className="flex items-center justify-between gap-3">
                <label
                  htmlFor="sim-miss"
                  className="text-sm font-medium text-[var(--ink-primary)]"
                >
                  Miss next hours
                </label>
                <input
                  id="sim-miss"
                  type="number"
                  min={0}
                  max={200}
                  value={simMissHours}
                  onChange={(e) => setSimMissHours(Math.max(0, Number(e.target.value) || 0))}
                  className="tabular-nums w-24 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 text-right text-sm text-[var(--ink-primary)]"
                />
              </div>
            </div>

            <div className="mt-6 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4">
              <TargetMarginGauge
                attendedUnits={projectedAttended}
                conductedUnits={projectedConducted}
                target={course.targetPercent}
                advice={projectedAdvice}
                label="Projected attendance"
              />
            </div>

            <div className="mt-auto flex justify-end pt-4">
              <button
                type="button"
                onClick={() => setWhatIfOpen(false)}
                className="min-h-[44px] rounded-lg bg-[var(--accent-primary)] px-4 text-sm font-semibold text-[var(--accent-on-primary)]"
              >
                Close preview
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add weekly slot modal */}
      {addSlotOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Add weekly slot"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
        >
          <div className="w-full max-w-sm rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 shadow-xl">
            <h2 className="text-base font-semibold text-[var(--ink-primary)]">Add weekly slot</h2>
            <form
              className="mt-4 space-y-3"
              onSubmit={async (e) => {
                e.preventDefault();
                await addPattern({
                  courseId: course.id,
                  dayOfWeek: slotDay,
                  startHour: slotHour,
                  units: slotUnits,
                  kind: slotKind,
                  room: slotRoom.trim() || null,
                  effectiveFrom: today,
                });
                setAddSlotOpen(false);
                showToast('Weekly slot added');
              }}
            >
              <div>
                <label
                  htmlFor="slot-day"
                  className="block text-xs font-medium text-[var(--ink-muted)]"
                >
                  Day
                </label>
                <select
                  id="slot-day"
                  value={slotDay}
                  onChange={(e) => setSlotDay(e.target.value as DayOfWeek)}
                  className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)]"
                >
                  {ALL_DAYS_OF_WEEK.slice(0, 6).map((d) => (
                    <option key={d} value={d}>
                      {SHORT_DAY[d]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="slot-hour"
                    className="block text-xs font-medium text-[var(--ink-muted)]"
                  >
                    Start hour
                  </label>
                  <select
                    id="slot-hour"
                    value={slotHour}
                    onChange={(e) => setSlotHour(Number(e.target.value))}
                    className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)]"
                  >
                    {Array.from({ length: 9 }, (_, i) => 9 + i).map((h) => (
                      <option key={h} value={h}>
                        {TimeGrid.hourLabel(h)}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="slot-units"
                    className="block text-xs font-medium text-[var(--ink-muted)]"
                  >
                    Hours
                  </label>
                  <select
                    id="slot-units"
                    value={slotUnits}
                    onChange={(e) => setSlotUnits(Number(e.target.value))}
                    className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)]"
                  >
                    {[1, 2, 3]
                      .filter((u) => slotHour + u <= 18)
                      .map((u) => (
                        <option key={u} value={u}>
                          {u}h
                        </option>
                      ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="slot-kind"
                    className="block text-xs font-medium text-[var(--ink-muted)]"
                  >
                    Kind
                  </label>
                  <select
                    id="slot-kind"
                    value={slotKind}
                    onChange={(e) => setSlotKind(e.target.value as SessionKindName)}
                    className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)]"
                  >
                    <option value="LECTURE">Lecture</option>
                    <option value="PRACTICAL">Lab</option>
                    <option value="TUTORIAL">Tutorial</option>
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="slot-room"
                    className="block text-xs font-medium text-[var(--ink-muted)]"
                  >
                    Room
                  </label>
                  <input
                    id="slot-room"
                    type="text"
                    value={slotRoom}
                    onChange={(e) => setSlotRoom(e.target.value)}
                    placeholder="Optional"
                    className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)]"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setAddSlotOpen(false)}
                  className="min-h-[44px] rounded-lg border border-[var(--border-hairline)] px-4 text-sm text-[var(--ink-primary)]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="min-h-[44px] rounded-lg bg-[var(--accent-primary)] px-4 text-sm font-semibold text-[var(--accent-on-primary)]"
                >
                  Save slot
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
