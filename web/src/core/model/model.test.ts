import { describe, expect, it } from 'vitest';
import {
  AcademicCalendar,
  AttendanceStart,
  ClassSession,
  Course,
  Percent,
  RecurringSaturdays,
  RoomBooking,
  Semester,
  SemesterType,
  SessionPattern,
  TimeGrid,
  UnitMask,
  dayOfWeekOf,
  parseIsoDate,
} from './index';

describe('IsoDate helpers', () => {
  it('validates real calendar dates and rejects impossible dates', () => {
    expect(parseIsoDate('2026-07-28')).toBe('2026-07-28');
    expect(parseIsoDate('2024-02-29')).toBe('2024-02-29');
    expect(parseIsoDate('2026-02-29')).toBeNull();
    expect(parseIsoDate('2026-02-30')).toBeNull();
    expect(parseIsoDate('2026-13-01')).toBeNull();
    expect(parseIsoDate('not-a-date')).toBeNull();
  });

  it('computes ISO day of week accurately', () => {
    expect(dayOfWeekOf('2026-07-28')).toBe('TUESDAY');
    expect(dayOfWeekOf('2026-08-01')).toBe('SATURDAY');
    expect(dayOfWeekOf('2026-08-02')).toBe('SUNDAY');
  });
});

describe('TimeGrid', () => {
  it('enforces 8..17 start hours and endHour <= 18', () => {
    expect(TimeGrid.FIRST_START_HOUR).toBe(8);
    expect(TimeGrid.LAST_START_HOUR).toBe(17);
    expect(TimeGrid.LAST_END_HOUR).toBe(18);
    expect(TimeGrid.fits(9, 1)).toBe(true);
    expect(TimeGrid.fits(9, 9)).toBe(true);
    expect(TimeGrid.fits(17, 1)).toBe(true);
    expect(TimeGrid.fits(17, 2)).toBe(false);
    expect(TimeGrid.fits(7, 1)).toBe(false);
    expect(TimeGrid.validStartHours(10)).toEqual([8]);
    expect(TimeGrid.fits(8, 11)).toBe(false);
    expect(TimeGrid.startHours.map(TimeGrid.slotLabel)[0]).toBe('8–9 AM');
    expect(TimeGrid.fits(18, 1)).toBe(false);
    expect(TimeGrid.fits(10, 0)).toBe(false);
  });

  it('formats 12h AM/PM hourLabel, slotLabel, rangeLabel, and unitLabel', () => {
    expect(TimeGrid.hourLabel(9)).toBe('9 AM');
    expect(TimeGrid.hourLabel(12)).toBe('12 PM');
    expect(TimeGrid.hourLabel(13)).toBe('1 PM');
    expect(TimeGrid.hourLabel(18)).toBe('6 PM');
    expect(TimeGrid.slotLabel(11)).toBe('11 AM–12 PM');
    expect(TimeGrid.rangeLabel(9, 2)).toBe('9–11 AM');
    expect(TimeGrid.rangeLabel(11, 2)).toBe('11 AM–1 PM');
    expect(TimeGrid.rangeLabel(13, 1)).toBe('1–2 PM');
    expect(TimeGrid.unitLabel(9, 1)).toBe('10–11 AM');
  });
});

