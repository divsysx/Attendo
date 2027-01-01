import {
  Course,
  type DayOfWeek,
  type IsoDate,
  Percent,
  RoomBooking,
  SessionKind,
  type SessionKindName,
  SessionPattern,
  TimeGrid,
  dayOfWeekValue,
  dayShortName,
  maxIsoDate,
} from '../model';
import { Glossary } from './glossary';
import { RoomAvailability } from './roomAvailability';

export interface SeedProposal {
  readonly course: Course;
  readonly patterns: readonly SessionPattern[];
  readonly batches: readonly string[];
  readonly sourceBookings: readonly RoomBooking[];
  readonly baseCode: string;
  readonly unitsPerWeek: number;
  readonly isBatchSplit: boolean;
  readonly needsBatchCheck: boolean;
  readonly scheduleLabel: string;
  withCourseId(id: number): SeedProposal;
}

export interface SeedClash {
  readonly dayOfWeek: DayOfWeek;
  readonly startHour: number;
  readonly bookings: readonly RoomBooking[];
  readonly units: number;
  readonly endHour: number;
  readonly subjects: readonly string[];
  readonly label: string;
}

export interface SeedPlan {
  readonly section: string;
  readonly batch: string | null;
  readonly proposals: readonly SeedProposal[];
  readonly clashes: readonly SeedClash[];
  readonly batchOptions: readonly string[];
  readonly isEmpty: boolean;
  readonly unitsPerWeek: number;
  readonly needsBatchChoice: boolean;
  readonly summary: string;
}

type Part = 'THEORY' | 'LAB' | 'TUTORIAL';

const PART_SUFFIX: Readonly<Record<Part, string>> = {
  THEORY: '',
  LAB: ' Lab',
  TUTORIAL: ' Tutorial',
};

const TAG_RE = /-[ABCT]$/i;
const TUTORIAL_TAG_RE = /-T$/i;

function compareStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function makeProposal(
  course: Course,
  patterns: readonly SessionPattern[],
  batches: readonly string[],
  sourceBookings: readonly RoomBooking[],
  baseCode: string,
  needsBatchCheck: boolean = batches.length > 1,
): SeedProposal {
  const unitsPerWeek = patterns.reduce((sum, p) => sum + p.units, 0);
  const scheduleLabel = patterns
    .map((p) => `${dayShortName(p.dayOfWeek)} ${p.slotLabel}`)
    .join(', ');

  return {
    course,
    patterns,
    batches,
    sourceBookings,
    baseCode,
    unitsPerWeek,
    isBatchSplit: batches.length > 0,
    needsBatchCheck,
    scheduleLabel,
    withCourseId(id: number): SeedProposal {
      return makeProposal(
        course.copy({ id }),
        patterns.map((p) => p.copy({ courseId: id })),
        batches,
        sourceBookings,
        baseCode,
        needsBatchCheck,
      );
    },
  };
}

function makeClash(
  dayOfWeek: DayOfWeek,
  startHour: number,
  bookings: readonly RoomBooking[],
  units: number,
): SeedClash {
  if (units < 1) throw new Error(`units must be >= 1, was ${units}`);
  const endHour = startHour + units;
  const subjects = Array.from(new Set(bookings.map((b) => b.subject))).sort(compareStr);
  const who = bookings
    .map((b) => {
      const isTutTag = TUTORIAL_TAG_RE.test(b.subject);
      const suffix =
        b.kind === 'PRACTICAL'
          ? ' Lab'
          : b.kind === 'TUTORIAL' || isTutTag
            ? ' Tutorial'
            : '';
      const subject = isTutTag && suffix === ' Tutorial' ? b.subject.slice(0, -2) : b.subject;
      return b.batch !== null ? `${subject}${suffix} (${b.batch})` : `${subject}${suffix}`;
    })
    .join(' vs ');
  const label = `${dayShortName(dayOfWeek)} ${TimeGrid.rangeLabel(startHour, units)}: ${who}`;
  return {
    dayOfWeek,
    startHour,
    bookings,
    units,
    endHour,
    subjects,
    label,
  };
}

function partOf(booking: RoomBooking): Part {
  if (booking.kind === 'PRACTICAL') return 'LAB';
  if (booking.kind === 'TUTORIAL') return 'TUTORIAL';
  if (TUTORIAL_TAG_RE.test(booking.subject)) return 'TUTORIAL';
  return 'THEORY';
}

function kindOfPart(part: Part, booking: RoomBooking): SessionKindName {
  return part === 'TUTORIAL' ? 'TUTORIAL' : booking.kind;
}

