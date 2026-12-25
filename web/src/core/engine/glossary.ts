import {
  type DayOfWeek,
  RoomBooking,
  SessionKind,
  type SessionKindName,
  TimeGrid,
  dayOfWeekValue,
  dayShortName,
} from '../model';

function compareStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareNullableStr(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  return compareStr(a, b);
}

function escapeCsvField(value: string): string {
  return value.includes(',') || value.includes('"')
    ? `"${value.replaceAll('"', '""')}"`
    : value;
}

export function splitCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let quoted = false;
  let i = 0;
  while (i < line.length) {
    const ch = line[i]!;
    if (quoted && ch === '"' && line[i + 1] === '"') {
      current += '"';
      i += 2;
      continue;
    }
    if (ch === '"') {
      quoted = !quoted;
    } else if (ch === ',' && !quoted) {
      fields.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
    i++;
  }
  fields.push(current.trim());
  return fields;
}

export class Glossary {
  static readonly EMPTY = new Glossary(new Map());
  static readonly HEADER = 'code,name';

  readonly entries: ReadonlyMap<string, string>;

  constructor(entries: ReadonlyMap<string, string> | Record<string, string>) {
    if (entries instanceof Map) {
      this.entries = new Map(entries);
    } else {
      const map = new Map<string, string>();
      for (const [k, v] of Object.entries(entries)) {
        map.set(k, v);
      }
      this.entries = map;
    }
  }

  get size(): number {
    return this.entries.size;
  }

  get isEmpty(): boolean {
    return this.entries.size === 0;
  }

  get(code: string | null | undefined): string | null {
    const key = (code ?? '').trim().toUpperCase();
    if (key.length === 0) return null;
    const exact = this.entries.get(key);
    if (exact !== undefined) return exact;
    const lastDash = key.lastIndexOf('-');
    if (lastDash <= 0) return null;
    const prefix = key.slice(0, lastDash);
    return this.entries.get(prefix) ?? null;
  }

  nameOf(code: string | null | undefined): string {
    return this.get(code) ?? (code ?? '').trim();
  }

  exactNameOf(code: string | null | undefined): string | null {
    const key = (code ?? '').trim().toUpperCase();
    if (key.length === 0) return null;
    return this.entries.get(key) ?? null;
  }

  namesOf(codes: string | null | undefined): string[] {
    if (!codes) return [];
    return codes
      .split(/[/&]/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
      .map((c) => this.nameOf(c));
  }

  label(codes: string | null | undefined): string {
    return this.namesOf(codes).join(' & ');
  }

  static parse(text: string): Glossary {
    const entries = new Map<string, string>();
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (line.length === 0 || line.startsWith('#')) continue;
      const fields = splitCsvLine(line);
      if (fields.length < 2) continue;
      const code = fields[0]!.trim().toUpperCase();
      const name = fields[1]!.trim();
      if (code.length === 0 || name.length === 0 || code === 'CODE') continue;
      if (!entries.has(code)) entries.set(code, name);
    }
    return new Glossary(entries);
  }

  static write(entries: ReadonlyMap<string, string>, note?: string | null): string {
    let out = '';
    if (note) {
      for (const line of note.split(/\r?\n/)) {
        out += `# ${line}\n`;
      }
    }
    out += `# ${Glossary.HEADER}\n`;
    const sorted = Array.from(entries.entries()).sort(([a], [b]) => compareStr(a, b));
    for (const [code, name] of sorted) {
      out += `${escapeCsvField(code)},${escapeCsvField(name)}\n`;
    }
    return out;
  }
}

export interface ImportProblem {
  readonly line: number;
  readonly text: string;
  readonly reason: string;
}

export interface ImportResult {
  readonly bookings: readonly RoomBooking[];
  readonly problems: readonly ImportProblem[];
  readonly isClean: boolean;
}

function isSameClass(a: RoomBooking, b: RoomBooking): boolean {
  return (
    a.dayOfWeek === b.dayOfWeek &&
    a.room === b.room &&
    a.subject === b.subject &&
    a.section === b.section &&
    a.faculty === b.faculty &&
    a.kind === b.kind &&
    a.batch === b.batch
  );
}

