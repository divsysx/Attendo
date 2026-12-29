import Dexie, { type EntityTable } from 'dexie';
import type {
  AttendanceBasisName,
  CancellationReason,
  DayOfWeek,
  IsoDate,
  SemesterTypeName,
  SessionKindName,
  SessionStatus,
} from '../core/model';

export interface SemesterRecord {
  id?: number;
  cloudId: string | null;
  year: number;
  type: SemesterTypeName;
  startDate: IsoDate;
  endDate: IsoDate;
  archived: boolean;
  clientUpdatedAt: number | null;
}

export interface CourseRecord {
  id?: number;
  cloudId: string | null;
  semesterId: number | null;
  name: string;
  code: string;
  instructor?: string | null;
  targetBasisPoints: number;
  colorArgb: number;
  archived: boolean;
  clientUpdatedAt: number | null;
}

export interface PatternRecord {
  id?: number;
  cloudId: string | null;
  courseId: number;
  dayOfWeek: DayOfWeek;
  startHour: number;
  units: number;
  kind: SessionKindName;
  room: string | null;
  effectiveFrom: IsoDate;
  effectiveTo: IsoDate | null;
  clientUpdatedAt: number | null;
}

export interface SessionRecord {
  /** Exact version accepted by the server or read from it. Absent on legacy records. */
  syncedClientUpdatedAt?: number;
  id?: number;
  cloudId: string | null;
  courseId: number;
  patternId: number | null;
  date: IsoDate;
  startHour: number;
  unitsPlanned: number;
  unitsMaskBits: number;
  status: SessionStatus;
  cancellationReason: CancellationReason | null;
  kind: SessionKindName;
  room: string | null;
  note: string | null;
  approvedAt: string | null;
  lastEditedAt: string | null;
  movedToSessionId: number | null;
  movedFromSessionId: number | null;
  clientUpdatedAt: number | null;
}

export interface SyncStateRecord {
  id: 'singleton';
  ownerUserId: string | null;
  ownerTerminated: boolean;
  loggedOutEditsForUserId: string | null;
  cursor: number;
  initialPushDone: boolean;
  lastSyncedAtMs: number | null;
  lastWriteMillis: number;
  lastAccountPushedAt: number | null;
  lastAccountRemoteAt: number | null;
  cloudClearedPaused?: boolean;
  restorePending?: boolean;
}

export interface SyncTombstoneRecord {
  cloudId: string;
  table: 'semesters' | 'courses' | 'patterns' | 'sessions';
  userId: string;
  deletedAtMs: number;
  clientUpdatedAt: number;
  parentCloudId?: string | null;
}

export interface SettingsRecord {
  id: 'singleton';
  overallTargetBp: number;
  defaultTargetBp: number;
  termStart: IsoDate;
  termEnd: IsoDate;
  holidays: IsoDate[];
  workingSaturdays: IsoDate[];
  section: string | null;
  batch: string | null;
  displayName: string | null;
  attendanceBasis: AttendanceBasisName;
  joinedOn: IsoDate | null;
  clientUpdatedAt: number | null;
  activeSemesterId: number | null;
  appliedTimetableSequence?: number | null;
  dismissedMigrationNoticeKey?: string | null;
}

export interface CommunityOutboxRecord {
  id: string;
  kind: 'report' | 'poll';
  observationType: 'present' | 'historical' | 'future';
  payloadJson: string;
  createdAtMs: number;
  eventDate: IsoDate | null;
  targetStartHour: number | null;
  failedAttempts: number;
  nextDueAtMs: number;
  status: 'pending' | 'frozen' | 'expired_offline' | 'failed';
  lastError: string | null;
}

export interface CommunityCacheRecord {
  key: 'observations' | 'polls' | 'my_reports' | 'my_polls' | 'reputation';
  dataJson: string;
  serverNowMs: number;
  updatedAtMs: number;
}

export interface TimetableCacheRecord {
  id: 'latest';
  saturdayTransitions?: ReadonlyMap<string, IsoDate>;
  rawJson: string;
  etag: string | null;
  sequence: number;
  fetchedAtMs: number;
}

export interface SafetySnapshotRecord {
  id: 'latest';
  payloadJson: string;
  createdAtMs: number;
}

export class AttendoDb extends Dexie {
  semesters!: EntityTable<SemesterRecord, 'id'>;
  courses!: EntityTable<CourseRecord, 'id'>;
  patterns!: EntityTable<PatternRecord, 'id'>;
  sessions!: EntityTable<SessionRecord, 'id'>;
  syncState!: EntityTable<SyncStateRecord, 'id'>;
  syncTombstones!: EntityTable<SyncTombstoneRecord, 'cloudId'>;
  settings!: EntityTable<SettingsRecord, 'id'>;
  communityOutbox!: EntityTable<CommunityOutboxRecord, 'id'>;
  communityCache!: EntityTable<CommunityCacheRecord, 'key'>;
  timetableCache!: EntityTable<TimetableCacheRecord, 'id'>;
  safetySnapshot!: EntityTable<SafetySnapshotRecord, 'id'>;

  constructor(name = 'attendo-web') {
    super(name);
    this.version(1).stores({
      semesters: '++id, cloudId, [year+type]',
      courses: '++id, cloudId, semesterId, code',
      patterns: '++id, cloudId, courseId',
      sessions: '++id, cloudId, courseId, patternId, date, [patternId+date]',
      syncState: 'id',
      syncTombstones: 'cloudId, table, userId',
      settings: 'id',
      communityOutbox: 'id, status, nextDueAtMs',
      communityCache: 'key',
      timetableCache: 'id',
      safetySnapshot: 'id',
    });
    this.version(2)
      .stores({
        semesters: '++id, cloudId, [year+type]',
        courses: '++id, cloudId, semesterId, code',
        patterns: '++id, cloudId, courseId',
        sessions: '++id, cloudId, courseId, patternId, date, [patternId+date]',
        syncState: 'id',
        syncTombstones: 'cloudId, table, userId',
        settings: 'id',
        communityOutbox: 'id, status, nextDueAtMs',
        communityCache: 'key',
        timetableCache: 'id',
        safetySnapshot: 'id',
      })
      .upgrade(async (tx) => {
        await tx
          .table('courses')
          .toCollection()
          .modify((c: CourseRecord) => {
            if (c.instructor === undefined) {
              c.instructor = null;
            }
          });
      });
  }
}

export function createAttendoDb(name = 'attendo-web'): AttendoDb {
  return new AttendoDb(name);
}

/**
 * Wipes every account-private IndexedDB table (preserving only public `timetableCache`).
 * Called on `signOut()` so shared browsers never leak private state across accounts (C4).
 */
export async function wipePrivateTables(db: AttendoDb): Promise<void> {
  await db.transaction(
    'rw',
    [
      db.semesters,
      db.courses,
      db.patterns,
      db.sessions,
      db.syncState,
      db.syncTombstones,
      db.settings,
      db.communityOutbox,
      db.communityCache,
      db.safetySnapshot,
    ],
    async () => {
      await Promise.all([
        db.semesters.clear(),
        db.courses.clear(),
        db.patterns.clear(),
        db.sessions.clear(),
        db.syncState.clear(),
        db.syncTombstones.clear(),
        db.settings.clear(),
        db.communityOutbox.clear(),
        db.communityCache.clear(),
        db.safetySnapshot.clear(),
      ]);
    },
  );
}
