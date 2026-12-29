import { describe, expect, it } from 'vitest';
import {
  AcademicCalendar,
  ClassSession,
  Course,
  RoomBooking,
  Semester,
  SessionPattern,
  UnitMask,
} from '../model';
import {
  AttendanceEngine,
  Glossary,
  RoomAvailability,
  SectionSeeder,
  SessionGenerator,
  SessionOps,
  TimetableConflicts,
  TimetableMigration,
  detectRollover,
} from './index';

describe('SessionGenerator & SessionOps', () => {
  it('uses the first relevant Saturday cutover for day planning, projections and calendar marks', () => {
    const section = '2nd Yr ECE-A';
    const base = new AcademicCalendar({ termStart: '2026-01-05', termEnd: '2026-01-31', holidays: ['2026-01-24'] });
    const booking = new RoomBooking({ dayOfWeek: 'SATURDAY', startHour: 9, units: 2, section, room: null, subject: 'SNKT' });
    const timetable = {
      subjects: Glossary.EMPTY, stemExceptions: new Set<string>(), bookings: [booking],
      migrations: [{ sequence: 2, effectiveFrom: '2026-01-17', introduced: new Set(['SNKT']), renames: {} }],
    };
    const cal = TimetableMigration.calendarForSection(base, section, timetable);
    const patterns = [new SessionPattern({ id: 1, courseId: 1, dayOfWeek: 'SATURDAY', startHour: 9, units: 2, effectiveFrom: base.termStart })];
    expect(SessionGenerator.dayPlan('2026-01-10', patterns, [], cal).isTeachingDay).toBe(false);
    expect(SessionGenerator.dayPlan('2026-01-17', patterns, [], cal).isTeachingDay).toBe(true);
    const rows = SessionGenerator.draftsFor(patterns, [], cal.termStart, cal.termEnd, cal).map(d => d.toSession());
    expect(rows.map(r => r.date)).toEqual(['2026-01-17', '2026-01-31']);
    expect(AttendanceEngine.remainingScheduledUnits({ patterns, sessions: [], today: base.termStart, calendar: cal })).toBe(4);
    expect(AttendanceEngine.remainingScheduledUnits({ patterns, sessions: [], today: base.termStart, calendar: cal, recurringSaturdays: true })).toBe(4);
    const stale = rows[0]!.copy({ date: '2026-01-10' });
    expect(SessionGenerator.dayPlan(stale.date, patterns, [stale], cal).hasAnything).toBe(false);
    expect(AttendanceEngine.remainingScheduledUnits({ patterns, sessions: [stale], today: base.termStart, calendar: cal })).toBe(4);
    const held = stale.copy({ status: 'HELD' });
    expect(SessionGenerator.dayPlan(stale.date, patterns, [held], cal).stored).toEqual([held]);
    expect(AttendanceEngine.dayAttendance('2026-01-10', rows, undefined, cal.termEnd).mark).toBe('NO_CLASS');
    expect(AttendanceEngine.dayAttendance('2026-01-17', rows, undefined, cal.termEnd).mark).toBe('AWAITING_REVIEW');
    expect(base.workingSaturdays.size).toBe(0);
    expect(TimetableMigration.calendarForSection(base, '1st Yr EE-A', timetable)).toBe(base);
  });

  it('limits stored rows and drafts to the same day-plan scope', () => {
    const calendar = new AcademicCalendar({ termStart: '2026-08-03', termEnd: '2026-08-10' });
    const pattern = new SessionPattern({ id: 1, courseId: 1, dayOfWeek: 'MONDAY', startHour: 9,
      units: 1, effectiveFrom: calendar.termStart });
    const patterns = [pattern, pattern.copy({ id: 2, courseId: 2 })];
    const old = new ClassSession({ courseId: 3, date: calendar.termStart, startHour: 11, unitsPlanned: 1 });
    const ids = new Set([2]);
    const plan = SessionGenerator.dayPlan(calendar.termStart, patterns, [old], calendar, ids);
    expect(plan.stored).toHaveLength(0);
    expect(plan.missing.map(d => d.courseId)).toEqual([2]);
    const outside = old.copy({ courseId: 2, date: '2026-07-01' });
    expect(SessionGenerator.dayPlan(outside.date, patterns, [outside], calendar, ids).hasAnything).toBe(false);
  });

  it('generates drafts idempotently without resurrecting cancelled sessions', () => {
    const cal = new AcademicCalendar({
      termStart: '2026-08-03',
      termEnd: '2026-08-10',
    });
    const pat = new SessionPattern({
      id: 1,
      courseId: 1,
      dayOfWeek: 'MONDAY',
      startHour: 9,
      units: 2,
      effectiveFrom: '2026-08-03',
    });
    const cancelledFirst = new ClassSession({
      id: 10,
      courseId: 1,
      patternId: 1,
      date: '2026-08-03',
      startHour: 9,
      unitsPlanned: 2,
      status: 'CANCELLED',
      cancellationReason: 'FACULTY_CANCELLED',
    });

    const drafts = SessionGenerator.draftsFor([pat], [cancelledFirst], '2026-08-03', '2026-08-10', cal);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]?.date).toBe('2026-08-10');
    expect(drafts[0]?.toSession().unitsMask.bits).toBe(0b11);
  });

  it('suppresses duplicate drafts in draftsFor and dayPlan when a retired pattern already has a reviewed session', () => {
    const cal = new AcademicCalendar({
      termStart: '2026-12-01',
      termEnd: '2026-12-31',
    });
    const retired = new SessionPattern({
      id: 1,
      courseId: 1,
      dayOfWeek: 'THURSDAY',
      startHour: 10,
      units: 1,
      room: 'R2',
      effectiveFrom: '2026-12-01',
      effectiveTo: '2026-12-23',
    });
    const replacement = new SessionPattern({
      id: 2,
      courseId: 1,
      dayOfWeek: 'THURSDAY',
      startHour: 14,
      units: 1,
      room: '314',
      effectiveFrom: '2026-12-24',
    });
    const markedUnderRetired = new ClassSession({
      id: 10,
      courseId: 1,
      patternId: 1,
      date: '2026-12-24',
      startHour: 10,
      unitsPlanned: 1,
      unitsMask: UnitMask.allPresent(1),
      status: 'HELD',
      room: 'R2',
    });

    const plan = SessionGenerator.dayPlan(
      '2026-12-24',
      [retired, replacement],
      [markedUnderRetired],
      cal,
    );
    expect(plan.stored).toHaveLength(1);
    expect(plan.missing).toHaveLength(0);
    expect(plan.isFullyReviewed).toBe(true);
  });

  it('clears CancellationReason.OTHER note on exit and clamps mask on resize', () => {
    const now = '2026-08-10T12:00:00Z';
    const base = new ClassSession({
      id: 1,
      courseId: 1,
      patternId: 1,
      date: '2026-08-10',
      startHour: 9,
      unitsPlanned: 2,
      unitsMask: UnitMask.allPresent(2),
      status: 'SCHEDULED',
      note: 'Bring lab manual',
    });

    // Resize 2h -> 1h clamps mask
    const shrunk = SessionOps.resize(base, 1, now);
    expect(shrunk.unitsPlanned).toBe(1);
    expect(shrunk.unitsMask.bits).toBe(0b1);

    // Cancel with OTHER note, then switch to FACULTY_CANCELLED or approve/reopen -> clears OTHER note
    const cancelledOther = SessionOps.cancel(base, 'OTHER', now, 'Power cut');
    expect(cancelledOther.note).toBe('Power cut');

    const switchedReason = SessionOps.cancel(cancelledOther, 'FACULTY_CANCELLED', now);
    expect(switchedReason.note).toBeNull();

    const approved = SessionOps.approve(cancelledOther, now);
    expect(approved.note).toBeNull();
    expect(approved.status).toBe('HELD');

    const reopened = SessionOps.reopen(cancelledOther, now);
    expect(reopened.note).toBeNull();
    expect(reopened.status).toBe('SCHEDULED');

    // Non-OTHER personal note survives approve
    const approvedPersonal = SessionOps.approve(base, now);
    expect(approvedPersonal.note).toBe('Bring lab manual');

    // Reschedule creates cancelled original + ad-hoc replacement
    const resched = SessionOps.reschedule(base, '2026-08-12', 14, 2, now, 'Moved to Wed');
    expect(resched.cancelledOriginal.status).toBe('CANCELLED');
    expect(resched.cancelledOriginal.cancellationReason).toBe('RESCHEDULED');
    expect(resched.replacement.patternId).toBeNull();
    expect(resched.replacement.movedFromSessionId).toBe(1);
    expect(resched.replacement.date).toBe('2026-08-12');
  });
});