describe('Percent', () => {
  it('formats basis points without trailing zeros', () => {
    expect(Percent.DEFAULT_TARGET.basisPoints).toBe(7500);
    expect(Percent.ofBasisPoints(7500).format(2)).toBe('75');
    expect(Percent.ofBasisPoints(8250).format(2)).toBe('82.5');
    expect(Percent.ofBasisPoints(7525).format(2)).toBe('75.25');
    expect(Percent.ofBasisPoints(7525).format(1)).toBe('75.3');
    expect(Percent.ofBasisPoints(7500).format(0)).toBe('75');
  });

  it('parses user input with exact integer basis points and rejects invalid strings', () => {
    expect(Percent.parseInput('0')?.basisPoints).toBe(0);
    expect(Percent.parseInput('75')?.basisPoints).toBe(7500);
    expect(Percent.parseInput('75.5')?.basisPoints).toBe(7550);
    expect(Percent.parseInput('75.25')?.basisPoints).toBe(7525);
    expect(Percent.parseInput('100')?.basisPoints).toBe(10000);
    expect(Percent.parseInput('100.00')?.basisPoints).toBe(10000);

    expect(Percent.parseInput('')).toBeNull();
    expect(Percent.parseInput('.5')).toBeNull();
    expect(Percent.parseInput('75.')).toBeNull();
    expect(Percent.parseInput('75.125')).toBeNull();
    expect(Percent.parseInput('100.01')).toBeNull();
    expect(Percent.parseInput('101')).toBeNull();
    expect(Percent.parseInput('-1')).toBeNull();
    expect(Percent.parseInput('75..5')).toBeNull();
    expect(Percent.parseInput(' 75')).toBeNull();
  });

  it('validates whole percents without clamping and handles 0/0 ratio as null', () => {
    expect(Percent.ofWholePercent(0)?.basisPoints).toBe(0);
    expect(Percent.ofWholePercent(100)?.basisPoints).toBe(10000);
    expect(Percent.ofWholePercent(-1)).toBeNull();
    expect(Percent.ofWholePercent(101)).toBeNull();

    expect(Percent.ofRatio(0, 0)).toBeNull();
    expect(Percent.ofRatio(60, 80)?.basisPoints).toBe(7500);
    expect(Percent.ofRatio(5999, 8000)?.basisPoints).toBe(7499);
  });
});

describe('UnitMask', () => {
  it('dual-clamps bits on read and write up to MAX_UNITS = 12', () => {
    expect(UnitMask.MAX_UNITS).toBe(12);
    const full3 = UnitMask.allPresent(3);
    expect(full3.bits).toBe(0b111);
    expect(full3.countAttended(2)).toBe(2);
    expect(full3.clampedTo(2).bits).toBe(0b11);
    expect(full3.attendedIndices(2)).toEqual([0, 1]);
    expect(UnitMask.of(0, 2).toggled(2).bits).toBe(0b1);
    expect(UnitMask.of(0, 1).isFullyAttended(2)).toBe(true);
    expect(UnitMask.NONE.isFullyMissed(2)).toBe(true);
  });
});

describe('Semester', () => {
  it('compares term identity chronologically and ignores date edits for isSameTermAs', () => {
    const odd26 = new Semester({
      id: 1,
      year: 2026,
      type: 'ODD',
      startDate: '2026-07-28',
      endDate: '2026-11-20',
    });
    const odd26Revised = new Semester({
      id: 2,
      year: 2026,
      type: 'ODD',
      startDate: '2026-07-28',
      endDate: '2026-12-15',
    });
    const even27 = new Semester({
      id: 3,
      year: 2027,
      type: 'EVEN',
      startDate: '2027-01-12',
      endDate: '2027-05-15',
    });
    const odd27 = new Semester({
      id: 4,
      year: 2027,
      type: 'ODD',
      startDate: '2027-07-28',
      endDate: '2027-11-20',
    });

    expect(odd26.isSameTermAs(odd26Revised)).toBe(true);
    expect(odd26.compareTermTo(even27)).toBeLessThan(0);
    expect(even27.isAfterTerm(odd26)).toBe(true);
    expect(odd27.isAfterTerm(even27)).toBe(true);
    expect(odd26.academicYear).toBe('2026–27');
    expect(even27.academicYear).toBe('2026–27');
    expect(odd26.label).toBe('Odd semester 2026–27');
    expect(odd26.rangeLabel).toBe('28 Jul 2026 – 20 Nov 2026');
    expect(SemesterType.forMonth(6)).toBeNull();
    expect(SemesterType.startingOn('2026-06-25')).toBe('ODD');
  });
});

