import {
  type CancellationReason,
  ClassSession,
  type IsoDate,
  type IsoInstant,
  type SessionKindName,
  TimeGrid,
  UnitMask,
} from '../model';

export interface RescheduleResult {
  readonly cancelledOriginal: ClassSession;
  readonly replacement: ClassSession;
}

function isOtherCancellation(session: ClassSession): boolean {
  return session.status === 'CANCELLED' && session.cancellationReason === 'OTHER';
}

function noteAfterLeavingState(session: ClassSession): string | null {
  return isOtherCancellation(session) ? null : session.note;
}

export const SessionOps = {
  setUnitAttended(
    session: ClassSession,
    unitIndex: number,
    attended: boolean,
    now: IsoInstant,
  ): ClassSession {
    if (unitIndex < 0 || unitIndex >= session.unitsPlanned) {
      throw new Error(`unit ${unitIndex} outside session of ${session.unitsPlanned} unit(s)`);
    }
    return session.copy({
      unitsMask: session.unitsMask.with(unitIndex, attended),
      lastEditedAt: now,
    });
  },

  toggleUnit(session: ClassSession, unitIndex: number, now: IsoInstant): ClassSession {
    return SessionOps.setUnitAttended(session, unitIndex, !session.isUnitAttended(unitIndex), now);
  },

  setFullyPresent(session: ClassSession, now: IsoInstant): ClassSession {
    return session.copy({
      unitsMask: UnitMask.allPresent(session.unitsPlanned),
      lastEditedAt: now,
    });
  },

  setFullyAbsent(session: ClassSession, now: IsoInstant): ClassSession {
    return session.copy({
      unitsMask: UnitMask.NONE,
      lastEditedAt: now,
    });
  },

  defaultNoteForCancel(session: ClassSession, reason: CancellationReason): string | null {
    return isOtherCancellation(session) && reason !== 'OTHER' ? null : session.note;
  },

  approve(session: ClassSession, now: IsoInstant): ClassSession {
    return session.copy({
      status: 'HELD',
      cancellationReason: null,
      approvedAt: session.approvedAt ?? now,
      lastEditedAt: now,
      note: noteAfterLeavingState(session),
    });
  },

  record(session: ClassSession, mask: UnitMask, now: IsoInstant): ClassSession {
    return session.copy({
      unitsMask: mask.clampedTo(session.unitsPlanned),
      status: 'HELD',
      cancellationReason: null,
      approvedAt: session.approvedAt ?? now,
      lastEditedAt: now,
      note: noteAfterLeavingState(session),
    });
  },

  markAbsent(session: ClassSession, now: IsoInstant): ClassSession {
    return SessionOps.record(session, UnitMask.NONE, now);
  },

  markPresent(session: ClassSession, now: IsoInstant): ClassSession {
    return SessionOps.record(session, UnitMask.allPresent(session.unitsPlanned), now);
  },

  cancel(
    session: ClassSession,
    reason: CancellationReason = 'FACULTY_CANCELLED',
    now: IsoInstant,
    note?: string | null,
  ): ClassSession {
    const resolvedNote =
      note !== undefined ? note : SessionOps.defaultNoteForCancel(session, reason);
    return session.copy({
      status: 'CANCELLED',
      cancellationReason: reason,
      unitsMask: UnitMask.NONE,
      approvedAt: session.approvedAt ?? now,
      lastEditedAt: now,
      note: resolvedNote,
    });
  },

  reopen(session: ClassSession, now: IsoInstant): ClassSession {
    return session.copy({
      status: 'SCHEDULED',
      cancellationReason: null,
      unitsMask: UnitMask.allPresent(session.unitsPlanned),
      approvedAt: null,
      lastEditedAt: now,
      movedToSessionId: null,
      note: noteAfterLeavingState(session),
    });
  },

  resize(session: ClassSession, unitsPlanned: number, now: IsoInstant): ClassSession {
    if (!TimeGrid.fits(session.startHour, unitsPlanned)) {
      throw new Error(`${session.startHour} +${unitsPlanned}h does not fit the teaching day`);
    }
    return session.copy({
      unitsPlanned,
      unitsMask: session.unitsMask.clampedTo(unitsPlanned),
      lastEditedAt: now,
    });
  },

  moveSlot(session: ClassSession, startHour: number, now: IsoInstant): ClassSession {
    if (!TimeGrid.fits(startHour, session.unitsPlanned)) {
      throw new Error(`${startHour} +${session.unitsPlanned}h does not fit the teaching day`);
    }
    return session.copy({ startHour, lastEditedAt: now });
  },

  reschedule(
    session: ClassSession,
    newDate: IsoDate,
    newStartHour: number,
    newUnits: number = session.unitsPlanned,
    now: IsoInstant,
    note: string | null = null,
  ): RescheduleResult {
    if (!TimeGrid.fits(newStartHour, newUnits)) {
      throw new Error(`${newStartHour} +${newUnits}h does not fit the teaching day`);
    }
    const cancelledOriginal = SessionOps.cancel(
      session,
      'RESCHEDULED',
      now,
      note ?? session.note,
    );
    const replacement = new ClassSession({
      courseId: session.courseId,
      patternId: null,
      date: newDate,
      startHour: newStartHour,
      unitsPlanned: newUnits,
      unitsMask: UnitMask.allPresent(newUnits),
      status: 'SCHEDULED',
      kind: session.kind,
      room: session.room,
      note,
      movedFromSessionId: session.id !== 0 ? session.id : null,
    });
    return { cancelledOriginal, replacement };
  },

  linkReplacement(cancelledOriginal: ClassSession, replacementId: number): ClassSession {
    return cancelledOriginal.copy({ movedToSessionId: replacementId });
  },

  adhoc(params: {
    courseId: number;
    date: IsoDate;
    startHour: number;
    unitsPlanned: number;
    kind?: SessionKindName;
    room?: string | null;
    note?: string | null;
  }): ClassSession {
    return new ClassSession({
      courseId: params.courseId,
      patternId: null,
      date: params.date,
      startHour: params.startHour,
      unitsPlanned: params.unitsPlanned,
      unitsMask: UnitMask.allPresent(params.unitsPlanned),
      status: 'SCHEDULED',
      kind: params.kind ?? 'LECTURE',
      room: params.room ?? null,
      note: params.note ?? null,
    });
  },

  approveAll(sessions: readonly ClassSession[], now: IsoInstant): ClassSession[] {
    return sessions.map((s) => (s.isAwaitingReview ? SessionOps.approve(s, now) : s));
  },

  markAllAbsent(sessions: readonly ClassSession[], now: IsoInstant): ClassSession[] {
    return sessions.map((s) => (s.isAwaitingReview ? SessionOps.markAbsent(s, now) : s));
  },

  cancelAll(
    sessions: readonly ClassSession[],
    reason: CancellationReason,
    now: IsoInstant,
  ): ClassSession[] {
    return sessions.map((s) => (s.isAwaitingReview ? SessionOps.cancel(s, reason, now) : s));
  },
} as const;
