import { TimeGrid } from '../model/timeGrid';
import { parseIsoDate, type IsoDate } from '../model/date';

export const CommunityReportKind = {
  ROOM_OCCUPIED_DESPITE_FREE: 'room_occupied_despite_free',
  ROOM_FREE_DESPITE_BUSY: 'room_free_despite_busy',
  CLASS_MOVED_HERE: 'class_moved_here',
  EXTRA_CLASS_IN_ROOM: 'extra_class_in_room',
  ROOM_OTHER: 'room_other',

  CLASS_MOVED: 'class_moved',
  EXTRA_CLASS: 'extra_class',
  CLASS_CANCELLED: 'class_cancelled',
  CLASS_ROOM_CHANGED: 'class_room_changed',
  CLASS_TIME_CHANGED: 'class_time_changed',
  CLASS_MISSING_FROM_TIMETABLE: 'class_missing_from_timetable',
  CLASS_OTHER: 'class_other',

  UNRECOGNIZED: '',
} as const;
export type CommunityReportKind =
  (typeof CommunityReportKind)[keyof typeof CommunityReportKind];

const ROOM_KINDS = new Set<CommunityReportKind>([
  CommunityReportKind.ROOM_OCCUPIED_DESPITE_FREE,
  CommunityReportKind.ROOM_FREE_DESPITE_BUSY,
  CommunityReportKind.CLASS_MOVED_HERE,
  CommunityReportKind.EXTRA_CLASS_IN_ROOM,
  CommunityReportKind.ROOM_OTHER,
]);

const CLASS_KINDS = new Set<CommunityReportKind>([
  CommunityReportKind.CLASS_MOVED,
  CommunityReportKind.EXTRA_CLASS,
  CommunityReportKind.CLASS_CANCELLED,
  CommunityReportKind.CLASS_ROOM_CHANGED,
  CommunityReportKind.CLASS_TIME_CHANGED,
  CommunityReportKind.CLASS_MISSING_FROM_TIMETABLE,
  CommunityReportKind.CLASS_OTHER,
]);

const ALL_REPORT_KINDS = new Set<string>(Object.values(CommunityReportKind));

export function reportKindFromWire(name: string): CommunityReportKind {
  return name !== '' && ALL_REPORT_KINDS.has(name)
    ? (name as CommunityReportKind)
    : CommunityReportKind.UNRECOGNIZED;
}

export function isRoomKind(kind: CommunityReportKind): boolean {
  return ROOM_KINDS.has(kind);
}

export function isClassKind(kind: CommunityReportKind): boolean {
  return CLASS_KINDS.has(kind);
}

export const CommunityObservationType = {
  PRESENT: 'present',
  HISTORICAL: 'historical',
  FUTURE: 'future',
  UNRECOGNIZED: '',
} as const;
export type CommunityObservationType =
  (typeof CommunityObservationType)[keyof typeof CommunityObservationType];

export function observationTypeFromWire(name: string | null | undefined): CommunityObservationType {
  if (name === 'present') return CommunityObservationType.PRESENT;
  if (name === 'historical') return CommunityObservationType.HISTORICAL;
  if (name === 'future') return CommunityObservationType.FUTURE;
  return CommunityObservationType.PRESENT;
}

export const CommunityObservationStatus = {
  REPORTED: 'reported',
  CORROBORATED: 'corroborated',
  CONFIRMED: 'confirmed',
  DISPUTED: 'disputed',
  REJECTED: 'rejected',
  EXPIRED: 'expired',
  WITHDRAWN: 'withdrawn',
  UNRECOGNIZED: '',
} as const;
export type CommunityObservationStatus =
  (typeof CommunityObservationStatus)[keyof typeof CommunityObservationStatus];

const ALL_OBS_STATUSES = new Set<string>(Object.values(CommunityObservationStatus));

export function observationStatusFromWire(name: string): CommunityObservationStatus {
  return name !== '' && ALL_OBS_STATUSES.has(name)
    ? (name as CommunityObservationStatus)
    : CommunityObservationStatus.UNRECOGNIZED;
}

