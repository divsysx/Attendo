import { compareIsoDate, type IsoDate } from '../model/date';
import { uuidV5 } from './uuidV5';

/**
 * The attendance tables, in the foreign-key order they must be pushed and applied.
 * Wire names match the PostgREST tables inside the `attendance` schema.
 */
export const SyncTable = {
  SEMESTERS: 'semesters',
  COURSES: 'courses',
  PATTERNS: 'patterns',
  SESSIONS: 'sessions',
} as const;
export type SyncTable = (typeof SyncTable)[keyof typeof SyncTable];

export const SYNC_TABLES_IN_FK_ORDER: readonly SyncTable[] = [
  SyncTable.SEMESTERS,
  SyncTable.COURSES,
  SyncTable.PATTERNS,
  SyncTable.SESSIONS,
];

export type PullScope = 'INCREMENTAL' | 'RECONCILE';
export type PullDecision = 'APPLY' | 'SKIP_STALE' | 'DELETE';
export type SessionPlacement = 'UPDATE' | 'INSERT' | 'ADOPT' | 'SKIP_STALE';
export type SemesterPlacement = 'UPDATE' | 'INSERT' | 'ADOPT' | 'SUPERSEDE' | 'KEEP_LOCAL';
export type CoursePlacement = 'UPDATE' | 'INSERT' | 'ADOPT' | 'SUPERSEDE' | 'KEEP_LOCAL';
export type PatternPlacement = 'UPDATE' | 'INSERT' | 'ADOPT' | 'SUPERSEDE' | 'KEEP_LOCAL';

export interface LocalAttendanceOwner {
  readonly userId: string;
  readonly terminated: boolean;
}

export type OwnershipVerdict = 'CLAIM' | 'QUARANTINE_NEW_LIFECYCLE' | 'PROCEED' | 'REFUSE';

export type AccountTransition =
  | 'FIRST_CLAIM'
  | 'SAME_ACCOUNT_RETURN'
  | 'DIFFERENT_ACCOUNT_REFUSE'
  | 'SWITCH_APPROVED'
  | 'NEW_LIFECYCLE_AFTER_TERMINATION';

export type ReturningReconciliation = 'KEEP_LOCAL_AND_MERGE' | 'RESTORE_REMOTE';

export interface TableProgress {
  readonly highestApplied: number | null;
  readonly firstDeferred: number | null;
  readonly exhausted: boolean;
}

const SESSION_NAMESPACE = '6f1e0c2a-9b3d-4f57-8a21-5c7d0e9f4b13';
const RETIRED_SESSION_NAMESPACE = '8a4d7c2e-5f19-4b83-9c6e-2d1a7e4b8f09';
const MAX_ISO_DATE: IsoDate = '9999-12-31';

/**
 * Pure attendance sync policy mirroring `AttendanceSyncPolicy.kt` and migration 0020 verbatim.
 */
