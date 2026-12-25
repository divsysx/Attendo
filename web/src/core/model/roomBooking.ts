import { SessionKind, type SessionKindName } from './course';
import type { DayOfWeek } from './date';
import { TimeGrid } from './timeGrid';

export interface RoomBookingInit {
  dayOfWeek: DayOfWeek;
  startHour: number;
  units: number;
  room: string | null;
  subject: string;
  section: string;
  faculty?: string | null;
  kind?: SessionKindName;
  batch?: string | null;
}

export class RoomBooking {
  readonly dayOfWeek: DayOfWeek;
  readonly startHour: number;
  readonly units: number;
  readonly room: string | null;
  readonly subject: string;
  readonly section: string;
  readonly faculty: string | null;
  readonly kind: SessionKindName;
  readonly batch: string | null;

  constructor(init: RoomBookingInit) {
    if (!TimeGrid.fits(init.startHour, init.units)) {
      throw new Error(`booking ${init.startHour} +${init.units}h does not fit the teaching day`);
    }
    if (init.room !== null && init.room.trim().length === 0) {
      throw new Error('a room must be named or absent, not blank');
    }
    if (init.subject.trim().length === 0) {
      throw new Error('a booking must name a subject');
    }

    this.dayOfWeek = init.dayOfWeek;
    this.startHour = init.startHour;
    this.units = init.units;
    this.room = init.room;
    this.subject = init.subject;
    this.section = init.section;
    this.faculty = init.faculty ?? null;
    this.kind = init.kind ?? 'LECTURE';
    this.batch = init.batch ?? null;
  }

  get occupiesARoom(): boolean {
    return this.room !== null;
  }

  get endHour(): number {
    return this.startHour + this.units;
  }

  get slotLabel(): string {
    return TimeGrid.rangeLabel(this.startHour, this.units);
  }

  get occupiedHours(): number[] {
    const hours: number[] = [];
    for (let h = this.startHour; h < this.endHour; h++) {
      hours.push(h);
    }
    return hours;
  }

  occupiesHour(hour: number): boolean {
    return hour >= this.startHour && hour < this.endHour;
  }

  overlaps(startHour: number, units: number): boolean {
    return this.startHour < startHour + units && startHour < this.endHour;
  }

  get label(): string {
    const tag = SessionKind.timetableTag(this.kind);
    return this.batch !== null ? `${this.subject}${tag} — ${this.batch}` : `${this.subject}${tag}`;
  }

  get subtitle(): string {
    return this.faculty !== null ? `${this.section} · ${this.faculty}` : this.section;
  }

  equals(other: RoomBooking): boolean {
    return (
      this.dayOfWeek === other.dayOfWeek &&
      this.startHour === other.startHour &&
      this.units === other.units &&
      this.room === other.room &&
      this.subject === other.subject &&
      this.section === other.section &&
      this.faculty === other.faculty &&
      this.kind === other.kind &&
      this.batch === other.batch
    );
  }

  copy(overrides: Partial<RoomBookingInit>): RoomBooking {
    return new RoomBooking({
      dayOfWeek: overrides.dayOfWeek ?? this.dayOfWeek,
      startHour: overrides.startHour ?? this.startHour,
      units: overrides.units ?? this.units,
      room: overrides.room !== undefined ? overrides.room : this.room,
      subject: overrides.subject ?? this.subject,
      section: overrides.section ?? this.section,
      faculty: overrides.faculty !== undefined ? overrides.faculty : this.faculty,
      kind: overrides.kind ?? this.kind,
      batch: overrides.batch !== undefined ? overrides.batch : this.batch,
    });
  }
}
