import type { SessionKindName } from './course';
import {
  type IsoDate,
  type IsoInstant,
  type LocalDateTimeParts,
  compareIsoDate,
  requireIsoDate,
} from './date';
import { Percent } from './percent';
import { TimeGrid } from './timeGrid';
import { UnitMask } from './unitMask';

export type SessionOrigin = 'GENERATED' | 'ADHOC';
export type SessionStatus = 'SCHEDULED' | 'HELD' | 'CANCELLED';
export type CancellationReason = 'FACULTY_CANCELLED' | 'HOLIDAY' | 'RESCHEDULED' | 'OTHER';

export const SESSION_STATUSES: readonly SessionStatus[] = [
  'SCHEDULED',
  'HELD',
  'CANCELLED',
] as const;

export const CANCELLATION_REASONS: readonly CancellationReason[] = [
  'FACULTY_CANCELLED',
  'HOLIDAY',
  'RESCHEDULED',
  'OTHER',
] as const;

export interface ClassSessionInit {
  id?: number;
  courseId: number;
  patternId?: number | null;
  date: IsoDate;
  startHour: number;
  unitsPlanned: number;
  unitsMask?: UnitMask;
  status?: SessionStatus;
  cancellationReason?: CancellationReason | null;
  kind?: SessionKindName;
  room?: string | null;
  note?: string | null;
  approvedAt?: IsoInstant | null;
  lastEditedAt?: IsoInstant | null;
  movedToSessionId?: number | null;
  movedFromSessionId?: number | null;
}

export class ClassSession {
  readonly id: number;
  readonly courseId: number;
  readonly patternId: number | null;
  readonly date: IsoDate;
  readonly startHour: number;
  readonly unitsPlanned: number;
  readonly unitsMask: UnitMask;
  readonly status: SessionStatus;
  readonly cancellationReason: CancellationReason | null;
  readonly kind: SessionKindName;
  readonly room: string | null;
  readonly note: string | null;
  readonly approvedAt: IsoInstant | null;
  readonly lastEditedAt: IsoInstant | null;
  readonly movedToSessionId: number | null;
  readonly movedFromSessionId: number | null;

  constructor(init: ClassSessionInit) {
    if (!TimeGrid.fits(init.startHour, init.unitsPlanned)) {
      throw new Error(
        `session ${init.startHour} +${init.unitsPlanned}h does not fit the teaching day`,
      );
    }
    if (init.unitsPlanned > UnitMask.MAX_UNITS) {
      throw new Error(`unitsPlanned must be <= ${UnitMask.MAX_UNITS}`);
    }
    const status = init.status ?? 'SCHEDULED';
    const cancellationReason = init.cancellationReason ?? null;
    if (status !== 'CANCELLED' && cancellationReason !== null) {
      throw new Error('cancellationReason is only meaningful on a CANCELLED session');
    }

    this.id = init.id ?? 0;
    this.courseId = init.courseId;
    this.patternId = init.patternId ?? null;
    this.date = requireIsoDate(init.date);
    this.startHour = init.startHour;
    this.unitsPlanned = init.unitsPlanned;
    this.unitsMask = init.unitsMask ?? UnitMask.NONE;
    this.status = status;
    this.cancellationReason = cancellationReason;
    this.kind = init.kind ?? 'LECTURE';
    this.room = init.room ?? null;
    this.note = init.note ?? null;
    this.approvedAt = init.approvedAt ?? null;
    this.lastEditedAt = init.lastEditedAt ?? null;
    this.movedToSessionId = init.movedToSessionId ?? null;
    this.movedFromSessionId = init.movedFromSessionId ?? null;
  }

  get origin(): SessionOrigin {
    return this.patternId === null ? 'ADHOC' : 'GENERATED';
  }

  get endHour(): number {
    return this.startHour + this.unitsPlanned;
  }

  get slotLabel(): string {
    return TimeGrid.rangeLabel(this.startHour, this.unitsPlanned);
  }

  get unitsAttended(): number {
    return this.unitsMask.countAttended(this.unitsPlanned);
  }

  get unitsMissed(): number {
    return this.unitsPlanned - this.unitsAttended;
  }

  get countsTowardAttendance(): boolean {
    return this.status === 'HELD';
  }

  get isCancelled(): boolean {
    return this.status === 'CANCELLED';
  }

  get isAwaitingReview(): boolean {
    return this.status === 'SCHEDULED';
  }

  isReviewableOn(today: IsoDate): boolean {
    return this.isAwaitingReview && compareIsoDate(this.date, today) <= 0;
  }

  isBacklogEligibleOn(now: LocalDateTimeParts): boolean {
    if (!this.isAwaitingReview) return false;
    const cmp = compareIsoDate(this.date, now.date);
    if (cmp < 0) return true;
    if (cmp > 0) return false;
    return this.endHour <= now.hour;
  }

  get wasRescheduledAway(): boolean {
    return this.status === 'CANCELLED' && this.cancellationReason === 'RESCHEDULED';
  }

  get sessionPercent(): Percent | null {
    return this.countsTowardAttendance
      ? Percent.ofRatio(this.unitsAttended, this.unitsPlanned)
      : null;
  }

  isUnitAttended(unitIndex: number): boolean {
    return unitIndex < this.unitsPlanned && this.unitsMask.isAttended(unitIndex);
  }

  get unitLabels(): string[] {
    const labels: string[] = [];
    for (let i = 0; i < this.unitsPlanned; i++) {
      labels.push(TimeGrid.unitLabel(this.startHour, i));
    }
    return labels;
  }

  copy(overrides: Partial<ClassSessionInit>): ClassSession {
    return new ClassSession({
      id: overrides.id ?? this.id,
      courseId: overrides.courseId ?? this.courseId,
      patternId: overrides.patternId !== undefined ? overrides.patternId : this.patternId,
      date: overrides.date ?? this.date,
      startHour: overrides.startHour ?? this.startHour,
      unitsPlanned: overrides.unitsPlanned ?? this.unitsPlanned,
      unitsMask: overrides.unitsMask ?? this.unitsMask,
      status: overrides.status ?? this.status,
      cancellationReason:
        overrides.cancellationReason !== undefined
          ? overrides.cancellationReason
          : this.cancellationReason,
      kind: overrides.kind ?? this.kind,
      room: overrides.room !== undefined ? overrides.room : this.room,
      note: overrides.note !== undefined ? overrides.note : this.note,
      approvedAt: overrides.approvedAt !== undefined ? overrides.approvedAt : this.approvedAt,
      lastEditedAt: overrides.lastEditedAt !== undefined ? overrides.lastEditedAt : this.lastEditedAt,
      movedToSessionId:
        overrides.movedToSessionId !== undefined
          ? overrides.movedToSessionId
          : this.movedToSessionId,
      movedFromSessionId:
        overrides.movedFromSessionId !== undefined
          ? overrides.movedFromSessionId
          : this.movedFromSessionId,
    });
  }
}