describe('AcademicCalendar & RecurringSaturdays', () => {
  it('treats holidays as overriding working Saturdays and recurring Saturdays', () => {
    const cal = new AcademicCalendar({
      termStart: '2026-07-28',
      termEnd: '2026-08-10',
      holidays: new Set(['2026-08-01']),
      workingSaturdays: new Set(['2026-08-01', '2026-08-08']),
    });
    expect(cal.isWorkingDay('2026-08-01')).toBe(false); // holiday wins
    expect(cal.isWorkingDay('2026-08-08')).toBe(true);
    expect(cal.isWorkingDay('2026-08-02')).toBe(false); // Sunday

    const expanded = cal.withEverySaturdayWorking();
    expect(expanded.isWorkingDay('2026-08-01')).toBe(false); // holiday still wins
    expect(expanded.isWorkingDay('2026-08-08')).toBe(true);
  });

  it('does not infer Saturday classes from section names without matching bookings', () => {
    expect(RecurringSaturdays.appliesTo('1st Yr CSE-A')).toBe(false);
    expect(RecurringSaturdays.appliesTo('4th Yr EE')).toBe(false);
    expect(RecurringSaturdays.appliesTo('2nd Yr CSE-A')).toBe(false);
    expect(RecurringSaturdays.appliesTo('2nd Yr CSE-A', new Set(['2nd Yr CSE-A']))).toBe(true);
    expect(RecurringSaturdays.appliesTo('1st Yr CSE-A', new Set())).toBe(false);
  });
});

describe('AttendanceWindow & AttendanceStart', () => {
  it('intersects windows safely even when disjoint', () => {
    const sem = new Semester({
      year: 2026,
      type: 'ODD',
      startDate: '2026-07-28',
      endDate: '2026-11-20',
    });
    const personal = new AttendanceStart('PERSONAL', '2026-08-12');
    const win = personal.windowIn(sem);
    expect(win.from).toBe('2026-08-12');
    expect(win.to).toBe('2026-11-20');
    expect(win.containsDate('2026-08-11')).toBe(false);
    expect(win.containsDate('2026-08-12')).toBe(true);

    const lateJoin = new AttendanceStart('PERSONAL', '2026-12-01').windowIn(sem);
    expect(lateJoin.from).toBe('2026-12-01');
    expect(lateJoin.to).toBe('2026-12-01');
  });
});

describe('ClassSession', () => {
  it('enforces reviewable vs backlog boundaries and dual-clamped unitsAttended', () => {
    const todayMorning = new ClassSession({
      id: 1,
      courseId: 1,
      patternId: 1,
      date: '2026-08-19',
      startHour: 9,
      unitsPlanned: 2,
      unitsMask: UnitMask.allPresent(4), // stale bits beyond 2
      status: 'SCHEDULED',
    });
    expect(todayMorning.unitsAttended).toBe(2);
    expect(todayMorning.isReviewableOn('2026-08-19')).toBe(true);
    expect(todayMorning.isReviewableOn('2026-08-18')).toBe(false); // future

    // Ends at 11:00 -> not backlog at 10:59, backlog at 11:00
    expect(todayMorning.isBacklogEligibleOn({ date: '2026-08-19', hour: 10, minute: 59 })).toBe(false);
    expect(todayMorning.isBacklogEligibleOn({ date: '2026-08-19', hour: 11, minute: 0 })).toBe(true);
    expect(todayMorning.isBacklogEligibleOn({ date: '2026-08-20', hour: 9, minute: 0 })).toBe(true);
    expect(todayMorning.isBacklogEligibleOn({ date: '2026-08-18', hour: 18, minute: 0 })).toBe(false);

    const course = new Course({ id: 1, name: 'Signals', code: 'ADEC' });
    expect(course.displayLabel).toBe('ADEC — Signals');

    const pat = new SessionPattern({
      id: 1,
      courseId: 1,
      dayOfWeek: 'MONDAY',
      startHour: 9,
      units: 2,
      effectiveFrom: '2026-07-28',
    });
    expect(pat.endHour).toBe(11);

    const booking = new RoomBooking({
      dayOfWeek: 'MONDAY',
      startHour: 9,
      units: 2,
      room: '204',
      subject: 'ADEC',
      section: '2nd Yr CSE-A',
    });
    expect(booking.occupiesARoom).toBe(true);
  });
});
