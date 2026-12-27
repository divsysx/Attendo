import { describe, expect, it } from 'vitest';
import {
  AcademicCalendar,
  AttendanceWindow,
  ClassSession,
  Course,
  Percent,
  Semester,
  SessionPattern,
  UnitMask,
} from '../model';
import { AttendanceEngine, Tally } from './attendanceEngine';

describe('AttendanceEngine', () => {
  it('excludes archived and foreign courses and counts legacy marks in the active semester', () => {
    const semester = new Semester({ id: 1, type: 'ODD', year: 2026, startDate: '2026-08-03', endDate: '2026-08-10' });
    const active = new Course({ id: 1, semesterId: 1, name: 'Math', code: 'M' });
    const courses = [active, active.copy({ id: 2, archived: true }), active.copy({ id: 3, semesterId: 2 }),
      new Course({ id: 4, code: 'LEGACY', name: 'Legacy' })];
    const sessions = courses.map(c => new ClassSession({ courseId: c.id, date: semester.startDate,
      startHour: 9, unitsPlanned: 1, status: 'HELD', unitsMask: UnitMask.allPresent(1) }));
    const stats = AttendanceEngine.semesterStats(semester, courses, sessions);
    expect(stats.perCourse.map(s => s.course.id)).toEqual([1, 4]);
    expect(stats.tally.unitsHeld).toBe(2);
  });

  it('computes hour-weighted overall percentage rather than mean of course averages', () => {
    const c1 = new Course({ id: 1, name: 'A', code: 'A' });
    const c2 = new Course({ id: 2, name: 'B', code: 'B' });
    const sessions = [
      // c1: 1/2 = 50%
      new ClassSession({
        id: 1,
        courseId: 1,
        date: '2026-08-03',
        startHour: 9,
        unitsPlanned: 2,
        unitsMask: UnitMask.of(0),
        status: 'HELD',
      }),
      // c2: 6/6 = 100%
      new ClassSession({
        id: 2,
        courseId: 2,
        date: '2026-08-03',
        startHour: 11,
        unitsPlanned: 6,
        unitsMask: UnitMask.allPresent(6),
        status: 'HELD',
      }),
      // SCHEDULED and CANCELLED must not count
      new ClassSession({
        id: 3,
        courseId: 1,
        date: '2026-08-04',
        startHour: 9,
        unitsPlanned: 2,
        unitsMask: UnitMask.allPresent(2),
        status: 'SCHEDULED',
      }),
      new ClassSession({
        id: 4,
        courseId: 2,
        date: '2026-08-04',
        startHour: 11,
        unitsPlanned: 2,
        unitsMask: UnitMask.NONE,
        status: 'CANCELLED',
        cancellationReason: 'FACULTY_CANCELLED',
      }),
    ];

    const stats = AttendanceEngine.overallStats([c1, c2], sessions);
    expect(stats.tally.unitsAttended).toBe(7);
    expect(stats.tally.unitsHeld).toBe(8);
    expect(stats.percent?.basisPoints).toBe(8750);
  });

  it('uses exact BigInt cross-multiplication on 5999/8000 boundary, 0/0 null, and 100% unreachable', () => {
    // 5999/8000 = 74.9875% -> displays 75% at 1dp, yet MUST fail 75%
    const borderline = AttendanceEngine.advise(new Tally(5999, 8000), Percent.DEFAULT_TARGET);
    expect(borderline.meetsTarget).toBe(false);
    expect(borderline.unitsCanSkip).toBe(0);
    expect(borderline.unitsMustAttend).toBe(4);
    expect(borderline.targetReachable).toBe(true);

    // 60/80 = exactly 75% -> meets target, 0 skippable
    const exact = AttendanceEngine.advise(new Tally(60, 80), Percent.DEFAULT_TARGET);
    expect(exact.meetsTarget).toBe(true);
    expect(exact.unitsCanSkip).toBe(0);
    expect(exact.unitsMustAttend).toBe(0);

    // 0/0 -> current is null
    const empty = AttendanceEngine.advise(Tally.EMPTY, Percent.DEFAULT_TARGET);
    expect(empty.current).toBeNull();
    expect(empty.meetsTarget).toBe(true);

    // 100% target with a miss -> unreachable
    const unreachable = AttendanceEngine.advise(new Tally(9, 10), Percent.FULL);
    expect(unreachable.meetsTarget).toBe(false);
    expect(unreachable.targetReachable).toBe(false);
    expect(unreachable.unitsMustAttend).toBe(0);

    // 0% target -> MAX_SAFE_INTEGER / INT_MAX skippable
    const zeroTarget = AttendanceEngine.advise(new Tally(0, 5), Percent.ZERO);
    expect(zeroTarget.meetsTarget).toBe(true);
    expect(zeroTarget.unitsCanSkip).toBe(AttendanceEngine.INT_MAX);
  });

  it('computes effectiveTermEnd, remainingScheduledUnits, and adviseForTerm verdicts', () => {
    const calendar = new AcademicCalendar({
      termStart: '2026-08-03', // Mon
      termEnd: '2026-08-10', // Mon
      holidays: new Set(['2026-08-08']), // Sat holiday
    });
    const semester = new Semester({
      id: 1,
      year: 2026,
      type: 'ODD',
      startDate: '2026-08-03',
      endDate: '2026-08-09', // earlier than calendar.termEnd
    });

    expect(AttendanceEngine.effectiveTermEnd(calendar, semester)).toBe('2026-08-09');

    const patterns = [
      new SessionPattern({
        id: 10,
        courseId: 1,
        dayOfWeek: 'MONDAY',
        startHour: 9,
        units: 2,
        effectiveFrom: '2026-08-03',
      }),
      new SessionPattern({
        id: 11,
        courseId: 1,
        dayOfWeek: 'SATURDAY',
        startHour: 10,
        units: 2,
        effectiveFrom: '2026-08-03',
      }),
    ];

    // Today = 2026-08-03 (Mon): pattern 10 already HELD today -> shouldn't double count;
    // Saturday 2026-08-08 is a holiday -> shouldn't count even with recurringSaturdays=true;
    // Ad-hoc SCHEDULED session on 2026-08-05 (1 unit) -> should count.
    const sessions = [
      new ClassSession({
        id: 1,
        courseId: 1,
        patternId: 10,
        date: '2026-08-03',
        startHour: 9,
        unitsPlanned: 2,
        unitsMask: UnitMask.allPresent(2),
        status: 'HELD',
      }),
      new ClassSession({
        id: 2,
        courseId: 1,
        patternId: null,
        date: '2026-08-05',
        startHour: 14,
        unitsPlanned: 1,
        unitsMask: UnitMask.allPresent(1),
        status: 'SCHEDULED',
      }),
    ];

    const remaining = AttendanceEngine.remainingScheduledUnits({
      patterns,
      sessions,
      today: '2026-08-03',
      calendar,
      semester,
      window: AttendanceWindow.OPEN,
      recurringSaturdays: true,
    });
    expect(remaining).toBe(1);

    // Term ended verdicts
    const endedMet = AttendanceEngine.adviseForTerm(
      new Tally(8, 10),
      Percent.DEFAULT_TARGET,
      0,
      '2026-08-10',
      '2026-08-09',
    );
    expect(endedMet.status).toBe('TERM_ENDED_MET');
    expect(endedMet.effectiveUnitsCanSkip).toBe(0);

    const endedMissed = AttendanceEngine.adviseForTerm(
      new Tally(6, 10),
      Percent.DEFAULT_TARGET,
      0,
      '2026-08-10',
      '2026-08-09',
    );
    expect(endedMissed.status).toBe('TERM_ENDED_MISSED');

    // In-term but insufficient scheduled units (need 6 units to turn 6/10 into 12/16 = 75%, only 2 left)
    const unreachableInTerm = AttendanceEngine.adviseForTerm(
      new Tally(6, 10),
      Percent.DEFAULT_TARGET,
      2,
      '2026-08-05',
      '2026-08-09',
    );
    expect(unreachableInTerm.status).toBe('UNREACHABLE_IN_SCHEDULED_CLASSES');
    expect(unreachableInTerm.shortfallUnits).toBe(4);
  });
});