describe('RoomAvailability & TimetableConflicts', () => {
  it('orders numbered rooms ascending before named rooms and folds clubbed classes', () => {
    const bookings = [
      new RoomBooking({
        dayOfWeek: 'MONDAY',
        startHour: 9,
        units: 2,
        room: '312',
        subject: 'ECFC',
        section: '4th Yr CSE-A',
        faculty: 'GS',
      }),
      new RoomBooking({
        dayOfWeek: 'MONDAY',
        startHour: 9,
        units: 2,
        room: '312',
        subject: 'ECFC',
        section: '4th Yr CSE-B',
        faculty: 'GS',
      }),
      new RoomBooking({
        dayOfWeek: 'MONDAY',
        startHour: 11,
        units: 1,
        room: '204',
        subject: 'ADEC',
        section: '2nd Yr CSE-A',
      }),
      new RoomBooking({
        dayOfWeek: 'MONDAY',
        startHour: 11,
        units: 1,
        room: 'Basement Lab',
        subject: 'ADEC',
        section: '2nd Yr CSE-B',
      }),
    ];

    expect(RoomAvailability.rooms(bookings)).toEqual(['204', '312', 'Basement Lab']);
    const groups = RoomAvailability.groupsAt(bookings, { dayOfWeek: 'MONDAY', startHour: 9 });
    expect(groups).toHaveLength(1);
    expect(groups[0]?.sections).toEqual(['4th Yr CSE-A', '4th Yr CSE-B']);

    const conflicts = TimetableConflicts.inUse(bookings);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]?.kind).toBe('CLUBBED');
    expect(conflicts[0]?.startHour).toBe(9);
    expect(conflicts[0]?.endHour).toBe(10);
    expect(TimetableConflicts.genuine(bookings)).toHaveLength(0);
  });
});

