import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  AcademicCalendar,
  AttendanceEngine,
  AttendanceStart,
  AttendanceWindow,
  ClassSession,
  CommunityObservationStatus,
  CommunityPollStatus,
  Course,
  Percent,
  Semester,
  SemesterRecordRenderer,
  SessionPattern,
  TimetableMigration,
  formatIsoDate,
  type CommunityObservation,
  type CommunityPoll,
  type DayOfWeek,
  type IsoDate,
  type LocalDateTimeParts,
  type RolloverDecision,
  type SessionKindName,
  type TimetableBundle,
} from '../core';
import {
  createAttendanceRepo,
  createAttendoDb,
  createAuthStore,
  createBackupService,
  createCommunityStore,
  createSupabaseCommunityRealtime,
  createSupabaseCommunityTransport,
  createSupabaseFromEnv,
  createSupabaseSyncTransport,
  createSyncEngine,
  createTimetableStore,
  wipePrivateTables,
  type AttendanceRepo,
  type AttendoDb,
  type AuthState,
  type AuthStore,
  type BackupService,
  type CommunityOutboxRecord,
  type CommunityStore,
  type CommunityTransport,
  type CourseRecord,
  type PatternRecord,
  type ReputationSummary,
  type SemesterRecord,
  type SessionRecord,
  type SettingsRecord,
  type SyncEngine,
  type TimetableStore,
} from '../data';
import {
  activeSemesterOf, attendanceScope, initialSettings, pruneDrafts, readScope, scopeTables,
} from '../data/attendanceScope';
import { downloadBinaryFile } from './components/Primitives';

export type ThemeMode = 'system' | 'dark' | 'light';
export type SyncUiState = 'idle' | 'syncing' | 'offline' | 'paused';

export interface UndoToastState {
  readonly id: number;
  readonly message: string;
  readonly undo?: () => Promise<void> | void;
  readonly dismissLabel?: string;
}

export interface OtaNoticeState {
  readonly key: string;
  readonly summary: string;
}

export interface AppServices {
  readonly db: AttendoDb;
  readonly authStore: AuthStore;
  readonly repo: AttendanceRepo;
  readonly syncEngine: SyncEngine | null;
  readonly timetableStore: TimetableStore;
  readonly backupService: BackupService;
  readonly communityStore: CommunityStore | null;
  readonly communityTransport: CommunityTransport | null;
}

export interface AppContextValue {
  readonly services: AppServices;
  readonly auth: AuthState;
  readonly loadingData: boolean;
  readonly today: IsoDate;
  readonly nowDate: Date;
  readonly nowParts: LocalDateTimeParts;

  // Domain records
  readonly semesters: SemesterRecord[];
  readonly activeSemester: SemesterRecord | null;
  readonly activeSemesterModel: Semester | null;
  readonly courses: CourseRecord[];
  readonly courseModels: Course[];
  readonly archivedCourseModels: Course[];
  readonly backlogSessions: ClassSession[];
  readonly patterns: PatternRecord[];
  readonly patternModels: SessionPattern[];
  readonly sessions: SessionRecord[];
  readonly sessionModels: ClassSession[];
  readonly settings: SettingsRecord;
  readonly calendar: AcademicCalendar;
  readonly saturdayIsRecurring: boolean;
  readonly window: AttendanceWindow;
  readonly effectiveTermEnd: IsoDate;
  readonly isPostTerm: boolean;
  readonly timetable: TimetableBundle | null;
  readonly effectiveTimetable: TimetableBundle | null;

  // Community
  readonly observations: CommunityObservation[];
  readonly polls: CommunityPoll[];
  readonly myReports: CommunityObservation[];
  readonly myPolls: CommunityPoll[];
  readonly reputation: ReputationSummary | null;
  readonly outbox: CommunityOutboxRecord[];

  // Sync & Overlays
  readonly syncStatus: SyncUiState;
  readonly pendingChanges: number;
  readonly lastSyncedAtMs: number | null;
  readonly cloudClearedPaused: boolean;
  readonly hasSafetySnapshot: boolean;
  readonly syncNow: () => Promise<void>;
  readonly restorePromptOpen: boolean;
  readonly cancelRestore: () => void;
  readonly restoreFromCloud: () => Promise<void>;
  readonly deleteCloudAttendanceData: () => Promise<{ ok: boolean; reason?: string }>;
  readonly resumeSyncAfterCloudClear: () => Promise<void>;
  readonly clearAllLocalData: () => Promise<void>;
  readonly undoLastRestore: () => Promise<boolean>;
  readonly latestAvailableTimetable: TimetableBundle | null;
  readonly checkTimetableUpdate: () => Promise<{
    updated: boolean;
    revision: string | null;
    rolloverTriggered: boolean;
    migrationApplied: boolean;
  }>;
  readonly otaNotice: OtaNoticeState | null;
  readonly dismissOtaNotice: () => Promise<void>;
  readonly pendingRollover: RolloverDecision | null;
  readonly rolloverGateOpen: boolean;
  readonly rolloverDeferred: boolean;
  readonly deferRollover: () => void;
  readonly openRolloverGate: () => void;
  readonly startNewSemester: () => Promise<void>;
  readonly showPostTermCsvDialog: boolean;
  readonly dismissPostTermCsvDialog: () => void;

  // UI Preferences & Utilities
  readonly theme: ThemeMode;
  readonly setTheme: (mode: ThemeMode) => void;
  readonly showDetailedExplanations: boolean;
  readonly setShowDetailedExplanations: (value: boolean) => void;
  readonly undoToast: UndoToastState | null;
  readonly showToast: (message: string, undo?: () => Promise<void> | void, dismissLabel?: string) => void;
  readonly clearToast: () => void;
  readonly shortcutsOpen: boolean;
  readonly setShortcutsOpen: (open: boolean) => void;