function ownScheme(bySubject: ReadonlyMap<string, readonly RoomBooking[]>): string[] {
  const votes = new Map<string, { labels: string[]; count: number }>();
  for (const rows of bySubject.values()) {
    const labels = Array.from(
      new Set(rows.map((r) => r.batch).filter((b): b is string => b !== null)),
    ).sort(compareStr);
    if (labels.length === 0) continue;
    const key = labels.join('\u0000');
    const existing = votes.get(key);
    if (existing) existing.count++;
    else votes.set(key, { labels, count: 1 });
  }

  let best: { labels: string[]; count: number } | null = null;
  for (const entry of votes.values()) {
    if (best === null) {
      best = entry;
      continue;
    }
    if (entry.count !== best.count) {
      if (entry.count > best.count) best = entry;
      continue;
    }
    if (entry.labels.length !== best.labels.length) {
      if (entry.labels.length > best.labels.length) best = entry;
      continue;
    }
    // Descending joinToString() tie-break (matching Kotlin maxWithOrNull thenByDescending)
    if (compareStr(entry.labels.join(', '), best.labels.join(', ')) < 0) {
      best = entry;
    }
  }
  return best?.labels ?? [];
}

function attendedBy(
  rows: readonly RoomBooking[],
  batch: string | null,
  offered: readonly string[],
): readonly RoomBooking[] {
  if (batch === null) return rows;
  const labels = Array.from(
    new Set(rows.map((r) => r.batch).filter((b): b is string => b !== null)),
  );
  if (labels.length === 0) return rows;
  if (labels.includes(batch)) {
    return rows.filter((r) => r.batch === null || r.batch === batch);
  }
  if (labels.length > 1) return rows;
  if (offered.includes(labels[0]!)) {
    return rows.filter((r) => r.batch === null);
  }
  return rows;
}

function compareClashBookings(a: RoomBooking, b: RoomBooking): number {
  return (
    compareStr(a.subject, b.subject) ||
    compareStr(a.batch ?? '', b.batch ?? '') ||
    SessionKind.ordinal(a.kind) - SessionKind.ordinal(b.kind) ||
    compareStr(a.room ?? '', b.room ?? '') ||
    compareStr(a.faculty ?? '', b.faculty ?? '') ||
    a.startHour - b.startHour ||
    a.units - b.units ||
    compareStr(a.section, b.section)
  );
}

function bookingListEquals(a: readonly RoomBooking[], b: readonly RoomBooking[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!a[i]!.equals(b[i]!)) return false;
  }
  return true;
}

function clashesFromTagged(taggedBookings: readonly [string, RoomBooking][]): SeedClash[] {
  const bySlot = new Map<
    string,
    { day: DayOfWeek; hour: number; entries: [string, RoomBooking][] }
  >();

  for (const [base, booking] of taggedBookings) {
    for (const hour of booking.occupiedHours) {
      const key = `${booking.dayOfWeek}|${hour}`;
      const existing = bySlot.get(key);
      if (existing) existing.entries.push([base, booking]);
      else bySlot.set(key, { day: booking.dayOfWeek, hour, entries: [[base, booking]] });
    }
  }

  const hourly: SeedClash[] = [];
  for (const slot of bySlot.values()) {
    const distinctBases = new Set(slot.entries.map(([base]) => base));
    if (distinctBases.size <= 1) continue;
    // Deduplicate bookings by value
    const unique: RoomBooking[] = [];
    for (const [, booking] of slot.entries) {
      if (!unique.some((u) => u.equals(booking))) unique.push(booking);
    }
    unique.sort(compareClashBookings);
    hourly.push(makeClash(slot.day, slot.hour, unique, 1));
  }

  hourly.sort(
    (a, b) =>
      dayOfWeekValue(a.dayOfWeek) - dayOfWeekValue(b.dayOfWeek) || a.startHour - b.startHour,
  );

  const merged: SeedClash[] = [];
  for (const clash of hourly) {
    const prev = merged[merged.length - 1];
    if (
      prev !== undefined &&
      prev.dayOfWeek === clash.dayOfWeek &&
      prev.endHour === clash.startHour &&
      bookingListEquals(prev.bookings, clash.bookings)
    ) {
      merged[merged.length - 1] = makeClash(
        prev.dayOfWeek,
        prev.startHour,
        prev.bookings,
        prev.units + clash.units,
      );
    } else {
      merged.push(clash);
    }
  }
  return merged;
}