export function isObservationStatusActive(status: CommunityObservationStatus): boolean {
  return (
    status === CommunityObservationStatus.REPORTED ||
    status === CommunityObservationStatus.CORROBORATED ||
    status === CommunityObservationStatus.CONFIRMED
  );
}

export const CommunityPollStatus = {
  OPEN: 'open',
  CLOSED: 'closed',
  EXPIRED: 'expired',
  WITHDRAWN: 'withdrawn',
  UNRECOGNIZED: '',
} as const;
export type CommunityPollStatus =
  (typeof CommunityPollStatus)[keyof typeof CommunityPollStatus];

const ALL_POLL_STATUSES = new Set<string>(Object.values(CommunityPollStatus));

export function pollStatusFromWire(name: string): CommunityPollStatus {
  return name !== '' && ALL_POLL_STATUSES.has(name)
    ? (name as CommunityPollStatus)
    : CommunityPollStatus.UNRECOGNIZED;
}

export interface ReportPayload {
  readonly newRoom?: string | null;
  readonly newStartHour?: number | null;
  readonly newDate?: IsoDate | null;
  readonly subject?: string | null;
  readonly section?: string | null;
}

export function reportPayloadToJson(payload: ReportPayload): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  if (payload.newRoom != null && payload.newRoom.trim().length > 0) {
    out.new_room = payload.newRoom;
  }
  if (payload.newStartHour != null) {
    out.new_start_hour = payload.newStartHour;
  }
  if (payload.newDate != null) {
    out.new_date = payload.newDate;
  }
  if (payload.subject != null) {
    out.subject = payload.subject;
  }
  if (payload.section != null) {
    out.section = payload.section;
  }
  return out;
}

export function reportPayloadFromJson(
  json: Record<string, unknown> | null | undefined,
): ReportPayload {
  if (!json) {
    return { newRoom: null, newStartHour: null, newDate: null, subject: null, section: null };
  }
  const str = (key: string): string | null => {
    const v = json[key];
    return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : null;
  };
  const rawRoom = str('new_room');
  const rawHour = str('new_start_hour');
  const parsedHour = rawHour !== null && /^-?\d+$/.test(rawHour) ? Number(rawHour) : null;
  const rawDate = str('new_date');

  return {
    newRoom: rawRoom !== null && rawRoom.trim().length > 0 ? rawRoom : null,
    newStartHour: parsedHour !== null && TimeGrid.isValidStartHour(parsedHour) ? parsedHour : null,
    newDate: rawDate !== null ? parseIsoDate(rawDate) : null,
    subject: str('subject'),
    section: str('section'),
  };
}

export interface CommunityObservation {
  readonly id: string;
  readonly kind: CommunityReportKind;
  readonly status: CommunityObservationStatus;
  readonly room: string | null;
  readonly section: string | null;
  readonly subject: string | null;
  readonly classDate: IsoDate | null;
  readonly startHour: number | null;
  readonly payload: ReportPayload;
  readonly note: string | null;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
  readonly observationType: CommunityObservationType;
  readonly eventDate?: IsoDate | null;
  readonly targetStartHour?: number | null;
  readonly targetEndHour?: number | null;
  readonly withdrawnAtMs?: number | null;
  readonly withdrawalKind?: string | null;
  readonly verificationCount?: number;
  readonly disputeCount?: number;
  readonly myVerdict?: boolean | null;
}

export interface PollOption {
  readonly optionIndex: number;
  readonly label: string;
  readonly count: number;
}

export interface CommunityPoll {
  readonly id: string;
  readonly room: string | null;
  readonly section: string | null;
  readonly subject: string | null;
  readonly classDate: IsoDate | null;
  readonly startHour: number | null;
  readonly question: string;
  readonly status: CommunityPollStatus;
  readonly options: readonly PollOption[];
  readonly totalVotes: number;
  readonly closesAtMs: number;
  readonly myVote?: number | null;
  readonly withdrawnAtMs?: number | null;
  readonly withdrawalKind?: string | null;
  readonly createdAtMs?: number | null;
}
