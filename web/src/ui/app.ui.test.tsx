// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import {
  Glossary,
  RoomBooking,
  Semester,
  TermHint,
  UnitMask,
  type RolloverDecision,
  type TimetableBundle,
} from '../core';
import {
  createAttendanceRepo,
  createAttendoDb,
  createBackupService,
  type AuthState,
  type AuthStore,
  type CommunityStore,
  type TimetableStore,
} from '../data';
import { AttendoApp } from '../App';
import type { AppServices } from './AppContext';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

function createMockAuthStore(initial: AuthState): AuthStore & {
  setAuth: (next: AuthState) => void;
  callbackSpy: ReturnType<typeof vi.fn>;
} {
  let state: AuthState = initial;
  const listeners = new Set<(s: AuthState) => void>();
  const callbackSpy = vi.fn(async (_url: string) => {
    state = { status: 'authenticated', userId: 'user-gh-123' };
    for (const l of listeners) l(state);
    return { ok: true as const, userId: 'user-gh-123' };
  });

  return {
    callbackSpy,
    setAuth(next: AuthState) {
      state = next;
      for (const l of listeners) l(state);
    },
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    bootstrap: async () => state,
    signInWithGitHub: async () => ({ ok: true }),
    handleAuthCallback: callbackSpy,
    signOut: async () => {
      state = { status: 'signed_out', userId: null };
      for (const l of listeners) l(state);
    },
    resolveOwnerMismatchStartFresh: async () => {
      state = { status: 'authenticated', userId: state.userId ?? 'user-1' };
      for (const l of listeners) l(state);
      return state;
    },
    dispose: () => {},
  };
}

function createSampleBundle(): TimetableBundle {
  const bookings: RoomBooking[] = [
    new RoomBooking({
      dayOfWeek: 'MONDAY',
      startHour: 9,
      units: 2,
      room: 'C101',
      subject: 'CS301',
      section: 'CSE-A',
      faculty: 'DR_A',
      kind: 'LECTURE',
      batch: null,
    }),
    new RoomBooking({
      dayOfWeek: 'MONDAY',
      startHour: 9,
      units: 2,
      room: 'C102',
      subject: 'EL401',
      section: 'CSE-A',
      faculty: 'DR_B',
      kind: 'LECTURE',
      batch: null,
    }),
    new RoomBooking({
      dayOfWeek: 'TUESDAY',
      startHour: 14,
      units: 2,
      room: 'LAB1',
      subject: 'CS301',
      section: 'CSE-A',
      faculty: 'DR_A',
      kind: 'PRACTICAL',
      batch: 'A1',
    }),
    new RoomBooking({
      dayOfWeek: 'WEDNESDAY',
      startHour: 14,
      units: 2,
      room: 'LAB1',
      subject: 'CS301',
      section: 'CSE-A',
      faculty: 'DR_A',
      kind: 'PRACTICAL',
      batch: 'A2',
    }),
  ];

  return {
    sequence: 10,
    revision: 'rev-10',
    publishedAt: '2026-01-01T00:00:00Z',
    termHint: new TermHint(2026, 'EVEN', '2026-01-05', '2026-05-15'),
    stemExceptions: new Set(),
    recurringSaturdaySections: new Set(),
    migrations: [],
    subjects: new Glossary(
      new Map([
        ['CS301', 'Operating Systems'],
        ['EL401', 'Distributed Systems'],
      ]),
    ),
    faculty: new Glossary(
      new Map([
        ['DR_A', 'Dr. Ada'],
        ['DR_B', 'Dr. Babbage'],
      ]),
    ),
    bookings,
  };
}

