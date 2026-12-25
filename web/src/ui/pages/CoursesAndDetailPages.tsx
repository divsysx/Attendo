import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Calculator, CalendarPlus, Plus, X } from 'lucide-react';
import {
  ALL_DAYS_OF_WEEK,
  AttendanceEngine,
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
  formatShortDate,
} from '../components/Primitives';

export function CoursesPage() {
  const {
    activeSemester,
    courseModels,
    sessionModels,
    window: attendanceWindow,
    services,
    reload,
    showToast,
  } = useApp();
  const navigate = useNavigate();

  const [newOpen, setNewOpen] = useState(false);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [targetBp, setTargetBp] = useState(7500);

  return (
    <div className="space-y-4">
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
              const tally = AttendanceEngine.tallyOf(
                attendanceWindow.filter(sessionModels.filter((s) => s.courseId === course.id)),
              );
              const pct = tally.percent ? `${tally.percent.format(2)}%` : '—';
              return (
                <li key={course.id}>
                  <Link
                    to={`/courses/${course.id}`}
                    className="flex min-h-[56px] items-center justify-between gap-3 px-4 py-3 hover:bg-[var(--bg-surface-interactive)]"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-[var(--ink-primary)]">
                        {course.code} · {course.name}
                      </p>
                      <p className="tabular-nums text-xs text-[var(--ink-muted)]">
                        {tally.unitsAttended}/{tally.unitsHeld}h · Target{' '}
                        {course.targetPercent.format(2)}%
                      </p>
                    </div>
                    <span className="tabular-nums w-[64px] shrink-0 text-right text-sm font-semibold text-[var(--ink-primary)]">
                      {pct}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </GroupedSurface>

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
                  targetBasisPoints: targetBp,
                  colorArgb: 0xff8e95a0,
                });
                await reload();
                setCode('');
                setName('');
                setNewOpen(false);
                showToast('Course created');
              }}
            >
              <div>
                <label className="block text-xs font-medium text-[var(--ink-muted)]">Code</label>
                <input
                  type="text"
                  required
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="e.g. CS301"
                  className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--ink-muted)]">Name</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Operating Systems"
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

export function CourseDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const {
    today,
    activeSemesterModel,
    courseModels,
    patternModels,
    sessionModels,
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
  const course = courseModels.find((c) => c.id === courseId) ?? null;

  const [whatIfOpen, setWhatIfOpen] = useState(false);
  const [simAttendHours, setSimAttendHours] = useState(0);
  const [simMissHours, setSimMissHours] = useState(0);

  const [addSlotOpen, setAddSlotOpen] = useState(false);
  const [slotDay, setSlotDay] = useState<DayOfWeek>('MONDAY');
  const [slotHour, setSlotHour] = useState(10);
  const [slotUnits, setSlotUnits] = useState(1);
  const [slotKind, setSlotKind] = useState<SessionKindName>('LECTURE');
  const [slotRoom, setSlotRoom] = useState('');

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

  // Instructors from active timetable matching course code
  const instructors = useMemo(() => {
    if (!course || !effectiveTimetable) return [];
    const set = new Set<string>();
    const normalizedCode = course.code.trim().toLowerCase();
    for (const b of effectiveTimetable.bookings) {
      if (b.subject.trim().toLowerCase() === normalizedCode && b.faculty) {
        set.add(effectiveTimetable.faculty.nameOf(b.faculty));
      }
    }
    return [...set];
  }, [course, effectiveTimetable]);

  const tally = useMemo(
    () => AttendanceEngine.tallyOf(attendanceWindow.filter(courseSessions)),
    [courseSessions, attendanceWindow],
  );

  const advice = useMemo(() => {
    if (!course) return null;
    const remaining = AttendanceEngine.remainingScheduledUnits({
      patterns: coursePatterns,
      sessions: courseSessions,
      today,
      calendar,
      semester: activeSemesterModel,
      window: attendanceWindow,
    });
    return AttendanceEngine.adviseForTerm(
      tally,
      course.targetPercent,
      remaining,
      today,
      effectiveTermEnd,
    );
  }, [
    course,
    coursePatterns,
    courseSessions,
    calendar,
    activeSemesterModel,
    attendanceWindow,
    today,
    tally,
    effectiveTermEnd,
  ]);

  // Chronological log with running tabular-nums %
  const logRows = useMemo(() => {
    let runAtt = 0;
    let runCond = 0;
    return courseSessions.map((s) => {
      const counted = s.status === 'HELD' && attendanceWindow.containsDate(s.date);
      const att = counted ? s.unitsAttended : 0;
      const cond = counted ? s.unitsPlanned : 0;
      runAtt += att;
      runCond += cond;
      const pctObj = Percent.ofRatio(runAtt, runCond);
      const runningPct = pctObj ? `${pctObj.format(2)}%` : '—';
      return { session: s, att, cond, runningPct };
    });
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

            <div className="border-t border-[var(--border-hairline)] pt-4">
              <PercentPicker
                id="course-target-picker"
                label="Course target"
                valueBp={course.targetPercent.basisPoints}
                onChangeBp={(bp) => {
                  void updateCourse(course.id, { targetBasisPoints: bp });
                }}
              />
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
                          {p.dayOfWeek} · {TimeGrid.rangeLabel(p.startHour, p.units)}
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

          {/* Chronological log with running % */}
          <GroupedSurface title="Attendance log">
            {logRows.length === 0 ? (
              <p className="p-4 text-xs text-[var(--ink-muted)]">No sessions recorded yet.</p>
            ) : (
              <ul className="divide-y divide-[var(--border-hairline)]">
                {logRows.map(({ session, att, cond, runningPct }) => (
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
                <label className="block text-xs font-medium text-[var(--ink-muted)]">Day</label>
                <select
                  value={slotDay}
                  onChange={(e) => setSlotDay(e.target.value as DayOfWeek)}
                  className="mt-1 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--ink-primary)]"
                >
                  {ALL_DAYS_OF_WEEK.slice(0, 6).map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[var(--ink-muted)]">
                    Start hour
                  </label>
                  <select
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
                  <label className="block text-xs font-medium text-[var(--ink-muted)]">Hours</label>
                  <select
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
                  <label className="block text-xs font-medium text-[var(--ink-muted)]">Kind</label>
                  <select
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
                  <label className="block text-xs font-medium text-[var(--ink-muted)]">Room</label>
                  <input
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