  // Data operations
  readonly reload: () => Promise<void>;
  readonly refreshCommunity: () => Promise<void>;
  readonly removeCommunityObservation: (id: string) => void;
  readonly removeCommunityPoll: (id: string) => void;
  readonly cancelOutboxItem: (id: string) => Promise<void>;
  readonly updateSettings: (patch: Partial<SettingsRecord>) => Promise<void>;
  readonly updateCourse: (
    courseId: number,
    patch: Partial<Pick<CourseRecord, 'name' | 'code' | 'instructor' | 'targetBasisPoints' | 'archived'>>,
  ) => Promise<void>;
  readonly deleteCourse: (courseId: number) => Promise<void>;
  readonly applyDefaultTargetToActiveCourses: (targetBp: number) => Promise<number>;
  readonly retirePattern: (patternId: number, effectiveTo: IsoDate) => Promise<void>;
  readonly addPattern: (input: {
    courseId: number;
    dayOfWeek: DayOfWeek;
    startHour: number;
    units: number;
    kind: SessionKindName;
    room: string | null;
    effectiveFrom: IsoDate;
  }) => Promise<number>;
  readonly ensureSessionsForDate: (date: IsoDate, through?: IsoDate) => Promise<void>;
  readonly materializeSessionsUpTo: (
    upToDate?: IsoDate,
    calendarOverride?: AcademicCalendar,
    courseIds?: ReadonlySet<number>,
  ) => Promise<number>;
  readonly triggerPrintSemesterRecord: () => Promise<void>;
  readonly exportSemesterRecordPdf: () => Promise<void>;
}

function readLocalStorage(key: string): string | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function writeLocalStorage(key: string, value: string): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(key, value);
    }
  } catch {
    // ignore storage quota / privacy mode errors
  }
}

