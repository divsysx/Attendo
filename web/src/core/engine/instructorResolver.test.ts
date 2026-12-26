import { describe, expect, it } from 'vitest';
import { Course, Glossary, InstructorResolver, RoomBooking, SessionPattern } from '../index';

describe('InstructorResolver (Web 1:1 parity with Android :core)', () => {
  const faculty = new Glossary({
    AK: 'Dr. Arun Kumar',
    BS: 'Prof. B. Singh',
    VJ: 'Dr. V. Joshi',
    SJY: 'Prof. S. Yadav',
  });
  const subjects = new Glossary({
    FMB: 'Fluid Mechanics',
    ECW: 'Electronic Workshop',
    DBMS: 'Database Management Systems',
  });

  it('prefers manual course.instructor override over timetable', () => {
    const course = new Course({ id: 1, name: 'Fluid Mechanics', code: 'FMB', instructor: '  Dr. Custom  ' });
    const bookings = [
      new RoomBooking({
        dayOfWeek: 'MONDAY',
        startHour: 9,
        units: 1,
        room: '101',
        subject: 'FMB',
        section: '2nd Yr ME-A',
        faculty: 'AK',
        kind: 'LECTURE',
        batch: null,
      }),
    ];

    expect(
      InstructorResolver.resolve({
        course,
        patterns: [],
        section: '2nd Yr ME-A',
        batch: 'A1',
        bookings,
        subjects,
        faculty,
      }),
    ).toEqual(['Dr. Custom']);
  });

  it('intersects active patterns to pick only the student batch instructor under secondary batch schemes', () => {
    const course = new Course({ id: 1, name: 'Fluid Mechanics Lab', code: 'FMB Lab' });
    const bookings = [
      new RoomBooking({
        dayOfWeek: 'TUESDAY',
        startHour: 14,
        units: 2,
        room: 'L-1',
        subject: 'FMB',
        section: '2nd Yr ME-A',
        faculty: 'AK',
        kind: 'PRACTICAL',
        batch: 'A',
      }),
      new RoomBooking({
        dayOfWeek: 'THURSDAY',
        startHour: 14,
        units: 2,
        room: 'L-2',
        subject: 'FMB',
        section: '2nd Yr ME-A',
        faculty: 'BS',
        kind: 'PRACTICAL',
        batch: 'B',
      }),
    ];
    const patterns = [
      new SessionPattern({
        id: 10,
        courseId: 1,
        dayOfWeek: 'TUESDAY',
        startHour: 14,
        units: 2,
        kind: 'PRACTICAL',
        room: 'L-1',
        effectiveFrom: '2026-07-28',
      }),
    ];

    expect(
      InstructorResolver.resolve({
        course,
        patterns,
        section: '2nd Yr ME-A',
        batch: 'A1',
        bookings,
        subjects,
        faculty,
      }),
    ).toEqual(['Dr. Arun Kumar']);
  });

  it('expands co-taught slash faculty names and resolves -T tutorials', () => {
    const lab = new Course({ id: 1, name: 'Electronic Workshop Lab', code: 'ECW Lab' });
    const tut = new Course({ id: 2, name: 'DBMS Tutorial', code: 'DBMS Tutorial' });
    const bookings = [
      new RoomBooking({
        dayOfWeek: 'TUESDAY',
        startHour: 11,
        units: 2,
        room: '311',
        subject: 'ECW',
        section: '1st Yr ECE-A',
        faculty: 'VJ / SJY',
        kind: 'PRACTICAL',
        batch: 'A2',
      }),
      new RoomBooking({
        dayOfWeek: 'WEDNESDAY',
        startHour: 10,
        units: 1,
        room: '205',
        subject: 'DBMS-T',
        section: '1st Yr ECE-A',
        faculty: 'BS',
        kind: 'LECTURE',
        batch: null,
      }),
    ];

    expect(
      InstructorResolver.resolve({
        course: lab,
        patterns: [],
        section: '1st Yr ECE-A',
        batch: 'A2',
        bookings,
        subjects,
        faculty,
      }),
    ).toEqual(['Dr. V. Joshi', 'Prof. S. Yadav']);

    expect(
      InstructorResolver.resolve({
        course: tut,
        patterns: [],
        section: '1st Yr ECE-A',
        batch: 'A2',
        bookings,
        subjects,
        faculty,
      }),
    ).toEqual(['Prof. B. Singh']);
  });
});
