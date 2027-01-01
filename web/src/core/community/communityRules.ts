import { TimeGrid } from '../model/timeGrid';
import {
  addDays,
  compareIsoDate,
  compareLocalDateTime,
  epochMsFromIstLocal,
  istDateFromEpochMs,
  istDateTimeFromEpochMs,
  type IsoDate,
  type LocalDateTimeParts,
} from '../model/date';
import {
  CommunityPollStatus,
  CommunityReportKind,
  isClassKind,
  isObservationStatusActive,
  isRoomKind,
  type CommunityObservation,
  type CommunityPoll,
  type ReportPayload,
} from './communityModels';

/**
 * Pure community rules mirroring `CommunityRules.kt` and `supabase/migrations/0003_rpcs.sql` +
 * `0007` + `0012` verbatim.
 */
export const CommunityRules = {
  CAMPUS_ZONE: 'Asia/Kolkata' as const,

  NOTE_MAX_CHARS: 280,
  ROOM_MAX_CHARS: 60,
  QUESTION_MIN_CHARS: 3,
  QUESTION_MAX_CHARS: 160,
  OPTION_LABEL_MAX_CHARS: 40,
  MIN_OPTIONS: 2,
  MAX_OPTIONS: 4,
  FRESH_UNDO_SECONDS: 30,

  campusToday(epochMs: number): IsoDate {
    return istDateFromEpochMs(epochMs);
  },

  campusDateTime(epochMs: number): LocalDateTimeParts {
    return istDateTimeFromEpochMs(epochMs);
  },

  reportValidationError(
    kind: CommunityReportKind,
    room: string | null,
    classDate: IsoDate | null,
    startHour: number | null,
    payload: ReportPayload,
    note: string | null,
  ): string | null {
    if (kind === CommunityReportKind.UNRECOGNIZED) {
      return 'unknown report kind';
    }

    if (startHour !== null && !TimeGrid.isValidStartHour(startHour)) {
      return `the hour must be between ${TimeGrid.FIRST_START_HOUR} and ${TimeGrid.LAST_START_HOUR}`;
    }
    const roomField = payload.newRoom ?? null;
    if (roomField !== null && roomField.length > CommunityRules.ROOM_MAX_CHARS) {
      return `new room must be at most ${CommunityRules.ROOM_MAX_CHARS} characters`;
    }
    if (
      kind === CommunityReportKind.CLASS_ROOM_CHANGED &&
      (roomField === null || roomField.trim().length === 0)
    ) {
      return 'a new room is required for a room change';
    }

    const hourField = payload.newStartHour ?? null;
    if (hourField !== null && !TimeGrid.isValidStartHour(hourField)) {
      return `new start hour must be between ${TimeGrid.FIRST_START_HOUR} and ${TimeGrid.LAST_START_HOUR}`;
    }
    if (kind === CommunityReportKind.CLASS_TIME_CHANGED && hourField === null) {
      return 'a new start hour is required for a time change';
    }

    if (isRoomKind(kind) && (room === null || room.trim().length === 0)) {
      return 'a room is required for room observations';
    }
    if (isClassKind(kind) && (classDate === null || startHour === null)) {
      return 'a class date and hour are required for class observations';
    }

    if (room !== null && room.length > CommunityRules.ROOM_MAX_CHARS) {
      return `room must be at most ${CommunityRules.ROOM_MAX_CHARS} characters`;
    }
    if (note !== null && note.length > CommunityRules.NOTE_MAX_CHARS) {
      return `note must be at most ${CommunityRules.NOTE_MAX_CHARS} characters`;
    }
    return null;
  },

  pollValidationError(
    question: string | null,
    options: readonly string[] | null,
  ): string | null {
    if (
      question === null ||
      question.length < CommunityRules.QUESTION_MIN_CHARS ||
      question.length > CommunityRules.QUESTION_MAX_CHARS
    ) {
      return `question must be ${CommunityRules.QUESTION_MIN_CHARS}-${CommunityRules.QUESTION_MAX_CHARS} characters`;
    }
    if (
      options === null ||
      options.length < CommunityRules.MIN_OPTIONS ||
      options.length > CommunityRules.MAX_OPTIONS
    ) {
      return `a poll needs ${CommunityRules.MIN_OPTIONS}-${CommunityRules.MAX_OPTIONS} options`;
    }
    if (options.some((o) => o.length === 0 || o.length > CommunityRules.OPTION_LABEL_MAX_CHARS)) {
      return `options must be 1-${CommunityRules.OPTION_LABEL_MAX_CHARS} characters`;
    }
    if (new Set(options).size !== options.length) {
      return 'options must be distinct';
    }
    return null;
  },

  isPollDateInRange(today: IsoDate, classDate: IsoDate): boolean {
    return (
      compareIsoDate(classDate, addDays(today, -1)) >= 0 &&
      compareIsoDate(classDate, addDays(today, 1)) <= 0
    );
  },

  isReportDateInRange(today: IsoDate, classDate: IsoDate): boolean {
    return CommunityRules.isPollDateInRange(today, classDate);
  },

  futureClaimValidationError(
    kind: CommunityReportKind,
    room: string | null,
    today: IsoDate,
    now: LocalDateTimeParts,
    targetStartHour: number | null,
  ): string | null {
    if (!isRoomKind(kind)) {
      return 'claims are about rooms';
    }
    if (room === null || room.trim().length === 0) {
      return 'a room is required for a claim';
    }
    if (targetStartHour === null) {
      return 'pick the hour the claim is about';
    }
    if (!TimeGrid.isValidStartHour(targetStartHour)) {
      return `the hour must be between ${TimeGrid.FIRST_START_HOUR} and ${TimeGrid.LAST_START_HOUR}`;
    }
    const targetTime: LocalDateTimeParts = { date: today, hour: targetStartHour, minute: 0, second: 0 };
    if (compareLocalDateTime(now, targetTime) >= 0) {
      return 'that hour has already started. Report what you see instead';
    }
    return null;
  },

  claimExpiresAt(eventDate: IsoDate, targetStartHour: number): number {
    return epochMsFromIstLocal(eventDate, targetStartHour + 1, 30);
  },

  undoDeadline(createdAtMs: number, serverNowMs: number | null): number | null {
    if (serverNowMs === null) return null;
    const clampedCreated = createdAtMs > serverNowMs ? serverNowMs : createdAtMs;
    return clampedCreated + CommunityRules.FRESH_UNDO_SECONDS * 1000;
  },

  reportExpiresAt(nowMs: number, classDate: IsoDate | null): number {
    if (classDate !== null) {
      return epochMsFromIstLocal(classDate, 20, 0);
    }
    return nowMs + 3 * 3600 * 1000;
  },

  pollClosesAt(nowMs: number, classDate: IsoDate | null): number {
    const slotEnd =
      classDate !== null ? epochMsFromIstLocal(classDate, 18, 30) : nowMs + 3 * 3600 * 1000;
    const capped = Math.min(slotEnd, nowMs + 24 * 3600 * 1000);
    return capped <= nowMs ? nowMs + 30 * 60 * 1000 : capped;
  },

  isObservationVisible(observation: CommunityObservation, nowMs: number): boolean {
    return isObservationStatusActive(observation.status) && observation.expiresAtMs > nowMs;
  },

  isPollOpen(poll: CommunityPoll, nowMs: number): boolean {
    return poll.status === CommunityPollStatus.OPEN && poll.closesAtMs > nowMs;
  },

  dedupKey(
    reporterId: string,
    kind: CommunityReportKind,
    room: string | null,
    classDate: IsoDate | null,
    startHour: number | null,
    payload: ReportPayload,
    atHourStartIso: string,
    targetStartHour: number | null = null,
  ): readonly string[] {
    return [
      reporterId,
      kind,
      room ?? '',
      classDate ?? '',
      String(startHour ?? -1),
      payload.newRoom ?? '',
      String(targetStartHour ?? -1),
      atHourStartIso,
    ];
  },
} as const;