function createTestServices(options: {
  authState?: AuthState;
  bundle?: TimetableBundle | null;
  realtimeDemandSpy?: ReturnType<typeof vi.fn>;
} = {}) {
  const db = createAttendoDb(`attendo-ui-test-${crypto.randomUUID()}`);
  const repo = createAttendanceRepo(db, { debounceMs: 5 });
  const authStore = createMockAuthStore(
    options.authState ?? { status: 'authenticated', userId: 'user-1' },
  );
  const bundle = options.bundle === undefined ? createSampleBundle() : options.bundle;

  const timetableStore: TimetableStore = {
    load: async () => bundle,
    getCurrent: () => bundle,
    refreshIfDue: async () => ({ kind: 'up_to_date', sequence: bundle?.sequence ?? 0 }),
    effectiveForSemester: () => bundle,
    evaluateRollover: async () => null,
    applyMigrationsIfNeeded: async () => ({
      appliedToSequence: bundle?.sequence ?? 0,
      appliedPlansCount: 0,
      summary: null,
    }),
    isMigrationNoticeDismissed: async () => true,
    dismissMigrationNotice: async () => {},
  };

  const backupService = createBackupService({ db });

  const realtimeDemandSpy = options.realtimeDemandSpy ?? vi.fn(async () => {});
  const communityStore: CommunityStore = {
    anchoredServerNowMs: () => Date.now(),
    undoDeadlineMs: (sent) => sent + 30_000,
    refreshFeed: async () => ({ observations: [], polls: [] }),
    enqueueReport: async () => 'outbox-1',
    enqueuePoll: async () => 'outbox-2',
    drainOutbox: async () => {},
    setRealtimeDemand: realtimeDemandSpy,
    handleVisibilityChange: async () => {},
    dispose: () => {},
  };

  const services: AppServices = {
    db,
    authStore,
    repo,
    syncEngine: null,
    timetableStore,
    backupService,
    communityStore,
    communityTransport: null,
  };

  return { services, db, repo, authStore, realtimeDemandSpy };
}