export const AttendanceSyncPolicy = {
  PULL_PAGE_SIZE: 200,
  PUSH_CHUNK_SIZE: 400,
  PULL_OVERLAP: 100,

  overlapStart(cursor: number): number {
    return Math.max(0, cursor - AttendanceSyncPolicy.PULL_OVERLAP);
  },

  pullFloor(cursor: number, scope: PullScope): number {
    return scope === 'INCREMENTAL' ? AttendanceSyncPolicy.overlapStart(cursor) : 0;
  },

  /** Deterministic RFC-4122 UUIDv5 for pattern-generated sessions (`"${patternCloudId}|${date}"`). */
  cloudSessionId(patternCloudId: string, date: IsoDate): string {
    return uuidV5(SESSION_NAMESPACE, `${patternCloudId}|${date}`);
  },

  /** Deterministic RFC-4122 UUIDv5 for sessions whose weekly pattern was retired. */
  retiredSessionCloudId(
    courseCloudId: string,
    date: IsoDate,
    startHour: number | null,
    kind: string,
  ): string {
    return uuidV5(
      RETIRED_SESSION_NAMESPACE,
      `${courseCloudId}|${date}|${startHour ?? -1}|${kind}`,
    );
  },

  newCloudId(): string {
    return crypto.randomUUID();
  },

  /** Client half of `attendance.lww_touch()`: strictly newer wins; tie loses; null local loses. */
  remoteWins(remoteClientUpdatedAt: number, localClientUpdatedAt: number | null): boolean {
    return localClientUpdatedAt === null || remoteClientUpdatedAt > localClientUpdatedAt;
  },

  decisionFor(
    remoteClientUpdatedAt: number,
    deleted: boolean,
    localClientUpdatedAt: number | null,
  ): PullDecision {
    if (!AttendanceSyncPolicy.remoteWins(remoteClientUpdatedAt, localClientUpdatedAt)) {
      return 'SKIP_STALE';
    }
    return deleted ? 'DELETE' : 'APPLY';
  },

  sessionPlacement(
    hasCloudRow: boolean,
    slotIsFree: boolean,
    slotClientUpdatedAt: number | null,
    remoteClientUpdatedAt: number,
  ): SessionPlacement {
    if (hasCloudRow) return 'UPDATE';
    if (slotIsFree) return 'INSERT';
    return AttendanceSyncPolicy.remoteWins(remoteClientUpdatedAt, slotClientUpdatedAt)
      ? 'ADOPT'
      : 'SKIP_STALE';
  },

  semesterIdentitySurvives(
    remoteCloudId: string,
    remoteClientUpdatedAt: number,
    localCloudId: string,
    localClientUpdatedAt: number | null,
  ): boolean {
    const localAt = localClientUpdatedAt ?? Number.NEGATIVE_INFINITY;
    if (remoteClientUpdatedAt !== localAt) {
      return remoteClientUpdatedAt > localAt;
    }
    return remoteCloudId > localCloudId;
  },

  semesterPlacement(
    hasCloudRow: boolean,
    termIsFree: boolean,
    occupantCloudId: string | null,
    occupantClientUpdatedAt: number | null,
    remoteCloudId: string,
    remoteClientUpdatedAt: number,
  ): SemesterPlacement {
    if (hasCloudRow) return 'UPDATE';
    if (termIsFree) return 'INSERT';
    if (occupantCloudId === null) return 'ADOPT';
    return AttendanceSyncPolicy.semesterIdentitySurvives(
      remoteCloudId,
      remoteClientUpdatedAt,
      occupantCloudId,
      occupantClientUpdatedAt,
    )
      ? 'SUPERSEDE'
      : 'KEEP_LOCAL';
  },

  coursePlacement(
    hasCloudRow: boolean,
    codeIsFree: boolean,
    occupantCloudId: string | null,
    occupantClientUpdatedAt: number | null,
    remoteCloudId: string,
    remoteClientUpdatedAt: number,
  ): CoursePlacement {
    if (hasCloudRow) return 'UPDATE';
    if (codeIsFree) return 'INSERT';
    if (occupantCloudId === null) return 'ADOPT';
    return AttendanceSyncPolicy.semesterIdentitySurvives(
      remoteCloudId,
      remoteClientUpdatedAt,
      occupantCloudId,
      occupantClientUpdatedAt,
    )
      ? 'SUPERSEDE'
      : 'KEEP_LOCAL';
  },

  patternPlacement(
    hasCloudRow: boolean,
    slotIsFree: boolean,
    occupantCloudId: string | null,
    occupantClientUpdatedAt: number | null,
    remoteCloudId: string,
    remoteClientUpdatedAt: number,
  ): PatternPlacement {
    if (hasCloudRow) return 'UPDATE';
    if (slotIsFree) return 'INSERT';
    if (occupantCloudId === null) return 'ADOPT';
    return AttendanceSyncPolicy.semesterIdentitySurvives(
      remoteCloudId,
      remoteClientUpdatedAt,
      occupantCloudId,
      occupantClientUpdatedAt,
    )
      ? 'SUPERSEDE'
      : 'KEEP_LOCAL';
  },

  isSyncBlockedForReconciliation(
    ownerUserId: string | null,
    loggedOutEditsForUserId: string | null,
    currentUserId: string | null,
  ): boolean {
    return (
      ownerUserId !== null &&
      currentUserId !== null &&
      ownerUserId === currentUserId &&
      AttendanceSyncPolicy.loggedOutEditsBelongTo(loggedOutEditsForUserId, currentUserId)
    );
  },

  effectiveMergeTimestamp(now: number, maxKnownRemote: number | null): number {
    return maxKnownRemote === null || now > maxKnownRemote ? now : maxKnownRemote + 1;
  },

  /**
   * - `returnedAt < sentAt`: server clamped future-skewed clock to `now() + 5m` -> adopt `returnedAt`.
   * - `returnedAt > sentAt`: `lww_touch()` rejected stale write via `RETURN OLD` -> keep `sentAt`.
   */
  resolvedPushedTimestamp(sentAt: number, returnedAt: number | null): number {
    return returnedAt !== null && returnedAt < sentAt ? returnedAt : sentAt;
  },

  patternsOccupySameSlot(
    aDay: number,
    aHour: number,
    aKind: string,
    aFrom: IsoDate,
    aTo: IsoDate | null,
    bDay: number,
    bHour: number,
    bKind: string,
    bFrom: IsoDate,
    bTo: IsoDate | null,
  ): boolean {
    if (aDay !== bDay || aHour !== bHour || aKind !== bKind) return false;
    if ((aTo === null) !== (bTo === null)) return false;
    const aEnd = aTo ?? MAX_ISO_DATE;
    const bEnd = bTo ?? MAX_ISO_DATE;
    return compareIsoDate(aFrom, bEnd) <= 0 && compareIsoDate(bFrom, aEnd) <= 0;
  },

  canonicalAccountFingerprint(fields: readonly (string | null)[]): string {
    return fields.map((v) => (v === null ? '-' : `${v.length}:${v}`)).join(';');
  },

  accountTransition(
    owner: LocalAttendanceOwner | null,
    linkedUserId: string,
    isExplicitSwitchApproved = false,
  ): AccountTransition {
    if (owner === null) return 'FIRST_CLAIM';
    if (owner.userId === linkedUserId) return 'SAME_ACCOUNT_RETURN';
    if (owner.terminated) return 'NEW_LIFECYCLE_AFTER_TERMINATION';
    if (isExplicitSwitchApproved) return 'SWITCH_APPROVED';
    return 'DIFFERENT_ACCOUNT_REFUSE';
  },

  ownershipVerdict(owner: LocalAttendanceOwner | null, linkedUserId: string): OwnershipVerdict {
    if (owner === null) return 'CLAIM';
    if (owner.userId === linkedUserId) return 'PROCEED';
    if (owner.terminated) return 'QUARANTINE_NEW_LIFECYCLE';
    return 'REFUSE';
  },

  tombstonePushableBy(tombstoneUserId: string, accountUserId: string): boolean {
    return tombstoneUserId.length === 0 || tombstoneUserId === accountUserId;
  },

  loggedOutEditsBelongTo(marker: string | null, linkedUserId: string): boolean {
    return marker !== null && marker === linkedUserId;
  },

  cursorAfterPass(current: number, tables: readonly TableProgress[]): number {
    if (tables.length === 0) return current;
    let limit = Number.POSITIVE_INFINITY;
    let highest: number | null = null;

    for (const table of tables) {
      const tableLimit =
        table.firstDeferred !== null
          ? table.firstDeferred - 1
          : table.exhausted
            ? Number.POSITIVE_INFINITY
            : (table.highestApplied ?? current);
      if (tableLimit < limit) limit = tableLimit;
      if (table.highestApplied !== null && (highest === null || table.highestApplied > highest)) {
        highest = table.highestApplied;
      }
    }

    if (highest === null) return current;
    return Math.max(current, Math.min(limit, highest));
  },

  readIsFinished(tables: readonly TableProgress[]): boolean {
    return tables.every((t) => t.exhausted || t.firstDeferred !== null);
  },
} as const;