describe('SectionSeeder', () => {
  it('honors STEM_EXCEPTIONS, needsBatchCheck, and selection-aware consecutive-hour range-merged clashesFor', () => {
    expect(SectionSeeder.baseCode('ECA-A', Glossary.EMPTY, new Set(['ECA-A']))).toBe('ECA-A');
    expect(SectionSeeder.baseCode('DIP-A', Glossary.EMPTY, new Set(['ECA-A']))).toBe('DIP');

    const bookings = [
      // Section own batch scheme: A1 / A2 (2 subjects voting for [A1, A2])
      new RoomBooking({
        dayOfWeek: 'MONDAY',
        startHour: 9,
        units: 2,
        room: 'Lab 1',
        subject: 'DBMS',
        section: '2nd Yr CSE-A',
        kind: 'PRACTICAL',
        batch: 'A1',
      }),
      new RoomBooking({
        dayOfWeek: 'MONDAY',
        startHour: 11,
        units: 2,
        room: 'Lab 1',
        subject: 'DBMS',
        section: '2nd Yr CSE-A',
        kind: 'PRACTICAL',
        batch: 'A2',
      }),
      new RoomBooking({
        dayOfWeek: 'TUESDAY',
        startHour: 9,
        units: 2,
        room: 'Lab 2',
        subject: 'DSD',
        section: '2nd Yr CSE-A',
        kind: 'PRACTICAL',
        batch: 'A1',
      }),
      new RoomBooking({
        dayOfWeek: 'TUESDAY',
        startHour: 11,
        units: 2,
        room: 'Lab 2',
        subject: 'DSD',
        section: '2nd Yr CSE-A',
        kind: 'PRACTICAL',
        batch: 'A2',
      }),
      // Secondary batch scheme G1/G2 -> needsBatchCheck = true when A1 is chosen
      new RoomBooking({
        dayOfWeek: 'WEDNESDAY',
        startHour: 16,
        units: 2,
        room: 'Lab 3',
        subject: 'STAT',
        section: '2nd Yr CSE-A',
        kind: 'PRACTICAL',
        batch: 'G1',
      }),
      new RoomBooking({
        dayOfWeek: 'WEDNESDAY',
        startHour: 16,
        units: 2,
        room: 'Lab 4',
        subject: 'STAT',
        section: '2nd Yr CSE-A',
        kind: 'PRACTICAL',
        batch: 'G2',
      }),
      // Another subject colliding for 2 consecutive hours (16-18) with STAT
      new RoomBooking({
        dayOfWeek: 'WEDNESDAY',
        startHour: 16,
        units: 2,
        room: '204',
        subject: 'OE-1',
        section: '2nd Yr CSE-A',
        kind: 'LECTURE',
      }),
    ];

    const plan = SectionSeeder.plan(bookings, '2nd Yr CSE-A', '2026-07-28', 'A1');
    const statLab = plan.proposals.find((p) => p.course.code === 'STAT Lab');
    // Primary batch A1 was already chosen -> suppress needsBatchCheck for secondary scheme while keeping all slots
    expect(statLab?.needsBatchCheck).toBe(false);
    expect(statLab?.batches).toEqual(['G1', 'G2']);

    // Full plan has a 2-hour merged clash on Wed 4–6 PM between OE-1 and STAT Lab
    expect(plan.clashes).toHaveLength(1);
    expect(plan.clashes[0]?.startHour).toBe(16);
    expect(plan.clashes[0]?.units).toBe(2);
    expect(plan.clashes[0]?.endHour).toBe(18);
    expect(plan.clashes[0]?.label).toBe('Wed 4–6 PM: OE-1 vs STAT Lab (G1) vs STAT Lab (G2)');

    // Selection-aware: if student unchecks OE-1, clash disappears
    const withoutOe = plan.proposals.filter((p) => p.course.code !== 'OE-1');
    expect(SectionSeeder.clashesFor(withoutOe)).toHaveLength(0);
  });
});