export const SectionSeeder = {
  STEM_EXCEPTIONS: new Set<string>(['ECA-A', 'ECA-B']) as ReadonlySet<string>,

  baseCode(
    subject: string,
    subjects: Glossary = Glossary.EMPTY,
    stemExceptions: ReadonlySet<string> = new Set(),
  ): string {
    const upper = subject.trim().toUpperCase();
    if (stemExceptions.has(upper) || subjects.exactNameOf(subject) !== null) {
      return subject;
    }
    const stripped = subject.replace(TAG_RE, '');
    return stripped.trim().length > 0 ? stripped : subject;
  },

  plan(
    bookings: Iterable<RoomBooking>,
    section: string,
    termStart: IsoDate,
    batch: string | null = null,
    subjects: Glossary = Glossary.EMPTY,
    defaultTarget: Percent = Percent.DEFAULT_TARGET,
    startFor: (courseCode: string) => IsoDate = () => termStart,
    stemExceptions: ReadonlySet<string> = new Set(),
    saturdayFrom?: IsoDate,
  ): SeedPlan {
    const mine = RoomAvailability.forSection(bookings, section);
    const bySubject = new Map<string, RoomBooking[]>();
    for (const b of mine) {
      const code = SectionSeeder.baseCode(b.subject, subjects, stemExceptions);
      const list = bySubject.get(code);
      if (list) list.push(b);
      else bySubject.set(code, [b]);
    }

    const scheme = ownScheme(bySubject);
    const primaryBatchSelected = batch !== null && scheme.includes(batch);
    const kept: RoomBooking[] = [];
    for (const rows of bySubject.values()) {
      kept.push(...attendedBy(rows, batch, scheme));
    }

    const byKey = new Map<string, { code: string; part: Part; rows: RoomBooking[] }>();
    for (const b of kept) {
      const code = SectionSeeder.baseCode(b.subject, subjects, stemExceptions);
      const part = partOf(b);
      const key = `${code}\u0000${part}`;
      const existing = byKey.get(key);
      if (existing) existing.rows.push(b);
      else byKey.set(key, { code, part, rows: [b] });
    }

    const proposals: SeedProposal[] = [];
    for (const { code, part, rows } of byKey.values()) {
      const suffix = PART_SUFFIX[part];
      const fullCode = code + suffix;
      const effectiveFrom = startFor(fullCode);
      const course = new Course({
        name: subjects.nameOf(code) + suffix,
        code: fullCode,
        targetPercent: defaultTarget,
      });

      const seenSlots = new Set<string>();
      const distinctRows: RoomBooking[] = [];
      for (const b of rows) {
        const slotKey = JSON.stringify([
          b.dayOfWeek,
          b.startHour,
          b.units,
          kindOfPart(part, b),
          b.batch,
        ]);
        if (!seenSlots.has(slotKey)) {
          seenSlots.add(slotKey);
          distinctRows.push(b);
        }
      }

      const patterns = distinctRows
        .sort(
          (a, b) =>
            dayOfWeekValue(a.dayOfWeek) - dayOfWeekValue(b.dayOfWeek) || a.startHour - b.startHour,
        )
        .map(
          (b) =>
            new SessionPattern({
              courseId: 0,
              dayOfWeek: b.dayOfWeek,
              startHour: b.startHour,
              units: b.units,
              kind: kindOfPart(part, b),
              room: b.room,
              effectiveFrom: b.dayOfWeek === 'SATURDAY' && saturdayFrom
                ? maxIsoDate(effectiveFrom, saturdayFrom) : effectiveFrom,
            }),
        );

      if (patterns.length === 0) continue;

      const batches = Array.from(
        new Set(rows.map((r) => r.batch).filter((b): b is string => b !== null)),
      ).sort(compareStr);

      proposals.push(
        makeProposal(
          course,
          patterns,
          batches,
          rows,
          code,
          !primaryBatchSelected && batches.length > 1,
        ),
      );
    }

    proposals.sort((a, b) => compareStr(a.course.code, b.course.code));
    const clashes = SectionSeeder.clashesFor(proposals);
    const unitsPerWeek = proposals.reduce((sum, p) => sum + p.unitsPerWeek, 0);
    const summaryParts = [
      `${proposals.length} course${proposals.length === 1 ? '' : 's'}`,
      `${unitsPerWeek} hour${unitsPerWeek === 1 ? '' : 's'} a week`,
      ...(clashes.length > 0 ? [`${clashes.length} to check`] : []),
    ];

    return {
      section,
      batch,
      proposals,
      clashes,
      batchOptions: scheme,
      isEmpty: proposals.length === 0,
      unitsPerWeek,
      needsBatchChoice: batch === null && scheme.length > 0,
      summary: summaryParts.join(', '),
    };
  },

  clashesFor(
    proposals: Iterable<SeedProposal>,
    existingBookings: Iterable<[string, RoomBooking]> = [],
  ): SeedClash[] {
    const tagged: [string, RoomBooking][] = [];
    for (const proposal of proposals) {
      const base = proposal.baseCode.trim().toUpperCase();
      for (const booking of proposal.sourceBookings) {
        tagged.push([base, booking]);
      }
    }
    for (const [base, booking] of existingBookings) {
      tagged.push([base.trim().toUpperCase(), booking]);
    }
    return clashesFromTagged(tagged);
  },

  batchesFor(
    bookings: Iterable<RoomBooking>,
    section: string,
    subjects: Glossary = Glossary.EMPTY,
    stemExceptions: ReadonlySet<string> = new Set(),
  ): string[] {
    const bySubject = new Map<string, RoomBooking[]>();
    for (const b of bookings) {
      if (b.section !== section) continue;
      const code = SectionSeeder.baseCode(b.subject, subjects, stemExceptions);
      const list = bySubject.get(code);
      if (list) list.push(b);
      else bySubject.set(code, [b]);
    }
    return ownScheme(bySubject);
  },
} as const;
