import type { SessionKindName } from './course';
import { type DayOfWeek, type IsoDate, compareIsoDate, requireIsoDate } from './date';
import { TimeGrid } from './timeGrid';
import { UnitMask } from './unitMask';

export interface SessionPatternInit {
  id?: number;
  courseId: number;
  dayOfWeek: DayOfWeek;
  startHour: number;
  units: number;
  kind?: SessionKindName;
  room?: string | null;
  effectiveFrom: IsoDate;
  effectiveTo?: IsoDate | null;
}

export class SessionPattern {
  readonly id: number;
  readonly courseId: number;
  readonly dayOfWeek: DayOfWeek;
  readonly startHour: number;
  readonly units: number;
  readonly kind: SessionKindName;
  readonly room: string | null;
  readonly effectiveFrom: IsoDate;
  readonly effectiveTo: IsoDate | null;

  constructor(init: SessionPatternInit) {
    if (!TimeGrid.fits(init.startHour, init.units)) {
      throw new Error(
        `session ${init.startHour} +${init.units}h does not fit the ${TimeGrid.FIRST_START_HOUR}-${TimeGrid.LAST_END_HOUR} teaching day`,
      );
    }
    if (init.units > UnitMask.MAX_UNITS) {
      throw new Error(`units must be <= ${UnitMask.MAX_UNITS}`);
    }
    const effectiveFrom = requireIsoDate(init.effectiveFrom);
    const effectiveTo = init.effectiveTo ? requireIsoDate(init.effectiveTo) : null;
    if (effectiveTo !== null && compareIsoDate(effectiveTo, effectiveFrom) < 0) {
      throw new Error(`effectiveTo ${effectiveTo} precedes effectiveFrom ${effectiveFrom}`);
    }

    this.id = init.id ?? 0;
    this.courseId = init.courseId;
    this.dayOfWeek = init.dayOfWeek;
    this.startHour = init.startHour;
    this.units = init.units;
    this.kind = init.kind ?? 'LECTURE';
    this.room = init.room ?? null;
    this.effectiveFrom = effectiveFrom;
    this.effectiveTo = effectiveTo;
  }

  get endHour(): number {
    return this.startHour + this.units;
  }

  get slotLabel(): string {
    return TimeGrid.rangeLabel(this.startHour, this.units);
  }

  get isOpenEnded(): boolean {
    return this.effectiveTo === null;
  }

  isEffectiveOn(date: IsoDate): boolean {
    return (
      compareIsoDate(date, this.effectiveFrom) >= 0 &&
      (this.effectiveTo === null || compareIsoDate(date, this.effectiveTo) <= 0)
    );
  }

  retiredAfter(lastDate: IsoDate): SessionPattern {
    return this.copy({ effectiveTo: lastDate });
  }

  overlaps(other: SessionPattern): boolean {
    if (this.dayOfWeek !== other.dayOfWeek) return false;
    const datesOverlap =
      (this.effectiveTo === null || compareIsoDate(this.effectiveTo, other.effectiveFrom) >= 0) &&
      (other.effectiveTo === null || compareIsoDate(other.effectiveTo, this.effectiveFrom) >= 0);
    if (!datesOverlap) return false;
    return this.startHour < other.endHour && other.startHour < this.endHour;
  }

  copy(overrides: Partial<SessionPatternInit>): SessionPattern {
    return new SessionPattern({
      id: overrides.id ?? this.id,
      courseId: overrides.courseId ?? this.courseId,
      dayOfWeek: overrides.dayOfWeek ?? this.dayOfWeek,
      startHour: overrides.startHour ?? this.startHour,
      units: overrides.units ?? this.units,
      kind: overrides.kind ?? this.kind,
      room: overrides.room !== undefined ? overrides.room : this.room,
      effectiveFrom: overrides.effectiveFrom ?? this.effectiveFrom,
      effectiveTo: overrides.effectiveTo !== undefined ? overrides.effectiveTo : this.effectiveTo,
    });
  }
}
