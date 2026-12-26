import type { Course, RoomBooking, SessionPattern } from '../model';
import type { Glossary } from './glossary';
import { RoomAvailability } from './roomAvailability';
import { SectionSeeder } from './sectionSeeder';

const TUTORIAL_TAG = /(?:-T$|\(\s*T\s*\))/i;

type CoursePart = 'THEORY' | 'LAB' | 'TUTORIAL';

function partOf(booking: RoomBooking): CoursePart {
  if (booking.kind === 'PRACTICAL') return 'LAB';
  if (booking.kind === 'TUTORIAL') return 'TUTORIAL';
  if (TUTORIAL_TAG.test(booking.subject)) return 'TUTORIAL';
  return 'THEORY';
}

function filterForBatch(
  rows: readonly RoomBooking[],
  batch: string | null,
): RoomBooking[] {
  if (!batch) return [...rows];
  const lower = batch.toLowerCase();
  const labels = Array.from(new Set(rows.map((r) => r.batch).filter((b): b is string => !!b)));
  if (labels.length === 0) return [...rows];
  if (labels.some((l) => l.toLowerCase() === lower)) {
    return rows.filter((r) => r.batch === null || r.batch.toLowerCase() === lower);
  }
  return [...rows];
}

function matchesPattern(
  pattern: SessionPattern,
  booking: RoomBooking,
  requireRoom: boolean,
): boolean {
  if (pattern.dayOfWeek !== booking.dayOfWeek) return false;
  if (pattern.startHour !== booking.startHour) return false;
  if (pattern.kind !== booking.kind) return false;
  if (requireRoom) {
    const pRoom = pattern.room?.trim() ?? '';
    const bRoom = booking.room?.trim() ?? '';
    if (pRoom.length > 0 && bRoom.length > 0 && pRoom.toLowerCase() !== bRoom.toLowerCase()) {
      return false;
    }
  }
  return true;
}

export interface ResolveInstructorArgs {
  readonly course: Course;
  readonly patterns: readonly SessionPattern[];
  readonly section: string | null;
  readonly batch: string | null;
  readonly bookings: readonly RoomBooking[];
  readonly subjects: Glossary;
  readonly faculty: Glossary;
  readonly stemExceptions?: ReadonlySet<string>;
}

/**
 * 1:1 port of `:core` `InstructorResolver.resolve`.
 *
 * 1. Manual `course.instructor` override (when non-blank) bypasses timetable lookup.
 * 2. Strictly filters timetable bookings by `(section, batch, baseCode, part)` AND intersects
 *    against the course's active `SessionPattern`s (`effectiveTo === null`) on
 *    `(dayOfWeek, startHour, kind[, room])`, falling back only if the intersection is empty.
 */
export const InstructorResolver = {
  resolve(args: ResolveInstructorArgs): string[] {
    const manual = args.course.instructor?.trim();
    if (manual) return [manual];

    if (args.bookings.length === 0) return [];
    const trimmedCode = args.course.code.trim();
    if (!trimmedCode) return [];

    let targetPart: CoursePart = 'THEORY';
    let bareCode = trimmedCode;
    if (/ Lab$/i.test(trimmedCode)) {
      targetPart = 'LAB';
      bareCode = trimmedCode.slice(0, -' Lab'.length).trim();
    } else if (/ Tutorial$/i.test(trimmedCode)) {
      targetPart = 'TUTORIAL';
      bareCode = trimmedCode.slice(0, -' Tutorial'.length).trim();
    }

    const trimmedSection = args.section?.trim();
    if (!trimmedSection) return [];
    const sectionBookings = RoomAvailability.forSection(args.bookings, trimmedSection);
    if (sectionBookings.length === 0) return [];

    const stemExceptions = args.stemExceptions ?? SectionSeeder.STEM_EXCEPTIONS;
    const bareLower = bareCode.toLowerCase();
    const subjectMatches = sectionBookings.filter((booking) => {
      const bookingBase = SectionSeeder.baseCode(booking.subject, args.subjects, stemExceptions);
      return bookingBase.toLowerCase() === bareLower && partOf(booking) === targetPart;
    });
    if (subjectMatches.length === 0) return [];

    const trimmedBatch = args.batch?.trim() || null;
    const batchFiltered = filterForBatch(subjectMatches, trimmedBatch);

    const activePatterns = args.patterns.filter((p) => p.effectiveTo === null);
    let chosen: RoomBooking[];
    if (activePatterns.length > 0) {
      const exactWithRoom = batchFiltered.filter((booking) =>
        activePatterns.some((p) => matchesPattern(p, booking, true)),
      );
      if (exactWithRoom.length > 0) {
        chosen = exactWithRoom;
      } else {
        const slotOnly = batchFiltered.filter((booking) =>
          activePatterns.some((p) => matchesPattern(p, booking, false)),
        );
        chosen = slotOnly.length > 0 ? slotOnly : batchFiltered;
      }
    } else {
      chosen = batchFiltered;
    }

    const expanded = new Set<string>();
    for (const booking of chosen) {
      const rawFaculty = booking.faculty?.trim();
      if (!rawFaculty) continue;
      for (const name of args.faculty.namesOf(rawFaculty)) {
        const clean = name.trim();
        if (clean) expanded.add(clean);
      }
    }
    return Array.from(expanded);
  },
} as const;
