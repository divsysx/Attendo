import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  AcademicCalendar,
  AttendanceEngine,
  AttendanceStart,
  AttendanceWindow,
  ClassSession,
  Course,
  Percent,
  Semester,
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

export type ThemeMode = 'dark' | 'light';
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
  readonly courseModels: Course[];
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
  readonly syncNow: () => Promise<void>;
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
  readonly cancelOutboxItem: (id: string) => Promise<void>;
  readonly updateSettings: (patch: Partial<SettingsRecord>) => Promise<void>;
  readonly updateCourse: (
    courseId: number,
    patch: Partial<Pick<CourseRecord, 'name' | 'code' | 'targetBasisPoints' | 'archived'>>,
  ) => Promise<void>;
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
  readonly triggerPrintSemesterRecord: () => void;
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

  const supabase = createSupabaseFromEnv();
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

  // Test/preview Supabase auth shim: if `VITE_SUPABASE_URL` is configured, real Supabase handles PKCE;
  // otherwise allow E2E tests running against `vite preview` to inject a session via window hook
  // without ever weakening production auth when Supabase env vars are configured.
  const e2eSupabase =
    !supabase && typeof window !== 'undefined'
      ? (window as unknown as { __ATTENDO_E2E_SUPABASE__?: unknown }).__ATTENDO_E2E_SUPABASE__
      : null;

  const authStore: AuthStore = createAuthStore({
    supabase:
      (supabase ??
      e2eSupabase ??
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
    onBeforeSignOut: () => {
      syncEngine?.pause();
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

  const [otaNotice, setOtaNotice] = useState<OtaNoticeState | null>(null);
  const [pendingRollover, setPendingRollover] = useState<RolloverDecision | null>(
    initialRolloverDecision,
  );
  const [rolloverDeferred, setRolloverDeferred] = useState(false);

  const [theme, setThemeState] = useState<ThemeMode>(() => {
    const saved = readLocalStorage('attendo.theme');
    return saved === 'light' ? 'light' : 'dark';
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
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.theme = theme;
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) {
        meta.setAttribute('content', theme === 'dark' ? '#0B0D10' : '#F7F6F2');
      }
    }
    writeLocalStorage('attendo.theme', theme);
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
    const [semRows, courseRows, patternRows, sessionRows, settingsRow, syncRow, outboxRows] =
      await Promise.all([
        services.db.semesters.toArray(),
        services.db.courses.toArray(),
        services.db.patterns.toArray(),
        services.db.sessions.toArray(),
        services.db.settings.get('singleton'),
        services.db.syncState.get('singleton'),
        services.db.communityOutbox.toArray(),
      ]);

    setSemesters(semRows);
    setCourses(courseRows);
    setPatterns(patternRows);
    setSessions(sessionRows);
    setSettings(settingsRow ?? DEFAULT_SETTINGS);
    setOutbox(outboxRows);
    setLastSyncedAtMs(syncRow?.lastSyncedAtMs ?? null);

    const cursor = syncRow?.cursor ?? 0;
    const dirtyCount =
      semRows.filter((r) => (r.clientUpdatedAt ?? 0) > cursor).length +
      courseRows.filter((r) => (r.clientUpdatedAt ?? 0) > cursor).length +
      patternRows.filter((r) => (r.clientUpdatedAt ?? 0) > cursor).length +
      sessionRows.filter((r) => (r.clientUpdatedAt ?? 0) > cursor).length;
    setPendingChanges(dirtyCount);
    setLoadingData(false);
  }, [services.db]);

  const refreshCommunity = useCallback(async () => {
    if (!services.communityStore) return;
    try {
      const { observations: obs, polls: p } = await services.communityStore.refreshFeed();
      setObservations(obs);
      setPolls(p);
      if (services.communityTransport) {
        const [mineR, mineP, rep] = await Promise.all([
          services.communityTransport.myPendingReports().catch(() => []),
          services.communityTransport.myPolls().catch(() => []),
          services.communityTransport.myReputation().catch(() => null),
        ]);
        setMyReports(mineR);
        setMyPolls(mineP);
        setReputation(rep);
      }
      const outboxRows = await services.db.communityOutbox.toArray();
      setOutbox(outboxRows);
    } catch {
      // Keep cached state when offline
    }
  }, [services.communityStore, services.communityTransport, services.db]);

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

  // Bootstrap auth, data, and timetable
  useEffect(() => {
    const unsub = services.authStore.subscribe((next) => {
      setAuth(next);
    });
    setAuth(services.authStore.getState());

    void (async () => {
      await services.authStore.bootstrap();
      const loaded = await services.timetableStore.load();
      setTimetable(loaded);
      await reload();

      // Check OTA migrations & rollover if authenticated
      const semRows = await services.db.semesters.toArray();
      const settingsRow = await services.db.settings.get('singleton');
      const activeSem =
        semRows.find((s) => s.id === settingsRow?.activeSemesterId && !s.archived) ??
        semRows.find((s) => !s.archived) ??
        null;

      if (activeSem && !initialRolloverDecision) {
        const semModel = new Semester({
          id: activeSem.id ?? 0,
          year: activeSem.year,
          type: activeSem.type,
          startDate: activeSem.startDate,
          endDate: activeSem.endDate,
          archived: activeSem.archived,
        });
        const decision = await services.timetableStore.evaluateRollover(semModel);
        if (decision && decision.kind === 'RolloverRequired') {
          setPendingRollover(decision);
        }
      }

      if (settingsRow?.section) {
        const mig = await services.timetableStore.applyMigrationsIfNeeded({
          section: settingsRow.section,
          batch: settingsRow.batch,
        });
        if (mig.appliedPlansCount > 0 && mig.summary) {
          const key = `mig-${mig.appliedToSequence}`;
          const dismissed = await services.timetableStore.isMigrationNoticeDismissed(key);
          if (!dismissed) {
            setOtaNotice({ key, summary: mig.summary });
          }
          await reload();
        }
      }
    })();

    const handleOnline = () => {
      setSyncStatus('idle');
      void syncNow();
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
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', handleOnline);
        window.removeEventListener('offline', handleOffline);
      }
    };
  }, [initialRolloverDecision, reload, services, syncNow]);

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

  const courseModels = useMemo(
    () =>
      activeCourses.map(
        (c) =>
          new Course({
            id: c.id ?? 0,
            semesterId: c.semesterId,
            name: c.name,
            code: c.code,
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
      clientUpdatedAt: await services.repo.nextWriteMillis(),
    });

    setPendingRollover(null);
    setRolloverDeferred(false);
    await reload();
    showToast(`Started ${nextSem.type} ${nextSem.year}`);
  }, [activeSemester, pendingRollover, reload, services, showToast]);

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
    },
    [reload, services],
  );

  const updateCourse = useCallback(
    async (
      courseId: number,
      patch: Partial<Pick<CourseRecord, 'name' | 'code' | 'targetBasisPoints' | 'archived'>>,
    ) => {
      const ts = await services.repo.nextWriteMillis();
      await services.db.courses.update(courseId, { ...patch, clientUpdatedAt: ts });
      await reload();
    },
    [reload, services],
  );

  const retirePattern = useCallback(
    async (patternId: number, effectiveTo: IsoDate) => {
      const ts = await services.repo.nextWriteMillis();
      await services.db.patterns.update(patternId, { effectiveTo, clientUpdatedAt: ts });
      await reload();
    },
    [reload, services],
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
    },
    [calendar, patternModels, reload, services, sessionModels],
  );

  const cancelOutboxItem = useCallback(
    async (id: string) => {
      await services.db.communityOutbox.delete(id);
      await reload();
      showToast('Queued report cancelled');
    },
    [reload, services.db, showToast],
  );

  const triggerPrintSemesterRecord = useCallback(() => {
    if (typeof window !== 'undefined' && typeof window.print === 'function') {
      window.print();
    }
  }, []);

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
    syncNow,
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
    cancelOutboxItem,
    updateSettings,
    updateCourse,
    retirePattern,
    addPattern,
    ensureSessionsForDate,
    triggerPrintSemesterRecord,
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
