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
  SessionGenerator,
  SessionPattern,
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
import { downloadBinaryFile } from './components/Primitives';

export type ThemeMode = 'system' | 'dark' | 'light';
export type SyncUiState = 'idle' | 'syncing' | 'offline' | 'paused';

export interface UndoToastState {
  readonly id: number;
  readonly message: string;
  readonly undo?: () => Promise<void> | void;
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
  readonly allCourses: CourseRecord[];
  readonly courseModels: Course[];
  readonly allCourseModels: Course[];
  readonly patterns: PatternRecord[];
  readonly patternModels: SessionPattern[];
  readonly sessions: SessionRecord[];
  readonly sessionModels: ClassSession[];
  readonly settings: SettingsRecord;
  readonly calendar: AcademicCalendar;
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
  readonly showToast: (message: string, undo?: () => Promise<void> | void) => void;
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
  readonly ensureSessionsForDate: (date: IsoDate) => Promise<void>;
  readonly materializeSessionsUpTo: (
    upToDate?: IsoDate,
    calendarOverride?: AcademicCalendar,
    courseIds?: ReadonlySet<number>,
  ) => Promise<number>;
  readonly triggerPrintSemesterRecord: () => Promise<void>;
  readonly exportSemesterRecordPdf: () => Promise<void>;
}