export function createDefaultAppServices(): AppServices {
  const db = createAttendoDb();
  let syncEngine: SyncEngine | null = null;
  let communityStore: CommunityStore | null = null;
  let communityTransport: CommunityTransport | null = null;

  const repo = createAttendanceRepo(db, {
    onSyncWake: () => {
      const uid = authStore.getState().userId;
      if (uid) void syncEngine?.sync(uid);
    },
  });

  // Test/preview Supabase auth shim: allow E2E tests running against `vite preview` to inject a
  // mock auth client on localhost/127.0.0.1 via window hook without ever weakening production auth
  // or making unauthenticated network requests to live Supabase during E2E runs.
  const isLocalhost =
    typeof window !== 'undefined' &&
    (window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost');
  const e2eSupabase =
    isLocalhost && typeof window !== 'undefined'
      ? (window as unknown as { __ATTENDO_E2E_SUPABASE__?: unknown }).__ATTENDO_E2E_SUPABASE__
      : null;

  const supabase = e2eSupabase ? null : createSupabaseFromEnv();
  if (supabase) {
    const syncTransport = createSupabaseSyncTransport(supabase);
    syncEngine = createSyncEngine({ db, transport: syncTransport });
    communityTransport = createSupabaseCommunityTransport(supabase);
    const realtime = createSupabaseCommunityRealtime(supabase);
    communityStore = createCommunityStore({
      db,
      transport: communityTransport,
      realtime,
    });
  }

  const authStore: AuthStore = createAuthStore({
    supabase:
      (e2eSupabase ??
      supabase ??
      ({
        auth: {
          async getSession() {
            return { data: { session: null }, error: null };
          },
          async getUser() {
            return { data: { user: null }, error: null };
          },
          async signInWithOAuth() {
            return {
              data: null,
              error: {
                message: 'Configure VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY in .env.',
              },
            };
          },
          async exchangeCodeForSession() {
            return { data: { session: null }, error: { message: 'Supabase not configured' } };
          },
          async signOut() {
            return { error: null };
          },
          onAuthStateChange() {
            return { data: { subscription: { unsubscribe() {} } } };
          },
        },
      } as never)) as never,
    db,
    onBeforeSignOut: async () => {
      if (syncEngine) {
        await syncEngine.stopAndDrain();
      }
    },
    onSignedIn: (userId) => {
      syncEngine?.resume();
      void syncEngine?.sync(userId);
    },
  });

  const timetableStore = createTimetableStore({
    db,
    remoteUrl: '/timetables/latest.json',
    fallbackUrl: '/timetables/latest.json',
  });

  const backupService = createBackupService({
    db,
    onSyncWake: () => {
      const uid = authStore.getState().userId;
      if (uid) void syncEngine?.sync(uid);
    },
  });

  return {
    db,
    authStore,
    repo,
    syncEngine,
    timetableStore,
    backupService,
    communityStore,
    communityTransport,
  };
}

const AppContext = createContext<AppContextValue | null>(null);

export interface AppProviderProps {
  readonly services?: AppServices;
  readonly todayOverride?: IsoDate;
  readonly nowOverride?: Date;
  readonly initialRolloverDecision?: RolloverDecision | null;
  readonly children: React.ReactNode;
}

export function AppProvider({
  services: providedServices,
  todayOverride,
  nowOverride,
  initialRolloverDecision = null,
  children,
}: AppProviderProps) {
  const servicesRef = useRef<AppServices | null>(providedServices ?? null);
  if (!servicesRef.current) {
    servicesRef.current = createDefaultAppServices();
  }
  const services = servicesRef.current;

  const [auth, setAuth] = useState<AuthState>(() => services.authStore.getState());
  const [loadingData, setLoadingData] = useState(true);

  const [semesters, setSemesters] = useState<SemesterRecord[]>([]);
  const [scope, setScope] = useState(() => attendanceScope([], [], []));
  const [activeSessions, setActiveSessions] = useState<SessionRecord[]>([]);
  const [savedSettings, setSavedSettings] = useState<SettingsRecord>();
  const [timetable, setTimetable] = useState<TimetableBundle | null>(null);
  const settings = useMemo(() => savedSettings ?? initialSettings(timetable), [savedSettings, timetable]);

  const [observations, setObservations] = useState<CommunityObservation[]>([]);
  const [polls, setPolls] = useState<CommunityPoll[]>([]);
  const [myReports, setMyReports] = useState<CommunityObservation[]>([]);
  const [myPolls, setMyPolls] = useState<CommunityPoll[]>([]);
  const [reputation, setReputation] = useState<ReputationSummary | null>(null);
  const [outbox, setOutbox] = useState<CommunityOutboxRecord[]>([]);

  const [syncStatus, setSyncStatus] = useState<SyncUiState>(() =>
    typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'idle',
  );
  const promptedFor = useRef<string | null>(null);
  const [restoreUserId, setRestoreUserId] = useState<string | null>(null);
  const [pendingChanges, setPendingChanges] = useState(0);
  const [lastSyncedAtMs, setLastSyncedAtMs] = useState<number | null>(null);
  const [cloudClearedPaused, setCloudClearedPaused] = useState(false);
  const [hasSafetySnapshot, setHasSafetySnapshot] = useState(false);

  const [otaNotice, setOtaNotice] = useState<OtaNoticeState | null>(null);
  const [pendingRollover, setPendingRollover] = useState<RolloverDecision | null>(
    initialRolloverDecision,
  );
  const [rolloverDeferred, setRolloverDeferred] = useState(false);

  const [theme, setThemeState] = useState<ThemeMode>(() => {
    const saved = readLocalStorage('attendo.theme');
    if (saved === 'light' || saved === 'dark' || saved === 'system') return saved;
    return 'dark';
  });
  const [showDetailedExplanations, setShowDetailedState] = useState<boolean>(() => {
    return readLocalStorage('attendo.showDetailedExplanations') === 'true';
  });
  const [undoToast, setUndoToast] = useState<UndoToastState | null>(null);
  const toastSequence = useRef(0);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  const nowDate = useMemo(() => nowOverride ?? new Date(), [nowOverride]);
  const today: IsoDate = useMemo(() => {
    if (todayOverride) return todayOverride;
    return formatIsoDate(nowDate.getFullYear(), nowDate.getMonth() + 1, nowDate.getDate());
  }, [todayOverride, nowDate]);
  const nowParts: LocalDateTimeParts = useMemo(
    () => ({ date: today, hour: nowDate.getHours(), minute: nowDate.getMinutes() }),
    [today, nowDate],
  );

  useEffect(() => {
    const applyTheme = () => {
      if (typeof document === 'undefined') return;
      const prefersLight =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-color-scheme: light)').matches;
      const resolved: 'dark' | 'light' =
        theme === 'system' ? (prefersLight ? 'light' : 'dark') : theme;
      document.documentElement.dataset.theme = resolved;
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) {
        meta.setAttribute('content', resolved === 'dark' ? '#0B0D10' : '#F2F0EA');
      }
    };
    applyTheme();
    writeLocalStorage('attendo.theme', theme);
    if (theme === 'system' && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      const mq = window.matchMedia('(prefers-color-scheme: light)');
      mq.addEventListener?.('change', applyTheme);
      return () => mq.removeEventListener?.('change', applyTheme);
    }
    return undefined;
  }, [theme]);

  const setTheme = useCallback((mode: ThemeMode) => {
    setThemeState(mode);
  }, []);

  const setShowDetailedExplanations = useCallback((value: boolean) => {
    setShowDetailedState(value);
    writeLocalStorage('attendo.showDetailedExplanations', value ? 'true' : 'false');
  }, []);

  const clearToast = useCallback(() => setUndoToast(null), []);

  const showToast = useCallback(
    (message: string, undo?: () => Promise<void> | void, dismissLabel?: string) => {
      setUndoToast({ id: ++toastSequence.current, message, undo, dismissLabel });
    },
    [],
  );

  const reloadVersion = useRef(0);
  const reload = useCallback(async () => {
    const version = ++reloadVersion.current;
    const currentAuth = services.authStore.getState();
    // Never render another account's rows when signed out or quarantined in owner_mismatch.
    if (currentAuth.status === 'signed_out' || currentAuth.status === 'owner_mismatch') {
      setSemesters([]);
      setScope(attendanceScope([], [], []));
      setActiveSessions([]);
      setSavedSettings(undefined);
      setOutbox([]);
      setPendingChanges(0);
      setLastSyncedAtMs(null);
      setCloudClearedPaused(false);
      setHasSafetySnapshot(false);
      setLoadingData(false);
      return;
    }

    const [
      semRows,
      courseRows,
      patternRows,
      sessionRows,
      settingsRow,
      syncRow,
      outboxRows,
      tombstoneCount,
      safetyCount,
    ] = await services.db.transaction('r', [
      ...scopeTables(services.db), services.db.sessions, services.db.syncState, services.db.communityOutbox,
      services.db.syncTombstones, services.db.safetySnapshot,
    ], () => Promise.all([
      services.db.semesters.toArray(),
      services.db.courses.toArray(),
      services.db.patterns.toArray(),
      services.db.sessions.toArray(),
      services.db.settings.get('singleton'),
      services.db.syncState.get('singleton'),
      services.db.communityOutbox.toArray(),
      services.db.syncTombstones.count(),
      services.db.safetySnapshot.count(),
    ]));
    if (version !== reloadVersion.current) return;
    const scope = attendanceScope(semRows, courseRows, patternRows,
      settingsRow ?? initialSettings(services.timetableStore.getCurrent()));
    const activeSessions = sessionRows.filter(scope.includes);
    setSemesters(semRows);
    setScope(scope);
    setActiveSessions(activeSessions);
    setSavedSettings(settingsRow);
    setOutbox(outboxRows);
    setLastSyncedAtMs(syncRow?.lastSyncedAtMs ?? null);
    setCloudClearedPaused(Boolean(syncRow?.cloudClearedPaused));
    if (syncRow?.restorePending && syncRow.ownerUserId === currentAuth.userId) {
      setSyncStatus('paused');
      if (promptedFor.current !== currentAuth.userId) {
        promptedFor.current = currentAuth.userId;
        setRestoreUserId(currentAuth.userId);
      }
    } else {
      promptedFor.current = null;
      setRestoreUserId(null);
    }
    setHasSafetySnapshot(safetyCount > 0);

    // Compare millisecond timestamps against lastSyncedAtMs (NOT Postgres revision cursor!)
    const lastSyncMs = syncRow?.lastSyncedAtMs ?? 0;
    const unsyncedCount =
      semRows.filter((r) => !r.cloudId || (r.clientUpdatedAt ?? 0) > lastSyncMs).length +
      scope.resolvedCourses.filter((r) => !r.cloudId || (r.clientUpdatedAt ?? 0) > lastSyncMs).length +
      scope.patterns.filter((r) => !r.cloudId || (r.clientUpdatedAt ?? 0) > lastSyncMs).length +
      activeSessions.filter((r) => !r.cloudId || (r.clientUpdatedAt ?? 0) > lastSyncMs).length +
      tombstoneCount;
    setPendingChanges(syncRow?.cloudClearedPaused ? 0 : unsyncedCount);
    setLoadingData(false);
  }, [services.authStore, services.db, services.timetableStore]);

  const refreshCommunity = useCallback(async () => {
    if (!services.communityStore) return;
    try {
      const { observations: obs, polls: p } = await services.communityStore.refreshFeed();
      setObservations(
        obs.filter(
          (o) => o.status !== CommunityObservationStatus.WITHDRAWN && o.withdrawnAtMs == null,
        ),
      );
      setPolls(
        p.filter(
          (poll) =>
            poll.status !== CommunityPollStatus.WITHDRAWN && poll.withdrawnAtMs == null,
        ),
      );
      if (services.communityTransport) {
        const [mineR, mineP, rep] = await Promise.all([
          services.communityTransport.myPendingReports().catch(() => []),
          services.communityTransport.myPolls().catch(() => []),
          services.communityTransport.myReputation().catch(() => null),
        ]);
        setMyReports(
          mineR.filter(
            (o) => o.status !== CommunityObservationStatus.WITHDRAWN && o.withdrawnAtMs == null,
          ),
        );
        setMyPolls(
          mineP.filter(
            (poll) =>
              poll.status !== CommunityPollStatus.WITHDRAWN && poll.withdrawnAtMs == null,
          ),
        );
        setReputation(rep);
      }
      const outboxRows = await services.db.communityOutbox.toArray();
      setOutbox(outboxRows);
    } catch {
      // Keep cached state when offline
    }
  }, [services.communityStore, services.communityTransport, services.db]);

  const removeCommunityObservation = useCallback((id: string) => {
    setObservations((prev) => prev.filter((o) => o.id !== id));
    setMyReports((prev) => prev.filter((o) => o.id !== id));
  }, []);

  const removeCommunityPoll = useCallback((id: string) => {
    setPolls((prev) => prev.filter((p) => p.id !== id));
    setMyPolls((prev) => prev.filter((p) => p.id !== id));
  }, []);

  const runSync = useCallback(async (action: 'manual' | 'online' | 'restore') => {
    const { syncEngine, authStore } = services;
    const current = authStore.getState();
    if (!syncEngine || current.status !== 'authenticated' || !current.userId) return;
    const uid = current.userId;
    if (action === 'restore') {
      setRestoreUserId(null);
      if (uid !== restoreUserId) return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setSyncStatus('offline');
      return;
    }
    setSyncStatus('syncing');
    try {
      const res = action === 'restore'
        ? await syncEngine.restoreFromCloud(uid)
        : await syncEngine.syncNow(uid);
      if (authStore.getState().userId !== uid) return;
      await reload();
      setSyncStatus(res.ok ? 'idle' : 'paused');
      if (res.reason === 'restore_required') {
        if (action === 'manual') setRestoreUserId(uid);
      } else if (action === 'restore') {
        showToast(res.ok ? 'Attendance restored. Sync resumed.' : 'Could not restore. Retry sync to try again.');
      }
    } catch {
      setSyncStatus('paused');
    }
  }, [reload, restoreUserId, services, showToast]);

  const syncNowRef = useRef(runSync);
  syncNowRef.current = runSync;

  const wakeSync = useCallback(() => {
    const uid = services.authStore.getState().userId;
    if (uid && services.syncEngine) {
      void services.syncEngine.sync(uid);
    }
  }, [services]);

  const evaluateTimetableTransitions = useCallback(
    async (
      bundle: TimetableBundle | null,
      options?: { readonly allowRolloverOverride?: boolean },
    ): Promise<{ rolloverTriggered: boolean; migrationApplied: boolean }> => {
      if (!bundle) {
        return { rolloverTriggered: false, migrationApplied: false };
      }
      let rolloverTriggered = false;
      let migrationApplied = false;

      const [semRows, settingsRow] = await Promise.all([
        services.db.semesters.toArray(),
        services.db.settings.get('singleton'),
      ]);
      const activeSem = activeSemesterOf(semRows, settingsRow?.activeSemesterId);

      let rolloverDecision: RolloverDecision | null = null;
      if (activeSem && (options?.allowRolloverOverride || !initialRolloverDecision)) {
        const semModel = new Semester({
          id: activeSem.id ?? 0,
          year: activeSem.year,
          type: activeSem.type,
          startDate: activeSem.startDate,
          endDate: activeSem.endDate,
          archived: activeSem.archived,
        });
        rolloverDecision = await services.timetableStore.evaluateRollover(semModel);
        if (rolloverDecision && rolloverDecision.kind === 'RolloverRequired') {
          rolloverTriggered = true;
          setPendingRollover(rolloverDecision);
          setRolloverDeferred(false);
        }
      }

      if (!rolloverTriggered && settingsRow?.section) {
        const uid = services.authStore.getState().userId;
        const mig = await services.timetableStore.applyMigrationsIfNeeded({
          section: settingsRow.section,
          batch: settingsRow.batch,
          pullBeforeMigration:
            uid && services.syncEngine
              ? async () => {
                  await services.syncEngine?.syncNow(uid);
                }
              : undefined,
        });
        if (mig.appliedPlansCount > 0 && mig.summary) {
          migrationApplied = true;
          const key = `mig-${mig.appliedToSequence}`;
          const dismissed = await services.timetableStore.isMigrationNoticeDismissed(key);
          if (!dismissed) {
            setOtaNotice({ key, summary: mig.summary });
          }
          await reload();
          wakeSync();
        }
      }

      return { rolloverTriggered, migrationApplied };
    },
    [initialRolloverDecision, reload, services, wakeSync],
  );

  const evaluateTimetableTransitionsRef = useRef(evaluateTimetableTransitions);
  evaluateTimetableTransitionsRef.current = evaluateTimetableTransitions;
  const refreshCommunityRef = useRef(refreshCommunity);
  refreshCommunityRef.current = refreshCommunity;

  // Bootstrap auth, data, timetable, and background sync listeners ONCE (never re-run on syncNow change)
  useEffect(() => {
    let disposed = false;
    let booting = true;
    const unsub = services.authStore.subscribe((next) => {
      setAuth(next);
      if (next.status !== 'authenticated') {
        promptedFor.current = null;
        setRestoreUserId(null);
      }
      if (!booting) void reload();
    });
    setAuth(services.authStore.getState());

    const unsubDidSync = services.syncEngine?.onDidSync(() => {
      void reload();
    });
    const unsubCommunity = services.communityStore?.subscribe(() => {
      void refreshCommunityRef.current();
    });
    const detachTriggers = services.syncEngine?.attachBrowserTriggers(
      () => services.authStore.getState().userId,
    );

    void (async () => {
      await services.authStore.bootstrap();
      if (disposed) return;
      if (services.authStore.getState().status === 'authenticated') {
        await services.repo.maintainAttendance();
      }
      let loaded = await services.timetableStore.load();
      if (disposed) return;
      setTimetable(loaded);
      booting = false;
      await reload();

      // Background rate-limited OTA refresh (6h) if due
      const refreshed = await services.timetableStore.refreshIfDue(false);
      if (refreshed.kind === 'updated') {
        loaded = refreshed.bundle;
        setTimetable(loaded);
      }

      if (!disposed) await evaluateTimetableTransitionsRef.current(loaded);
    })();

    const handleOnline = () => {
      void syncNowRef.current('online');
    };
    const handleOffline = () => {
      setSyncStatus('offline');
    };
    if (typeof window !== 'undefined') {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setSyncStatus('offline');
      }
      window.addEventListener('online', handleOnline);
      window.addEventListener('offline', handleOffline);
    }

    return () => {
      disposed = true;
      unsub();
      unsubDidSync?.();
      unsubCommunity?.();
      detachTriggers?.();
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', handleOnline);
        window.removeEventListener('offline', handleOffline);
      }
    };
  }, [reload, services]);

  // Derived domain models
  const activeSemester = scope.semester;
  const activeCourses = scope.active;

  const activeSemesterModel = useMemo(() => {
    if (!activeSemester) return null;
    return new Semester({
      id: activeSemester.id ?? 0,
      year: activeSemester.year,
      type: activeSemester.type,
      startDate: activeSemester.startDate,
      endDate: activeSemester.endDate,
      archived: activeSemester.archived,
    });
  }, [activeSemester]);

  // Archived courses are only available to the current term's archive controls.
  const currentCourseModels = useMemo(
    () => scope.current.map(c => new Course({
      ...c, semesterId: c.semesterId ?? activeSemester?.id ?? null,
      targetPercent: Percent.ofBasisPoints(c.targetBasisPoints),
    })),
    [scope, activeSemester],
  );
  const courseModels = useMemo(() => currentCourseModels.filter(c => !c.archived), [currentCourseModels]);
  const archivedCourseModels = useMemo(() => currentCourseModels.filter(c => c.archived), [currentCourseModels]);

  const patternModels = useMemo(
    () =>
      scope.patterns.map(
        (p) =>
          new SessionPattern({
            id: p.id ?? 0,
            courseId: p.courseId,
            dayOfWeek: p.dayOfWeek,
            startHour: p.startHour,
            units: p.units,
            kind: p.kind,
            room: p.room,
            effectiveFrom: p.effectiveFrom,
            effectiveTo: p.effectiveTo,
          }),
      ),
    [scope],
  );

  const effectiveTimetable = useMemo(
    () => services.timetableStore.effectiveForSemester(activeSemesterModel),
    [services.timetableStore, activeSemesterModel, timetable],
  );
  const calendar = useMemo(() => {
    const start = activeSemester?.startDate ?? settings.termStart;
    const end = activeSemester?.endDate ?? settings.termEnd;
    const manual = new AcademicCalendar({
      termStart: start,
      termEnd: end,
      holidays: new Set(settings.holidays),
      workingSaturdays: new Set(settings.workingSaturdays),
    });
    return TimetableMigration.calendarForSection(manual, settings.section, effectiveTimetable);
  }, [activeSemester, effectiveTimetable, settings.section, settings.termStart, settings.termEnd,
    settings.holidays, settings.workingSaturdays]);
  const saturdayIsRecurring = calendar.recurringSaturdayFrom !== null;

  const sessionModels = useMemo(
    () => activeSessions.filter(s => calendar.includesSession(s)).map(s => services.repo.toClassSession(s)),
    [activeSessions, services.repo, calendar],
  );

  const backlogSessions = useMemo(
    () => sessionModels.filter(s => s.isBacklogEligibleOn(nowParts))
      .sort((a, b) => a.date.localeCompare(b.date) || a.startHour - b.startHour),
    [sessionModels, nowParts],
  );

  const windowModel = useMemo(() => {
    const start = new AttendanceStart(settings.attendanceBasis, settings.joinedOn);
    if (activeSemesterModel) {
      return start.windowIn(activeSemesterModel);
    }
    const from = start.effectiveFrom(calendar.termStart);
    return new AttendanceWindow(from, calendar.termEnd);
  }, [settings.attendanceBasis, settings.joinedOn, activeSemesterModel, calendar.termStart, calendar.termEnd]);

  const effectiveTermEnd = useMemo(
    () => AttendanceEngine.effectiveTermEnd(calendar, activeSemesterModel),
    [calendar, activeSemesterModel],
  );

  const isPostTerm = today > effectiveTermEnd;

  // Post-term one-time CSV dialog state
  const postTermKey = activeSemester
    ? `attendo.postTermCsvDismissed.${activeSemester.year}-${activeSemester.type}`
    : `attendo.postTermCsvDismissed.${effectiveTermEnd}`;
  const [postTermCsvDismissedLocal, setPostTermCsvDismissedLocal] = useState<boolean>(
    () => readLocalStorage(postTermKey) === 'true',
  );
  const showPostTermCsvDialog =
    isPostTerm &&
    activeCourses.length > 0 &&
    !postTermCsvDismissedLocal &&
    !(pendingRollover?.kind === 'RolloverRequired' && !rolloverDeferred);

  const dismissPostTermCsvDialog = useCallback(() => {
    setPostTermCsvDismissedLocal(true);
    writeLocalStorage(postTermKey, 'true');
  }, [postTermKey]);

  const dismissOtaNotice = useCallback(async () => {
    if (!otaNotice) return;
    await services.timetableStore.dismissMigrationNotice(otaNotice.key);
    setOtaNotice(null);
  }, [otaNotice, services.timetableStore]);

  const rolloverGateOpen =
    auth.status === 'authenticated' &&
    pendingRollover !== null &&
    pendingRollover.kind === 'RolloverRequired' &&
    !rolloverDeferred;

  const deferRollover = useCallback(() => {
    setRolloverDeferred(true);
  }, []);

  const openRolloverGate = useCallback(() => {
    setRolloverDeferred(false);
  }, []);

  const startNewSemester = useCallback(async () => {
    if (!pendingRollover || pendingRollover.kind !== 'RolloverRequired') return;
    const nextSem = pendingRollover.bundled;
    await services.repo.rollOver(pendingRollover.current.id, nextSem, timetable?.sequence);

    setPendingRollover(null);
    setRolloverDeferred(false);
    await reload();
    wakeSync();
    showToast(`Started ${nextSem.type} ${nextSem.year}`);
  }, [pendingRollover, reload, services, showToast, timetable?.sequence, wakeSync]);

  const updateSettings = useCallback(
    async (patch: Partial<SettingsRecord>) => {
      const db = services.db;
      await db.transaction('rw', [...scopeTables(db), db.sessions, db.syncTombstones, db.syncState], async () => {
        const existing = (await db.settings.get('singleton')) ?? initialSettings(services.timetableStore.getCurrent());
        const { semester } = await readScope(db);
        if (patch.activeSemesterId && patch.activeSemesterId !== semester?.id) return;
        const ts = await services.repo.nextWriteMillis();
        const termStart = patch.termStart ?? semester?.startDate ?? existing.termStart;
        const termEnd = patch.termEnd ?? semester?.endDate ?? existing.termEnd;
        if (termEnd < termStart) return;
        await db.settings.put({
          ...existing, ...patch, termStart, termEnd, id: 'singleton', clientUpdatedAt: ts,
        });
        if (patch.termStart || patch.termEnd) {
          if (semester?.id && (termStart !== semester.startDate || termEnd !== semester.endDate)) {
            await db.semesters.update(semester.id, {
              startDate: termStart, endDate: termEnd, clientUpdatedAt: ts,
            });
          }
          await pruneDrafts(db, ts);
        }
      });
      await reload();
      wakeSync();
    },
    [reload, services, wakeSync],
  );

  const updateCourse = useCallback(
    async (
      courseId: number,
      patch: Partial<Pick<CourseRecord, 'name' | 'code' | 'instructor' | 'targetBasisPoints' | 'archived'>>,
    ) => {
      const ts = await services.repo.nextWriteMillis();
      const normalizedPatch =
        patch.instructor !== undefined
          ? {
              ...patch,
              instructor: patch.instructor?.trim() ? patch.instructor.trim().slice(0, 120) : null,
            }
          : patch;
      const db = services.db;
      await db.transaction('rw', [...scopeTables(db), db.sessions, db.syncTombstones, db.syncState], async () => {
        const scope = await readScope(db);
        const course = scope.current.find(c => c.id === courseId);
        if (!course || (course.archived && patch.archived !== false)) return;
        await db.courses.update(courseId, { ...normalizedPatch, clientUpdatedAt: ts });
        if (patch.archived) await pruneDrafts(db, ts);
      });
      await reload();
      wakeSync();
    },
    [reload, services, wakeSync],
  );

  const deleteCourse = useCallback(
    async (courseId: number) => {
      const ownerId = services.authStore.getState().userId ?? '';
      const ts = await services.repo.nextWriteMillis();
      await services.db.transaction(
        'rw',
        [...scopeTables(services.db), services.db.sessions, services.db.syncTombstones],
        async () => {
          const course = (await readScope(services.db)).current.find(c => c.id === courseId);
          if (!course) return;
          const pats = await services.db.patterns.where('courseId').equals(courseId).toArray();
          const sess = await services.db.sessions.where('courseId').equals(courseId).toArray();
          const tombs = [
            ...(course?.cloudId
              ? [
                  {
                    cloudId: course.cloudId,
                    table: 'courses' as const,
                    userId: ownerId,
                    deletedAtMs: ts,
                    clientUpdatedAt: ts,
                  },
                ]
              : []),
            ...pats
              .filter((p) => p.cloudId)
              .map((p) => ({
                cloudId: p.cloudId!,
                table: 'patterns' as const,
                userId: ownerId,
                deletedAtMs: ts,
                clientUpdatedAt: ts,
                parentCloudId: course?.cloudId ?? null,
              })),
            ...sess
              .filter((s) => s.cloudId)
              .map((s) => ({
                cloudId: s.cloudId!,
                table: 'sessions' as const,
                userId: ownerId,
                deletedAtMs: ts,
                clientUpdatedAt: ts,
                parentCloudId: course?.cloudId ?? null,
              })),
          ];
          if (tombs.length > 0) {
            await services.db.syncTombstones.bulkPut(tombs);
          }
          await services.db.sessions.where('courseId').equals(courseId).delete();
          await services.db.patterns.where('courseId').equals(courseId).delete();
          await services.db.courses.delete(courseId);
        },
      );
      await reload();
      wakeSync();
    },
    [reload, services, wakeSync],
  );

  const applyDefaultTargetToActiveCourses = useCallback(
    async (targetBp: number): Promise<number> => {
      const ts = await services.repo.nextWriteMillis();
      let count = 0;
      await services.db.transaction('rw', scopeTables(services.db), async () => {
        for (const c of (await readScope(services.db)).active) {
          if (c.id !== undefined) {
            await services.db.courses.update(c.id, {
              targetBasisPoints: targetBp,
              clientUpdatedAt: ts,
            });
            count += 1;
          }
        }
      });
      await reload();
      wakeSync();
      return count;
    },
    [reload, services, wakeSync],
  );

  const retirePattern = useCallback(
    async (patternId: number, effectiveTo: IsoDate) => {
      const ts = await services.repo.nextWriteMillis();
      const db = services.db;
      await db.transaction('rw', [...scopeTables(db), db.sessions, db.syncTombstones, db.syncState], async () => {
        const pattern = (await readScope(db)).patterns.find(p => p.id === patternId);
        if (!pattern || effectiveTo < pattern.effectiveFrom) return;
        await db.patterns.update(patternId, { effectiveTo, clientUpdatedAt: ts });
        await pruneDrafts(db, ts);
      });
      await reload();
      wakeSync();
    },
    [reload, services, wakeSync],
  );

  const addPattern = useCallback(
    async (input: {
      courseId: number;
      dayOfWeek: DayOfWeek;
      startHour: number;
      units: number;
      kind: SessionKindName;
      room: string | null;
      effectiveFrom: IsoDate;
    }) => {
      const id = await services.repo.createPattern(input);
      await reload();
      return id;
    },
    [reload, services],
  );

  const ensureSessionsForDate = useCallback(
    async (date: IsoDate, through = date) => {
      if (loadingData || auth.status !== 'authenticated' || through < calendar.termStart || date > calendar.termEnd) return;
      const inserted = await services.repo.materializeScheduledSessions(through, calendar, undefined, date);
      if (inserted) await reload();
    },
    [auth.status, calendar, loadingData, patternModels, reload, services.repo],
  );

  const materializeSessionsUpTo = useCallback(
    async (
      upToDate?: IsoDate,
      calendarOverride?: AcademicCalendar,
      courseIds?: ReadonlySet<number>,
    ): Promise<number> => {
      const inserted = await services.repo.materializeScheduledSessions(
        upToDate ?? today,
        calendarOverride ?? calendar,
        courseIds,
      );
      if (inserted > 0) {
        await reload();
        wakeSync();
      }
      return inserted;
    },
    [calendar, reload, services.repo, today, wakeSync],
  );

  // Also catch up after a same-term OTA or a restore, without opening each Saturday.
  useEffect(() => {
    if (loadingData || auth.status !== 'authenticated' || !saturdayIsRecurring) return;
    const ids = new Set(patternModels.filter(p => p.dayOfWeek === 'SATURDAY').map(p => p.courseId));
    if (ids.size) void materializeSessionsUpTo(today, calendar, ids);
  }, [auth.status, loadingData, saturdayIsRecurring, patternModels, materializeSessionsUpTo, today, calendar]);

  const cancelOutboxItem = useCallback(
    async (id: string) => {
      await services.db.communityOutbox.delete(id);
      await reload();
      showToast('Queued report cancelled');
    },
    [reload, services.db, showToast],
  );

  const deleteCloudAttendanceData = useCallback(async (): Promise<{
    ok: boolean;
    reason?: string;
  }> => {
    const uid = services.authStore.getState().userId;
    if (!uid || !services.syncEngine) {
      return { ok: false, reason: 'Cloud sync is not available in this session.' };
    }
    const res = await services.syncEngine.deleteMyCloudData(uid);
    if (res.ok) {
      setSyncStatus('paused');
      await reload();
    }
    return res;
  }, [reload, services]);

  const resumeSyncAfterCloudClear = useCallback(async () => {
    const uid = services.authStore.getState().userId;
    if (!uid || !services.syncEngine) return;
    setSyncStatus('syncing');
    const res = await services.syncEngine.resumeAfterCloudClear(uid);
    await reload();
    setSyncStatus(res.ok ? 'idle' : 'paused');
    if (res.ok) {
      showToast('Local attendance uploaded to cloud');
    }
  }, [reload, services, showToast]);

  const clearAllLocalData = useCallback(async () => {
    if (services.syncEngine) {
      await services.syncEngine.stopAndDrain();
    }
    await wipePrivateTables(services.db);
    const uid = services.authStore.getState().userId;
    if (uid) {
      await services.db.syncState.put({
        id: 'singleton',
        ownerUserId: uid,
        ownerTerminated: false,
        loggedOutEditsForUserId: null,
        cursor: 0,
        initialPushDone: false,
        lastSyncedAtMs: null,
        lastWriteMillis: 0,
        lastAccountPushedAt: null,
        lastAccountRemoteAt: null,
        cloudClearedPaused: false,
      });
    }
    if (services.authStore.getState().status === 'authenticated') {
      services.syncEngine?.resume();
      setSyncStatus('paused');
    }
    await reload();
    showToast('All local Attendo data cleared');
  }, [reload, services, showToast]);

  const undoLastRestore = useCallback(async (): Promise<boolean> => {
    const uid = services.authStore.getState().userId ?? undefined;
    const ok = await services.backupService.undoLastRestore(uid, {
      ownerUserId: uid,
      beforeReplace: async () => {
        await services.syncEngine?.stopAndDrain();
      },
      afterReplace: () => {
        services.syncEngine?.resume();
      },
    });
    if (ok) {
      await reload();
      wakeSync();
    }
    return ok;
  }, [reload, services, wakeSync]);

  const checkTimetableUpdate = useCallback(async () => {
    const prevSeq = timetable?.sequence ?? services.timetableStore.getCurrent()?.sequence ?? 0;
    const refreshRes = await services.timetableStore.refreshIfDue(true);
    const latest =
      refreshRes.kind === 'updated'
        ? refreshRes.bundle
        : (services.timetableStore.getCurrent() ?? (await services.timetableStore.load()));
    setTimetable(latest);

    const { rolloverTriggered, migrationApplied } = await evaluateTimetableTransitions(latest, {
      allowRolloverOverride: true,
    });

    return {
      updated: Boolean(
        refreshRes.kind === 'updated' || (latest && latest.sequence > prevSeq),
      ),
      revision: latest?.revision ?? null,
      rolloverTriggered,
      migrationApplied,
    };
  }, [evaluateTimetableTransitions, services.timetableStore, timetable?.sequence]);

  const exportSemesterRecordPdf = useCallback(async () => {
    const sem =
      activeSemesterModel ??
      new Semester({
        id: 0,
        year: Number(today.slice(0, 4)) || 2026,
        type: Number(today.slice(5, 7)) >= 7 ? 'ODD' : 'EVEN',
        startDate: settings.termStart,
        endDate: settings.termEnd,
      });
    const doc = SemesterRecordRenderer.render({
      semester: sem,
      courses: courseModels,
      sessions: sessionModels,
      overallTarget: Percent.ofBasisPoints(settings.overallTargetBp),
      start: new AttendanceStart(settings.attendanceBasis, settings.joinedOn),
      today,
      displayName: settings.displayName,
      section: settings.section,
      batch: settings.batch,
      exportedOn: today,
    });
    const { renderSemesterRecordPdf } = await import('../data/semesterRecordPdf');
    const bytes = await renderSemesterRecordPdf(doc);
    const filename = SemesterRecordRenderer.suggestedFileName(sem, today);
    downloadBinaryFile(filename, bytes, SemesterRecordRenderer.MIME_TYPE);
    showToast(`Downloaded ${filename}`);
  }, [activeSemesterModel, courseModels, sessionModels, settings, showToast, today]);

  const triggerPrintSemesterRecord = exportSemesterRecordPdf;

  const value: AppContextValue = {
    services,
    auth,
    loadingData,
    today,
    nowDate,
    nowParts,
    semesters,
    activeSemester,
    activeSemesterModel,
    courses: activeCourses,
    courseModels,
    archivedCourseModels,
    backlogSessions,
    patterns: scope.patterns,
    patternModels,
    sessions: activeSessions,
    sessionModels,
    settings,
    calendar,
    saturdayIsRecurring,
    window: windowModel,
    effectiveTermEnd,
    isPostTerm,
    timetable,
    latestAvailableTimetable: timetable,
    effectiveTimetable,
    observations,
    polls,
    myReports,
    myPolls,
    reputation,
    outbox,
    syncStatus,
    pendingChanges,
    lastSyncedAtMs,
    cloudClearedPaused,
    hasSafetySnapshot,
    syncNow: () => runSync('manual'),
    restorePromptOpen: auth.status === 'authenticated' && restoreUserId === auth.userId,
    cancelRestore: () => setRestoreUserId(null),
    restoreFromCloud: () => runSync('restore'),
    deleteCloudAttendanceData,
    resumeSyncAfterCloudClear,
    clearAllLocalData,
    undoLastRestore,
    checkTimetableUpdate,
    otaNotice,
    dismissOtaNotice,
    pendingRollover,
    rolloverGateOpen,
    rolloverDeferred,
    deferRollover,
    openRolloverGate,
    startNewSemester,
    showPostTermCsvDialog,
    dismissPostTermCsvDialog,
    theme,
    setTheme,
    showDetailedExplanations,
    setShowDetailedExplanations,
    undoToast,
    showToast,
    clearToast,
    shortcutsOpen,
    setShortcutsOpen,
    reload,
    refreshCommunity,
    removeCommunityObservation,
    removeCommunityPoll,
    cancelOutboxItem,
    updateSettings,
    updateCourse,
    deleteCourse,
    applyDefaultTargetToActiveCourses,
    retirePattern,
    addPattern,
    ensureSessionsForDate,
    materializeSessionsUpTo,
    triggerPrintSemesterRecord,
    exportSemesterRecordPdf,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) {
    throw new Error('useApp must be used inside AppProvider');
  }
  return ctx;
}