export const TimetableCsv = {
  HEADER: 'day,start,units,room,subject,section,faculty,kind,batch',
  splitCsv: splitCsvLine,

  parseDay(raw: string): DayOfWeek | null {
    switch (raw.trim().toLowerCase()) {
      case 'mon':
      case 'monday':
      case 'm':
        return 'MONDAY';
      case 'tue':
      case 'tues':
      case 'tuesday':
      case 't':
        return 'TUESDAY';
      case 'wed':
      case 'weds':
      case 'wednesday':
      case 'w':
        return 'WEDNESDAY';
      case 'thu':
      case 'thur':
      case 'thurs':
      case 'thursday':
      case 'th':
        return 'THURSDAY';
      case 'fri':
      case 'friday':
      case 'f':
        return 'FRIDAY';
      case 'sat':
      case 'saturday':
      case 's':
        return 'SATURDAY';
      case 'sun':
      case 'sunday':
        return 'SUNDAY';
      default:
        return null;
    }
  },

  parseHour(raw: string): number | null {
    const text = raw.trim().toLowerCase().replaceAll(' ', '');
    if (text.length === 0) return null;
    const pm = text.endsWith('pm');
    const am = text.endsWith('am');
    const stripped = pm ? text.slice(0, -2) : am ? text.slice(0, -2) : text;
    const digits = stripped.split(':')[0] ?? '';
    if (!/^\d+$/.test(digits)) return null;
    const hour = Number(digits);
    let hour24: number;
    if (pm && hour >= 1 && hour <= 11) hour24 = hour + 12;
    else if (am && hour === 12) hour24 = 0;
    else if (am || pm) hour24 = hour;
    else if (hour >= 1 && hour <= 8) hour24 = hour + 12;
    else hour24 = hour;
    return TimeGrid.isValidStartHour(hour24) ? hour24 : null;
  },

  parseKind(raw: string | undefined | null): SessionKindName | null {
    const norm = (raw ?? '').trim().toLowerCase();
    switch (norm) {
      case '':
      case 'l':
      case 'lec':
      case 'lecture':
        return 'LECTURE';
      case 'p':
      case 'prac':
      case 'practical':
      case 'lab':
        return 'PRACTICAL';
      case 't':
      case 'tut':
      case 'tutorial':
        return 'TUTORIAL';
      default:
        return null;
    }
  },

  mergeAdjacent(bookings: Iterable<RoomBooking>): RoomBooking[] {
    const ordered = Array.from(bookings).sort(
      (a, b) =>
        dayOfWeekValue(a.dayOfWeek) - dayOfWeekValue(b.dayOfWeek) ||
        compareNullableStr(a.room, b.room) ||
        compareStr(a.section, b.section) ||
        compareStr(a.subject, b.subject) ||
        compareNullableStr(a.faculty, b.faculty) ||
        SessionKind.ordinal(a.kind) - SessionKind.ordinal(b.kind) ||
        compareNullableStr(a.batch, b.batch) ||
        a.startHour - b.startHour,
    );

    const merged: RoomBooking[] = [];
    for (const booking of ordered) {
      const prev = merged[merged.length - 1];
      if (prev !== undefined && isSameClass(prev, booking) && prev.endHour === booking.startHour) {
        merged[merged.length - 1] = prev.copy({ units: prev.units + booking.units });
      } else {
        merged.push(booking);
      }
    }

    return merged.sort(
      (a, b) =>
        dayOfWeekValue(a.dayOfWeek) - dayOfWeekValue(b.dayOfWeek) ||
        a.startHour - b.startHour ||
        compareNullableStr(a.room, b.room) ||
        compareStr(a.section, b.section),
    );
  },

  parse(text: string): ImportResult {
    const bookings: RoomBooking[] = [];
    const problems: ImportProblem[] = [];
    const lines = text.split(/\r?\n/);

    lines.forEach((raw, index) => {
      const line = index + 1;
      const trimmed = raw.trim();
      if (trimmed.length === 0 || trimmed.startsWith('#')) return;
      const fields = splitCsvLine(trimmed);
      const first = (fields[0] ?? '').trim().toLowerCase();
      if (first === 'day' || first === 'dayofweek') return;

      if (fields.length < 6) {
        problems.push({
          line,
          text: trimmed,
          reason: `expected at least 6 fields (day,start,units,room,subject,section) but found ${fields.length}`,
        });
        return;
      }

      const day = TimetableCsv.parseDay(fields[0]!);
      if (day === null) {
        problems.push({ line, text: trimmed, reason: `unknown day '${fields[0]}'` });
        return;
      }
      const startHour = TimetableCsv.parseHour(fields[1]!);
      if (startHour === null) {
        problems.push({ line, text: trimmed, reason: `cannot read start time '${fields[1]}'` });
        return;
      }
      const unitsStr = fields[2]!.trim() || '1';
      const units = /^\d+$/.test(unitsStr) ? Number(unitsStr) : NaN;
      if (!Number.isInteger(units) || units < 1) {
        problems.push({
          line,
          text: trimmed,
          reason: `length '${fields[2]}' is not a whole number of hours`,
        });
        return;
      }
      if (!TimeGrid.fits(startHour, units)) {
        problems.push({
          line,
          text: trimmed,
          reason: `${TimeGrid.slotLabel(startHour)} + ${units}h runs past the end of the teaching day`,
        });
        return;
      }
      const roomRaw = fields[3]!.trim();
      const room = roomRaw.length > 0 ? roomRaw : null;
      const subject = fields[4]!.trim();
      if (subject.length === 0) {
        problems.push({ line, text: trimmed, reason: 'no subject named' });
        return;
      }
      const kind = TimetableCsv.parseKind(fields[7]);
      if (kind === null) {
        problems.push({ line, text: trimmed, reason: `unknown class kind '${fields[7]}'` });
        return;
      }
      const facultyRaw = (fields[6] ?? '').trim();
      const batchRaw = (fields[8] ?? '').trim();

      bookings.push(
        new RoomBooking({
          dayOfWeek: day,
          startHour,
          units,
          room,
          subject,
          section: fields[5]!.trim(),
          faculty: facultyRaw.length > 0 ? facultyRaw : null,
          kind,
          batch: batchRaw.length > 0 ? batchRaw : null,
        }),
      );
    });

    return { bookings, problems, isClean: problems.length === 0 };
  },

  write(bookings: Iterable<RoomBooking>): string {
    const sorted = Array.from(bookings).sort(
      (a, b) =>
        dayOfWeekValue(a.dayOfWeek) - dayOfWeekValue(b.dayOfWeek) ||
        a.startHour - b.startHour ||
        compareNullableStr(a.room, b.room) ||
        compareStr(a.section, b.section),
    );
    let out = `# ${TimetableCsv.HEADER}\n`;
    for (const b of sorted) {
      const kindCode = b.kind === 'PRACTICAL' ? 'P' : b.kind === 'TUTORIAL' ? 'T' : 'L';
      out += [
        dayShortName(b.dayOfWeek),
        String(b.startHour),
        String(b.units),
        escapeCsvField(b.room ?? ''),
        escapeCsvField(b.subject),
        escapeCsvField(b.section),
        escapeCsvField(b.faculty ?? ''),
        kindCode,
        escapeCsvField(b.batch ?? ''),
      ].join(',') + '\n';
    }
    return out;
  },
} as const;