describe('Attendo Web Stage 3 UI', () => {
  it('1. gates unauthenticated users at /login and handles /auth/callback PKCE exchange', async () => {
    const { services, authStore } = createTestServices({
      authState: { status: 'signed_out', userId: null },
    });

    const { unmount } = render(
      <MemoryRouter initialEntries={['/']}>
        <AttendoApp services={services} todayOverride="2026-02-10" />
      </MemoryRouter>,
    );

    expect(await screen.findByRole('button', { name: /Sign in with GitHub/i })).toBeInTheDocument();
    expect(screen.getByText(/never stored or displayed/i)).toBeInTheDocument();
    unmount();

    render(
      <MemoryRouter initialEntries={['/auth/callback?code=pkce-xyz']}>
        <AttendoApp services={services} todayOverride="2026-02-10" />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(authStore.callbackSpy).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByText(/Set up your semester/i)).toBeInTheDocument();
  });

  it('2. renders 3-path onboarding when authenticated with 0 courses', async () => {
    const { services } = createTestServices();

    render(
      <MemoryRouter initialEntries={['/']}>
        <AttendoApp services={services} todayOverride="2026-02-10" />
      </MemoryRouter>,
    );

    expect(await screen.findByRole('heading', { name: /Set up your semester/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Add from timetable/i })).toBeInTheDocument();
    expect(screen.getByText(/Import Android \.json backup/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Check for synced data/i })).toBeInTheDocument();
  });

  it('3. computes exact BigInt 5999/8000 margin gauge failing 75% on Dashboard', async () => {
    const { services, db, repo } = createTestServices();
    const semId = await repo.createSemester({
      year: 2026,
      type: 'EVEN',
      startDate: '2026-01-05',
      endDate: '2026-05-15',
    });
    await db.settings.put({
      id: 'singleton',
      overallTargetBp: 7500,
      defaultTargetBp: 7500,
      termStart: '2026-01-05',
      termEnd: '2026-05-15',
      holidays: [],
      workingSaturdays: [],
      section: 'CSE-A',
      batch: 'A1',
      displayName: null,
      attendanceBasis: 'UNIVERSITY',
      joinedOn: null,
      clientUpdatedAt: 1,
      activeSemesterId: semId,
    });
    await db.settings.put({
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
      clientUpdatedAt: 1,
      activeSemesterId: semId,
    });
    const courseId = await repo.createCourse({
      semesterId: semId,
      code: 'CS301',
      name: 'Operating Systems',
      targetBasisPoints: 7500,
      colorArgb: 0xff8e95a0,
    });
    await repo.createPattern({
      courseId,
      dayOfWeek: 'MONDAY',
      startHour: 9,
      units: 2,
      kind: 'LECTURE',
      room: 'C101',
      effectiveFrom: '2026-01-05',
    });

    // 1000 sessions of 8h (9 AM..5 PM fits TimeGrid 9..18):
    // 749 full 8h (5992h) + 1 session 7/8h (5999h) + 250 absent 8h (2000h) = 5999/8000 exact!
    const bulk = [];
    for (let i = 0; i < 749; i++) {
      bulk.push({
        cloudId: null,
        courseId,
        patternId: null,
        date: '2026-02-01',
        startHour: 9,
        unitsPlanned: 8,
        unitsMaskBits: UnitMask.allPresent(8).bits,
        status: 'HELD' as const,
        cancellationReason: null,
        kind: 'LECTURE' as const,
        room: null,
        note: null,
        approvedAt: '2026-02-01T10:00:00Z',
        lastEditedAt: null,
        movedToSessionId: null,
        movedFromSessionId: null,
        clientUpdatedAt: 2,
      });
    }
    bulk.push({
      cloudId: null,
      courseId,
      patternId: null,
      date: '2026-02-02',
      startHour: 9,
      unitsPlanned: 8,
      unitsMaskBits: UnitMask.allPresent(7).bits,
      status: 'HELD' as const,
      cancellationReason: null,
      kind: 'LECTURE' as const,
      room: null,
      note: null,
      approvedAt: '2026-02-02T10:00:00Z',
      lastEditedAt: null,
      movedToSessionId: null,
      movedFromSessionId: null,
      clientUpdatedAt: 2,
    });
    for (let i = 0; i < 250; i++) {
      bulk.push({
        cloudId: null,
        courseId,
        patternId: null,
        date: '2026-02-03',
        startHour: 9,
        unitsPlanned: 8,
        unitsMaskBits: 0,
        status: 'HELD' as const,
        cancellationReason: null,
        kind: 'LECTURE' as const,
        room: null,
        note: null,
        approvedAt: '2026-02-03T10:00:00Z',
        lastEditedAt: null,
        movedToSessionId: null,
        movedFromSessionId: null,
        clientUpdatedAt: 2,
      });
    }
    await db.sessions.bulkAdd(bulk);

    render(
      <MemoryRouter initialEntries={['/']}>
        <AttendoApp services={services} todayOverride="2026-02-10" />
      </MemoryRouter>,
    );

    const matches = await screen.findAllByText(/5999\/8000 hours/i);
    expect(matches.length).toBeGreaterThanOrEqual(1);
    // Exact BigInt cross-multiplication: 5999/8000 is strictly below 75% -> needs 4h (6003/8004 = 75%)!
    expect(screen.getAllByText(/Attend next 4h to reach 75%/i).length).toBeGreaterThanOrEqual(1);
  });

  it('4. DayReview handles OTHER cancel note cleared on reopen, disabled-visible Split pills, and Term ended', async () => {
    const { services, db, repo } = createTestServices();
    const semId = await repo.createSemester({
      year: 2026,
      type: 'EVEN',
      startDate: '2026-01-05',
      endDate: '2026-05-15',
    });
    await db.settings.put({
      id: 'singleton',
      overallTargetBp: 7500,
      defaultTargetBp: 7500,
      termStart: '2026-01-05',
      termEnd: '2026-05-15',
      holidays: [],
      workingSaturdays: [],
      section: 'CSE-A',
      batch: 'A1',
      displayName: null,
      attendanceBasis: 'UNIVERSITY',
      joinedOn: null,
      clientUpdatedAt: 1,
      activeSemesterId: semId,
    });
    const courseId = await repo.createCourse({
      semesterId: semId,
      code: 'CS301',
      name: 'Operating Systems',
      targetBasisPoints: 7500,
      colorArgb: 0xff8e95a0,
    });
    await repo.createPattern({
      courseId,
      dayOfWeek: 'MONDAY',
      startHour: 9,
      units: 2,
      kind: 'LECTURE',
      room: 'C101',
      effectiveFrom: '2026-01-05',
    });
    const sessionId = await repo.createAdhocSession({
      courseId,
      date: '2026-02-10',
      startHour: 10,
      unitsPlanned: 2,
      kind: 'PRACTICAL',
      room: 'LAB1',
    });

    const { unmount } = render(
      <MemoryRouter initialEntries={['/day/2026-02-10']}>
        <AttendoApp services={services} todayOverride="2026-02-10" />
      </MemoryRouter>,
    );

    expect(await screen.findByText(/CS301 · Operating Systems/i)).toBeInTheDocument();
    // Open Cancel modal and select Something else + note
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));
    fireEvent.click(screen.getByLabelText(/Something else/i));
    fireEvent.change(screen.getByLabelText(/Optional note/i), {
      target: { value: 'Power outage' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Confirm cancel/i }));

    expect(await screen.findByText(/Note: Power outage/i)).toBeInTheDocument();
    // Split hour pills remain visible but disabled when cancelled
    const hour1Btn = screen.getByRole('button', { name: /Hour 1/i });
    expect(hour1Btn).toBeDisabled();

    // Reopen clears OTHER note
    fireEvent.click(screen.getByRole('button', { name: /^Reopen$/i }));
    await waitFor(async () => {
      const rec = await db.sessions.get(sessionId);
      expect(rec?.status).toBe('SCHEDULED');
      expect(rec?.note).toBeNull();
    });
    unmount();

    // Term ended day hides "+ Add an extra class"
    render(
      <MemoryRouter initialEntries={['/day/2026-05-20']}>
        <AttendoApp services={services} todayOverride="2026-05-20" />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/Term ended/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Add an extra class/i })).not.toBeInTheDocument();
  });

  it('5. Seed updates live range-merged clashes when electives and batches change', async () => {
    const { services } = createTestServices();

    render(
      <MemoryRouter initialEntries={['/seed']}>
        <AttendoApp services={services} todayOverride="2026-02-10" />
      </MemoryRouter>,
    );

    // Initially All batches selected -> needsBatchCheck alert + 2h merged clash on Mon 9 AM–11 AM
    expect(await screen.findByText(/Check your lab or tutorial batch/i)).toBeInTheDocument();
    expect(screen.getByText(/Clashes to check \(1\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Mon · 9.*11 AM/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Create 3 courses/i })).toBeInTheDocument();

    // Pick batch A1 -> needsBatchCheck alert disappears
    fireEvent.click(screen.getByRole('button', { name: /^A1$/i }));
    await waitFor(() => {
      expect(screen.queryByText(/Check your lab or tutorial batch/i)).not.toBeInTheDocument();
    });

    // Uncheck EL401 -> live clash disappears immediately
    const elCheckbox = screen.getByLabelText(/EL401/i);
    fireEvent.click(elCheckbox);
    await waitFor(() => {
      expect(screen.queryByText(/Clashes to check/i)).not.toBeInTheDocument();
    });
  });

  it('6. What-If simulator projects attendance without mutating IndexedDB', async () => {
    const { services, db, repo } = createTestServices();
    const semId = await repo.createSemester({
      year: 2026,
      type: 'EVEN',
      startDate: '2026-01-05',
      endDate: '2026-05-15',
    });
    await db.settings.put({
      id: 'singleton',
      overallTargetBp: 7500,
      defaultTargetBp: 7500,
      termStart: '2026-01-05',
      termEnd: '2026-05-15',
      holidays: [],
      workingSaturdays: [],
      section: 'CSE-A',
      batch: 'A1',
      displayName: null,
      attendanceBasis: 'UNIVERSITY',
      joinedOn: null,
      clientUpdatedAt: 1,
      activeSemesterId: semId,
    });
    const courseId = await repo.createCourse({
      semesterId: semId,
      code: 'CS301',
      name: 'Operating Systems',
      targetBasisPoints: 7500,
      colorArgb: 0xff8e95a0,
    });
    await repo.createPattern({
      courseId,
      dayOfWeek: 'MONDAY',
      startHour: 9,
      units: 2,
      kind: 'LECTURE',
      room: 'C101',
      effectiveFrom: '2026-01-05',
    });
    const sId = await repo.createAdhocSession({
      courseId,
      date: '2026-02-05',
      startHour: 10,
      unitsPlanned: 4,
      kind: 'LECTURE',
      room: 'C101',
    });
    await repo.approveSession(sId, UnitMask.allPresent(3).bits); // 3/4 = 75.00%

    render(
      <MemoryRouter initialEntries={[`/courses/${courseId}`]}>
        <AttendoApp services={services} todayOverride="2026-02-10" />
      </MemoryRouter>,
    );

    expect(await screen.findByText(/Instructor: Dr\. Ada/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /What-If simulator/i }));

    const missInput = await screen.findByLabelText(/Miss next hours/i);
    fireEvent.change(missInput, { target: { value: '2' } }); // 3/6 = 50.00%

    expect(await screen.findByText(/3\/6 hours/i)).toBeInTheDocument();
    expect(screen.getByText(/^50%$/i)).toBeInTheDocument();

    // IndexedDB remains completely untouched (still 1 session, 3/4)
    const allSessions = await db.sessions.toArray();
    expect(allSessions).toHaveLength(1);
    expect(allSessions[0]?.unitsMaskBits).toBe(UnitMask.allPresent(3).bits);
  });

  it('7. Settings info disclosures honor Show detailed explanations (default OFF)', async () => {
    const { services } = createTestServices();

    render(
      <MemoryRouter initialEntries={['/settings']}>
        <AttendoApp services={services} todayOverride="2026-02-10" />
      </MemoryRouter>,
    );

    const toggle = await screen.findByRole('switch', { name: /Show detailed explanations/i });
    expect(toggle).not.toBeChecked();
    expect(screen.queryByText(/stay expanded instead of requiring a tap/i)).not.toBeInTheDocument();

    // Tap info icon to reveal inline disclosure
    fireEvent.click(screen.getByRole('button', { name: /More info about Show detailed explanations/i }));
    expect(screen.getByText(/stay expanded instead of requiring a tap/i)).toBeInTheDocument();

    // Toggle switch ON -> stays expanded
    fireEvent.click(toggle);
    expect(toggle).toBeChecked();
  });

  it('8. Rooms gates communityStore.setRealtimeDemand(true/false) strictly on mount/unmount', async () => {
    const realtimeDemandSpy = vi.fn(async () => {});
    const { services } = createTestServices({ realtimeDemandSpy });

    const { unmount } = render(
      <MemoryRouter initialEntries={['/rooms?day=THU&hour=13']}>
        <AttendoApp services={services} todayOverride="2026-02-12" />
      </MemoryRouter>,
    );

    expect(await screen.findByRole('heading', { name: /^Rooms$/i })).toBeInTheDocument();
    expect(realtimeDemandSpy).toHaveBeenCalledWith(true);

    unmount();
    expect(realtimeDemandSpy).toHaveBeenCalledWith(false);
  });

  it('9. RolloverGate takes precedence over Dashboard and defers to Settings on Remind me later', async () => {
    const { services, repo } = createTestServices();
    await repo.createSemester({
      year: 2025,
      type: 'ODD',
      startDate: '2025-08-01',
      endDate: '2025-12-15',
    });

    const decision: RolloverDecision = {
      kind: 'RolloverRequired',
      current: new Semester({
        id: 1,
        year: 2025,
        type: 'ODD',
        startDate: '2025-08-01',
        endDate: '2025-12-15',
      }),
      bundled: new Semester({
        id: 0,
        year: 2026,
        type: 'EVEN',
        startDate: '2026-01-05',
        endDate: '2026-05-15',
      }),
    };

    render(
      <MemoryRouter initialEntries={['/']}>
        <AttendoApp
          services={services}
          todayOverride="2026-01-06"
          initialRolloverDecision={decision}
        />
      </MemoryRouter>,
    );

    const dialog = await screen.findByRole('dialog', { name: /New semester available/i });
    expect(dialog).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Export semester record \(PDF\)/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Export attendance \(CSV\)/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Export full backup \(JSON\)/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Remind me later/i }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /New semester available/i })).not.toBeInTheDocument();
    });
  });

  it('10. quarantines owner_mismatch behind gate and blocks rendering previous account data', async () => {
    const { services, repo } = createTestServices({
      authState: { status: 'owner_mismatch', userId: 'user-2', previousOwnerId: 'user-1' },
    });
    const semId = await repo.createSemester({
      year: 2026,
      type: 'EVEN',
      startDate: '2026-01-05',
      endDate: '2026-05-15',
    });
    await repo.createCourse({
      semesterId: semId,
      code: 'SECRET101',
      name: 'Other User Course',
      targetBasisPoints: 7500,
      colorArgb: 0xff8e95a0,
    });

    render(
      <MemoryRouter initialEntries={['/']}>
        <AttendoApp services={services} todayOverride="2026-02-10" />
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole('alertdialog', { name: /Different account data on this browser/i }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/SECRET101/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Export backup \(JSON\)/i })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Start fresh for this account/i }),
    ).toBeInTheDocument();
  });

  it('11. renders cloud-cleared paused banner with Export, Re-upload, and Sign out actions', async () => {
    const { services, db, repo } = createTestServices();
    const semId = await repo.createSemester({
      year: 2026,
      type: 'EVEN',
      startDate: '2026-01-05',
      endDate: '2026-05-15',
    });
    await repo.createCourse({
      semesterId: semId,
      code: 'CS301',
      name: 'Operating Systems',
      targetBasisPoints: 7500,
      colorArgb: 0xff8e95a0,
    });
    await db.syncState.put({
      id: 'singleton',
      ownerUserId: 'user-1',
      ownerTerminated: false,
      loggedOutEditsForUserId: null,
      cursor: 0,
      initialPushDone: false,
      lastSyncedAtMs: null,
      lastWriteMillis: 100,
      lastAccountPushedAt: null,
      lastAccountRemoteAt: null,
      cloudClearedPaused: true,
    });

    render(
      <MemoryRouter initialEntries={['/']}>
        <AttendoApp services={services} todayOverride="2026-02-10" />
      </MemoryRouter>,
    );

    expect(
      await screen.findByText(/Cloud attendance data deleted · Sync is paused/i),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Export backup \(JSON\)/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Re-upload to cloud/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Sign out & clear browser/i })).toBeInTheDocument();
  });

  it('12. picks directory instructor and supports manual fallback in CourseEditorPage', async () => {
    const { services, repo } = createTestServices();
    const semId = await repo.createSemester({
      year: 2026,
      type: 'EVEN',
      startDate: '2026-01-05',
      endDate: '2026-05-15',
    });
    const courseId = await repo.createCourse({
      semesterId: semId,
      code: 'CS301',
      name: 'Operating Systems',
      targetBasisPoints: 7500,
      colorArgb: 0xff8e95a0,
    });

    render(
      <MemoryRouter initialEntries={[`/courses/${courseId}/edit`]}>
        <AttendoApp services={services} todayOverride="2026-02-10" />
      </MemoryRouter>,
    );

    // Step 1: open faculty picker and pick an existing professor by code search
    const instructorTrigger = await screen.findByLabelText(/Instructor \(optional\)/i);
    fireEvent.click(instructorTrigger);
    const searchInput = await screen.findByLabelText(/Search faculty/i);
    fireEvent.change(searchInput, { target: { value: 'dr_a' } });
    fireEvent.click(await screen.findByRole('button', { name: /Dr\. Ada/i }));
    expect(instructorTrigger).toHaveTextContent(/Dr\. Ada/i);

    // Step 2: reopen picker, switch to "Not in the list? Add manually", enter custom name
    fireEvent.click(instructorTrigger);
    fireEvent.click(await screen.findByRole('button', { name: /Not in the list\? Add manually/i }));
    const manualInput = await screen.findByLabelText(/Instructor name/i);
    fireEvent.change(manualInput, { target: { value: 'Prof. Grace Hopper' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save$/i }));
    expect(instructorTrigger).toHaveTextContent(/Prof\. Grace Hopper/i);

    fireEvent.click(screen.getByRole('button', { name: /Save changes/i }));
    expect(await screen.findByText(/Instructor: Prof\. Grace Hopper/i)).toBeInTheDocument();
  });
});