describe('TimetableMigration & RolloverDecision', () => {
  it('plans 5-tuple slot migrations, effectiveFromFor, and multi-cutover rename chains', () => {
    expect(TimetableMigration.effectiveFromFor('MLDL Lab', '2026-07-28')).toBe('2026-09-17');
    expect(TimetableMigration.effectiveFromFor('DE-1', '2026-07-28')).toBe('2026-07-28');
    expect(TimetableMigration.effectiveFromFor('DE', '2026-07-28')).toBe('2026-09-17');

    const chained = TimetableMigration.composeRenames([
      { sequence: 1, effectiveFrom: '2026-09-17', renames: { A: 'B' }, introduced: new Set() },
      { sequence: 2, effectiveFrom: '2026-10-01', renames: { B: 'C' }, introduced: new Set() },
    ]);
    expect(chained).toEqual({ A: 'C', B: 'C' });

    const sfl = new Course({ id: 1, name: 'Sports', code: 'SFL' });
    const oldPat = new SessionPattern({
      id: 1,
      courseId: 1,
      dayOfWeek: 'WEDNESDAY',
      startHour: 15,
      units: 2,
      room: '204',
      effectiveFrom: '2026-07-28',
    });
    const incoming = SectionSeeder.plan(
      [
        new RoomBooking({
          dayOfWeek: 'WEDNESDAY',
          startHour: 15,
          units: 2,
          room: '312', // room changed -> 5-tuple differs -> retire + add
          subject: 'FIT INDIA',
          section: '2nd Yr CSE-A',
        }),
      ],
      '2nd Yr CSE-A',
      '2026-07-28',
    ).proposals;

    const migration = TimetableMigration.plan([sfl], [oldPat], incoming);
    expect(migration.changes).toHaveLength(1);
    expect(migration.changes[0]?.renamed).toBe(true);
    expect(migration.changes[0]?.retired).toHaveLength(1);
    expect(migration.changes[0]?.added).toHaveLength(1);
  });

  it('guards rollover against chronological downgrade and fresh installs with zero tracked data', () => {
    const odd26 = new Semester({
      year: 2026,
      type: 'ODD',
      startDate: '2026-07-28',
      endDate: '2026-11-20',
    });
    const even27 = new Semester({
      year: 2027,
      type: 'EVEN',
      startDate: '2027-01-12',
      endDate: '2027-05-15',
    });

    expect(detectRollover(null, odd26).kind).toBe('EstablishSilently');
    // Chronological guard: newer current semester never rolls backward
    expect(detectRollover(even27, odd26, true).kind).toBe('None');
    // Tracked data on older term -> RolloverRequired
    expect(detectRollover(odd26, even27, true).kind).toBe('RolloverRequired');
    // Fresh install (no tracked data) -> EstablishSilently
    expect(detectRollover(odd26, even27, false).kind).toBe('EstablishSilently');
    // Same term with date edit and tracked data -> None
    const odd26DateEdit = odd26.copy({ endDate: '2026-12-01' });
    expect(detectRollover(odd26, odd26DateEdit, true).kind).toBe('None');
    expect(detectRollover(odd26, odd26DateEdit, false).kind).toBe('EstablishSilently');
  });
});