const DEFAULT_SETTINGS: SettingsRecord = {
  id: 'singleton',
  overallTargetBp: 7500,
  defaultTargetBp: 7500,
  termStart: '2026-01-05',
  termEnd: '2026-05-15',
  holidays: [],
  workingSaturdays: [],
  section: null,
  batch: null,
  displayName: null,
  attendanceBasis: 'UNIVERSITY',
  joinedOn: null,
  clientUpdatedAt: null,
  activeSemesterId: null,
};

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
  const [courses, setCourses] = useState<CourseRecord[]>([]);
  const [patterns, setPatterns] = useState<PatternRecord[]>([]);
  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const [settings, setSettings] = useState<SettingsRecord>(DEFAULT_SETTINGS);
  const [timetable, setTimetable] = useState<TimetableBundle | null>(null);

  const [observations, setObservations] = useState<CommunityObservation[]>([]);
  const [polls, setPolls] = useState<CommunityPoll[]>([]);
  const [myReports, setMyReports] = useState<CommunityObservation[]>([]);
  const [myPolls, setMyPolls] = useState<CommunityPoll[]>([]);
  const [reputation, setReputation] = useState<ReputationSummary | null>(null);
  const [outbox, setOutbox] = useState<CommunityOutboxRecord[]>([]);

  const [syncStatus, setSyncStatus] = useState<SyncUiState>(() =>
    typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'idle',
  );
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
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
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
        meta.setAttribute('content', resolved === 'dark' ? '#0B0D10' : '#F7F6F2');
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

  const clearToast = useCallback(() => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setUndoToast(null);
  }, []);

  const showToast = useCallback(
    (message: string, undo?: () => Promise<void> | void) => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
      const id = Date.now();
      setUndoToast({ id, message, undo });
      toastTimerRef.current = setTimeout(() => {
        setUndoToast((cur) => (cur?.id === id ? null : cur));
        toastTimerRef.current = null;
      }, 4000);
    },
    [],
  );

  const reload = useCallback(async () => {
    const currentAuth = services.authStore.getState();
    // Never render another account's rows when signed out or quarantined in owner_mismatch.
    if (currentAuth.status === 'signed_out' || currentAuth.status === 'owner_mismatch') {
      setSemesters([]);
      setCourses([]);
      setPatterns([]);
      setSessions([]);
      setSettings(DEFAULT_SETTINGS);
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
    ] = await Promise.all([
      services.db.semesters.toArray(),
      services.db.courses.toArray(),
      services.db.patterns.toArray(),
      services.db.sessions.toArray(),
      services.db.settings.get('singleton'),
      services.db.syncState.get('singleton'),
      services.db.communityOutbox.toArray(),
      services.db.syncTombstones.count(),
      services.db.safetySnapshot.count(),
    ]);

    setSemesters(semRows);
    setCourses(courseRows);
    setPatterns(patternRows);
    setSessions(sessionRows);
    setSettings(settingsRow ?? DEFAULT_SETTINGS);
    setOutbox(outboxRows);
    setLastSyncedAtMs(syncRow?.lastSyncedAtMs ?? null);
    setCloudClearedPaused(Boolean(syncRow?.cloudClearedPaused));
    setHasSafetySnapshot(safetyCount > 0);

    // Compare millisecond timestamps against lastSyncedAtMs (NOT Postgres revision cursor!)
    const lastSyncMs = syncRow?.lastSyncedAtMs ?? 0;
    const unsyncedCount =
      semRows.filter((r) => !r.cloudId || (r.clientUpdatedAt ?? 0) > lastSyncMs).length +
      courseRows.filter((r) => !r.cloudId || (r.clientUpdatedAt ?? 0) > lastSyncMs).length +
      patternRows.filter((r) => !r.cloudId || (r.clientUpdatedAt ?? 0) > lastSyncMs).length +
      sessionRows.filter((r) => !r.cloudId || (r.clientUpdatedAt ?? 0) > lastSyncMs).length +
      tombstoneCount;
    setPendingChanges(syncRow?.cloudClearedPaused ? 0 : unsyncedCount);
    setLoadingData(false);
  }, [services.authStore, services.db]);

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

  const syncNow = useCallback(async () => {
    if (!services.syncEngine || !auth.userId) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setSyncStatus('offline');
      return;
    }
    setSyncStatus('syncing');
    try {
      const res = await services.syncEngine.syncNow(auth.userId);
      await reload();
      if (res.ok) {
        setSyncStatus('idle');
      } else {
        setSyncStatus('paused');
      }
    } catch {
      setSyncStatus('paused');
    }
  }, [auth.userId, reload, services.syncEngine]);

  const syncNowRef = useRef(syncNow);
  syncNowRef.current = syncNow;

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
      const activeSem =
        semRows.find((s) => s.id === settingsRow?.activeSemesterId && !s.archived) ??
        semRows.find((s) => !s.archived) ??
        null;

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
    const unsub = services.authStore.subscribe((next) => {
      setAuth(next);
      void reload();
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
      let loaded = await services.timetableStore.load();
      setTimetable(loaded);
      await reload();

      // Background rate-limited OTA refresh (6h) if due
      const refreshed = await services.timetableStore.refreshIfDue(false);
      if (refreshed.kind === 'updated') {
        loaded = refreshed.bundle;
        setTimetable(loaded);
      }

      await evaluateTimetableTransitionsRef.current(loaded);
    })();

    const handleOnline = () => {
      setSyncStatus('idle');
      void syncNowRef.current();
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
  const activeSemester = useMemo(() => {
    return (
      semesters.find((s) => s.id === settings.activeSemesterId && !s.archived) ??
      semesters.find((s) => !s.archived) ??
      semesters[0] ??
      null
    );
  }, [semesters, settings.activeSemesterId]);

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

  const activeCourses = useMemo(() => {
    if (!activeSemester?.id) return courses.filter((c) => !c.archived);
    return courses.filter(
      (c) => !c.archived && (c.semesterId === activeSemester.id || c.semesterId === null),
    );
  }, [courses, activeSemester]);

  const allCourseModels = useMemo(
    () =>
      courses.map(
        (c) =>
          new Course({
            id: c.id ?? 0,
            semesterId: c.semesterId,
            name: c.name,
            code: c.code,
            instructor: c.instructor ?? null,
            targetPercent: Percent.ofBasisPoints(c.targetBasisPoints),
            colorArgb: c.colorArgb,
            archived: c.archived,
          }),
      ),
    [courses],
  );

  const courseModels = useMemo(
    () =>
      activeCourses.map(
        (c) =>
          new Course({
            id: c.id ?? 0,
            semesterId: c.semesterId,
            name: c.name,
            code: c.code,
            instructor: c.instructor ?? null,
            targetPercent: Percent.ofBasisPoints(c.targetBasisPoints),
            colorArgb: c.colorArgb,
            archived: c.archived,
          }),
      ),
    [activeCourses],
  );

  const patternModels = useMemo(
    () =>
      patterns.map(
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
    [patterns],
  );

  const sessionModels = useMemo(
    () => sessions.map((s) => services.repo.toClassSession(s)),
    [sessions, services.repo],
  );

  const calendar = useMemo(() => {
    const start = activeSemester?.startDate ?? settings.termStart;
    const end = activeSemester?.endDate ?? settings.termEnd;
    return new AcademicCalendar({
      termStart: start,
      termEnd: end,
      holidays: new Set(settings.holidays),
      workingSaturdays: new Set(settings.workingSaturdays),
    });
  }, [activeSemester, settings.termStart, settings.termEnd, settings.holidays, settings.workingSaturdays]);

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

  const effectiveTimetable = useMemo(
    () => services.timetableStore.effectiveForSemester(activeSemesterModel) ?? timetable,
    [services.timetableStore, activeSemesterModel, timetable],
  );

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
    const nowTs = await services.repo.nextWriteMillis();

    // Archive current active semester + its courses
    if (activeSemester?.id) {
      await services.db.semesters.update(activeSemester.id, {
        archived: true,
        clientUpdatedAt: nowTs,
      });
      const oldCourses = await services.db.courses
        .where('semesterId')
        .equals(activeSemester.id)
        .toArray();
      for (const c of oldCourses) {
        if (c.id) {
          await services.db.courses.update(c.id, { archived: true, clientUpdatedAt: nowTs });
        }
      }
    }

    const newSemId = await services.repo.createSemester({
      year: nextSem.year,
      type: nextSem.type,
      startDate: nextSem.startDate,
      endDate: nextSem.endDate,
      archived: false,
    });

    const existingSettings = (await services.db.settings.get('singleton')) ?? DEFAULT_SETTINGS;
    await services.db.settings.put({
      ...existingSettings,
      id: 'singleton',
      activeSemesterId: newSemId,
      termStart: nextSem.startDate,
      termEnd: nextSem.endDate,
      appliedTimetableSequence: timetable?.sequence ?? existingSettings.appliedTimetableSequence ?? null,
      clientUpdatedAt: await services.repo.nextWriteMillis(),
    });

    setPendingRollover(null);
    setRolloverDeferred(false);
    await reload();
    wakeSync();
    showToast(`Started ${nextSem.type} ${nextSem.year}`);
  }, [activeSemester, pendingRollover, reload, services, showToast, timetable?.sequence, wakeSync]);

  const updateSettings = useCallback(
    async (patch: Partial<SettingsRecord>) => {
      const existing = (await services.db.settings.get('singleton')) ?? DEFAULT_SETTINGS;
      const ts = await services.repo.nextWriteMillis();
      await services.db.settings.put({
        ...existing,
        ...patch,
        id: 'singleton',
        clientUpdatedAt: ts,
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
      await services.db.courses.update(courseId, { ...normalizedPatch, clientUpdatedAt: ts });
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
        [services.db.courses, services.db.patterns, services.db.sessions, services.db.syncTombstones],
        async () => {
          const course = await services.db.courses.get(courseId);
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
      await services.db.transaction('rw', [services.db.courses], async () => {
        for (const c of activeCourses) {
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
    [activeCourses, reload, services, wakeSync],
  );

  const retirePattern = useCallback(
    async (patternId: number, effectiveTo: IsoDate) => {
      const ts = await services.repo.nextWriteMillis();
      await services.db.patterns.update(patternId, { effectiveTo, clientUpdatedAt: ts });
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
    async (date: IsoDate) => {
      const missing = SessionGenerator.draftsFor(
        patternModels,
        sessionModels,
        date,
        date,
        calendar,
      );
      if (missing.length === 0) return;
      const ts = await services.repo.nextWriteMillis();
      for (const draft of missing) {
        const m = draft.toSession();
        await services.db.sessions.add({
          cloudId: null,
          courseId: m.courseId,
          patternId: m.patternId,
          date: m.date,
          startHour: m.startHour,
          unitsPlanned: m.unitsPlanned,
          unitsMaskBits: m.unitsMask.bits,
          status: m.status,
          cancellationReason: m.cancellationReason,
          kind: m.kind,
          room: m.room,
          note: m.note,
          approvedAt: m.approvedAt,
          lastEditedAt: m.lastEditedAt,
          movedToSessionId: m.movedToSessionId,
          movedFromSessionId: m.movedFromSessionId,
          clientUpdatedAt: ts,
        });
      }
      await reload();
      wakeSync();
    },
    [calendar, patternModels, reload, services, sessionModels, wakeSync],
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
      courses: allCourseModels,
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
  }, [activeSemesterModel, allCourseModels, sessionModels, settings, showToast, today]);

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
    allCourses: courses,
    courseModels,
    allCourseModels,
    patterns,
    patternModels,
    sessions,
    sessionModels,
    settings,
    calendar,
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
    syncNow,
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
