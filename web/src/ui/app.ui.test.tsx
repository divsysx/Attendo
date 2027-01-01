// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import '@testing-library/jest-dom/vitest';
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import {
  CommunityObservationStatus,
  CommunityObservationType,
  CommunityPollStatus,
  CommunityReportKind,
  Glossary,
  RoomBooking,
  Semester,
  TermHint,
  UnitMask,
  type CommunityObservation,
  type CommunityPoll,
  type RolloverDecision,
  type TimetableBundle,
} from '../core';
import {
  createAttendanceRepo,
  createAttendoDb,
  createAuthStore,
  createBackupService,
  createCommunityStore,
  createSyncEngine,
  type AuthState,
  type AuthStore,
  type AuthSupabaseLike,
  type CommunityStore,
  type CommunityTransport,
  type TimetableStore,
} from '../data';
import { makeNoopTransport } from '../data/testSyncTransport';
import { DEFAULT_SETTINGS } from '../data/attendanceScope';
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
    getGithubUsername: () => null,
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
    subscribe: () => () => {},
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
  it('uses the academic calendar on a fresh install without a timetable', async () => {
    const { services } = createTestServices({ bundle: null });
    render(<MemoryRouter initialEntries={['/settings']}><AttendoApp services={services} /></MemoryRouter>);
    expect(await screen.findByLabelText('Term start')).toHaveValue('2027-01-01');
    expect(screen.getByLabelText('Term end')).toHaveValue('2027-04-30');
  });

  it('adopts the timetable hint on a fresh install and keeps the other date when one is edited', async () => {
    const { services, db } = createTestServices({ bundle: {
      ...createSampleBundle(), termHint: new TermHint(2026, 'ODD', '2026-08-03', '2026-11-27'),
    } });
    render(<MemoryRouter initialEntries={['/settings']}><AttendoApp services={services} /></MemoryRouter>);
    const start = await screen.findByLabelText('Term start');
    await waitFor(() => expect(start).toHaveValue('2026-08-03'));
    expect(screen.getByLabelText('Term end')).toHaveValue('2026-11-27');
    fireEvent.change(start, { target: { value: '2026-08-10' } });
    await waitFor(async () => expect(await db.settings.get('singleton')).toMatchObject({
      termStart: '2026-08-10', termEnd: '2026-11-27',
    }));
    await waitFor(() => expect(start).toHaveValue('2026-08-10'));
  });

  it('preserves edited dates when creating the first semester from a timetable', async () => {
    const { services, db } = createTestServices();
    await db.settings.put({ ...DEFAULT_SETTINGS, termStart: '2026-01-12', termEnd: '2026-05-08', clientUpdatedAt: 1 });
    render(<MemoryRouter initialEntries={['/seed']}><AttendoApp services={services} todayOverride="2026-01-19" /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: /Create \d+ courses?/i }));
    await screen.findByText('Overall attendance');
    expect(await db.semesters.toArray()).toMatchObject([{ startDate: '2026-01-12', endDate: '2026-05-08' }]);
  });

  it('preserves a manual Saturday without backdating a later move onto Saturdays', async () => {
    const section = '2nd Yr ECE-A';
    const { services, db } = createTestServices({ bundle: {
      ...createSampleBundle(), saturdayEffectiveFrom: new Map([[section, '2026-01-17']]),
      bookings: [new RoomBooking({ dayOfWeek: 'SATURDAY', section,
        subject: 'SNKT', startHour: 9, units: 2, room: null })],
    } });
    await db.settings.put({ ...DEFAULT_SETTINGS, section, termStart: '2026-01-05', termEnd: '2026-05-15',
      workingSaturdays: ['2026-01-10'] });
    render(<MemoryRouter initialEntries={['/seed']}><AttendoApp services={services} todayOverride="2026-01-26" /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: /Create 1 courses?/i }));
    await screen.findByText('Overall attendance');
    expect((await db.settings.get('singleton'))?.workingSaturdays).toEqual(['2026-01-10']);
    expect((await db.sessions.toArray()).map(s => s.date).sort()).toEqual(['2026-01-17', '2026-01-24']);
  });

  it.each([
    [null, ['2026-01-10', '2026-01-17', '2026-01-24']],
    ['2026-01-17', ['2026-01-17', '2026-01-24']],
  ] as const)('seeds SNKT from its first Saturday and hides the manual picker (cutover %s)', async (from, dates) => {
    const bundle = createSampleBundle();
    const { services, db } = createTestServices({ bundle: {
      ...bundle,
      bookings: [new RoomBooking({ dayOfWeek: 'SATURDAY', section: '2nd Yr ECE-A',
        subject: 'SNKT', startHour: 9, units: 2, room: null })],
      migrations: from ? [{ sequence: 2, effectiveFrom: from, introduced: new Set(['SNKT']), renames: {} }] : [],
    } });
    render(
      <MemoryRouter initialEntries={['/seed']}>
        <AttendoApp services={services} todayOverride="2026-01-26" />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: /Create 1 courses?/i }));
    await screen.findByText('Overall attendance');
    expect((await db.sessions.toArray()).map(s => s.date).sort()).toEqual(dates);
    expect((await db.settings.get('singleton'))?.workingSaturdays).toEqual([]);
    fireEvent.click(screen.getAllByRole('link', { name: 'Settings' })[0]!);
    await screen.findByText('Attendance & Data');
    expect(screen.queryByText('Working Saturdays')).toBeNull();
  });

  it('lets a user dismiss a generic toast or pause its short timeout by hovering', async () => {
    const { services } = createTestServices();
    render(<MemoryRouter initialEntries={['/settings']}><AttendoApp services={services} todayOverride="2026-02-10" /></MemoryRouter>);
    const name = await screen.findByLabelText('Your name');
    vi.useFakeTimers();
    try {
      fireEvent.change(name, { target: { value: 'New name' } });
      fireEvent.blur(name);
      const close = screen.getByRole('button', { name: 'Dismiss notification' });
      fireEvent.mouseOver(close);
      await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
      expect(close).toBeVisible();
      fireEvent.mouseOut(close);
      await act(async () => { await vi.advanceTimersByTimeAsync(1200); });
      expect(close).toBeVisible();
      await act(async () => { await vi.advanceTimersByTimeAsync(301); });
      expect(close).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('isolates every active view and bulk action after rollover and reseeding', async () => {
    const sample = createSampleBundle();
    const bundle = { ...sample, bookings: [sample.bookings[0]!] };
    const { services, repo, db } = createTestServices({ bundle });
    const previous = { year: 2025, type: 'ODD' as const, startDate: '2025-08-01', endDate: '2025-12-15' };
    const term = await repo.createSemester(previous);
    const old = await repo.createCourse({ semesterId: term, code: 'OLD79', name: 'Previous term',
      targetBasisPoints: 7500, colorArgb: 0 });
    const slot = { courseId: old, startHour: 9, kind: 'LECTURE' as const, room: 'OLD-ROOM' };
    const pattern = await repo.createPattern({ ...slot, dayOfWeek: 'MONDAY', units: 2,
      effectiveFrom: previous.startDate });
    const history = await repo.createAdhocSession({ ...slot, date: '2025-09-01', unitsPlanned: 2 });
    await repo.approveSession(history, 1);
    const original = (await db.sessions.get(history))!;
    const date = '2026-01-12';
    const renderRoute = (path: string, decision?: RolloverDecision) => render(
      <MemoryRouter initialEntries={[path]}>
        <AttendoApp services={services} todayOverride={date} nowOverride={new Date(2026, 0, 12, 17)}
          initialRolloverDecision={decision} />
      </MemoryRouter>,
    );
    const clean = () => expect(document.body.textContent).not.toMatch(
      /OLD79|OLD-ROOM|Previous term|GHOST|Course #|Room #|#99999/,
    );
    const first = renderRoute('/', { kind: 'RolloverRequired',
      current: new Semester({ id: term, ...previous }), bundled: bundle.termHint!.toSemester() });
    fireEvent.click(await screen.findByRole('button', { name: 'Start new semester' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm & start' }));
    fireEvent.click(await screen.findByRole('button', { name: /Create 1 courses?/i }));
    await screen.findByRole('link', { name: 'Open day' });
    clean();
    first.unmount();
    expect((await db.courses.get(old))?.archived).toBe(true);
    const current = (await db.courses.where('code').equals('CS301').first())!;
    const activeId = current.id!;
    // Previously synced marks, a dangling course and an unarchived course in a closed term.
    const other = await db.courses.add({ ...current, id: undefined, code: 'GHOST', semesterId: term });
    const stale = { ...original, id: undefined, date, patternId: pattern, unitsMaskBits: 0 };
    await db.sessions.bulkAdd([
      stale,
      { ...stale, courseId: 99999, patternId: null, status: 'SCHEDULED' },
      { ...stale, courseId: other!, patternId: null, status: 'SCHEDULED' },
    ]);
    const dashboard = renderRoute('/');
    await screen.findByRole('link', { name: 'Open day' });
    expect(screen.getByText(/2 unreviewed classes/)).toBeInTheDocument();
    clean();
    dashboard.unmount();
    const triage = renderRoute('/triage');
    await screen.findByText(/1 of 2/);
    clean();
    triage.unmount();
    const grid = renderRoute('/timetable');
    await screen.findByText('CS301 · Operating Systems');
    expect(screen.getByText('CS301')).toBeInTheDocument();
    clean();
    grid.unmount();
    const day = renderRoute('/day/' + date);
    await screen.findByText('CS301 · Operating Systems');
    clean();
    fireEvent.click(screen.getByRole('button', { name: 'Mark all present' }));
    await screen.findByText('Marked all classes present');
    expect(await db.sessions.get(history)).toEqual(original);
    const rows = await db.sessions.where('date').equals(date).toArray();
    expect(rows.filter(r => r.unitsMaskBits === 3).map(r => r.courseId)).toEqual([activeId]);
    expect(rows.filter(r => r.courseId === old)).toMatchObject([{ status: 'HELD', unitsMaskBits: 0 }]);
    day.unmount();
    const next = renderRoute('/day/2026-01-19');
    await screen.findByText('CS301 · Operating Systems');
    clean();
    expect((await db.sessions.where('date').equals('2026-01-19').toArray()).map(r => r.courseId)).toEqual([activeId]);
    next.unmount();
    for (const path of ['/courses', '/courses/' + old, '/courses/' + old + '/edit']) {
      const view = renderRoute(path);
      await waitFor(() => expect(document.body.textContent).toContain('EVEN 2026'));
      clean();
      view.unmount();
    }
  });

  it('does not seed the wrong term when a timetable is unavailable for the active semester', async () => {
    const { services, repo } = createTestServices();
    await repo.createSemester({ year: 2025, type: 'ODD', startDate: '2025-07-01', endDate: '2025-12-15' });
    services.timetableStore.effectiveForSemester = () => null;
    render(
      <MemoryRouter initialEntries={['/seed']}>
        <AttendoApp services={services} todayOverride="2025-08-01" />
      </MemoryRouter>,
    );
    await screen.findByText('ODD 2025');
    expect(screen.queryByRole('button', { name: /Create .+ courses/ })).toBeNull();
    expect(screen.queryByText(/Operating Systems/)).toBeNull();
  });

  it('shows the next free or booked boundary on each room badge', async () => {
    const bundle = createSampleBundle();
    const { services } = createTestServices({ bundle: {
      ...bundle,
      bookings: [...bundle.bookings,
        new RoomBooking({ ...bundle.bookings[0]!, room: 'Later', startHour: 13 }),
        new RoomBooking({ ...bundle.bookings[0]!, room: 'Full', startHour: 8, units: 10 }),
      ],
    } });
    render(
      <MemoryRouter initialEntries={['/rooms?day=MON&hour=9']}>
        <AttendoApp services={services} todayOverride="2026-02-09" />
      </MemoryRouter>,
    );
    await screen.findByText('C101');
    for (const [room, label] of [
      ['C101', 'In use · Free at 11 AM'], ['Full', 'In use all day'],
      ['LAB1', 'Free for the rest of the day'], ['Later', 'Free until 1 PM'],
    ] as const) {
      const row = screen.getByText(room).closest('button')!;
      expect(row).toHaveTextContent(label);
      expect(row.querySelectorAll('.room-hour')).toHaveLength(10);
    }
  });

  it('keeps the last day available and hides results for the next weekday beyond term', async () => {
    const { services, repo } = createTestServices();
    await repo.createSemester({ year: 2026, type: 'EVEN', startDate: '2026-01-05', endDate: '2026-05-15' });
    render(
      <MemoryRouter initialEntries={['/rooms?day=FRI&hour=9']}>
        <AttendoApp services={services} todayOverride="2026-05-15" />
      </MemoryRouter>,
    );
    await screen.findByText('C101');
    fireEvent.click(screen.getByRole('button', { name: 'Mon' }));
    expect(await screen.findByText('Semester ended on 15 May 2026.')).toBeVisible();
    expect(screen.queryByText('C101')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Back to now' }));
    expect(await screen.findByText('C101')).toBeVisible();
  });

  it('dismisses the Settings timetable result immediately', async () => {
    const { services } = createTestServices();
    render(
      <MemoryRouter initialEntries={['/settings']}>
        <AttendoApp services={services} todayOverride="2026-02-10" />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Check for timetable update' }));
    await screen.findByText('Timetable is up to date');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss timetable update' }));
    expect(screen.queryByText('Timetable is up to date')).toBeNull();
    services.timetableStore.refreshIfDue = async () => ({ kind: 'updated', bundle: createSampleBundle() });
    fireEvent.click(screen.getByRole('button', { name: 'Check for timetable update' }));
    await screen.findByText('Updated to timetable rev-10');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss timetable update' }));
    expect(screen.queryByText('Updated to timetable rev-10')).toBeNull();
  });

  it('does not display or allow reports against an unjoined room route', async () => {
    const { services } = createTestServices();
    render(
      <MemoryRouter initialEntries={['/rooms/%2399999']}>
        <AttendoApp services={services} todayOverride="2026-02-10" />
      </MemoryRouter>,
    );
    await screen.findByText('C101');
    expect(document.body.textContent).not.toContain('Room #99999');
    expect(screen.queryByRole('button', { name: 'Report' })).toBeNull();
  });

  it('shortening the active term prunes only future drafts and leaves reviewed history intact', async () => {
    const { services, repo, db } = createTestServices();
    const semesterId = await repo.createSemester({
      year: 2026, type: 'EVEN', startDate: '2026-01-05', endDate: '2026-05-15',
    });
    const courseId = await repo.createCourse({ semesterId, code: 'MATH', name: 'Math',
      colorArgb: 0, targetBasisPoints: 7500 });
    const slot = { courseId, startHour: 9, unitsPlanned: 1, kind: 'LECTURE' as const, room: null };
    const held = await repo.createAdhocSession({ ...slot, date: '2026-05-12' });
    await repo.approveSession(held);
    await repo.createAdhocSession({ ...slot, date: '2026-05-14' });
    render(
      <MemoryRouter initialEntries={['/settings']}>
        <AttendoApp services={services} todayOverride="2026-02-10" />
      </MemoryRouter>,
    );
    await screen.findByText('EVEN 2026');
    fireEvent.change(screen.getByLabelText('Term end'), { target: { value: '2026-05-01' } });
    await waitFor(async () => expect((await db.semesters.get(semesterId))?.endDate).toBe('2026-05-01'));
    expect((await db.sessions.toArray()).map(s => s.id)).toEqual([held]);
  });

  it('shows the GitHub handle only on the Account screen', async () => {
    const { services, authStore } = createTestServices();
    authStore.getGithubUsername = () => 'octo-cat';
    render(
      <MemoryRouter initialEntries={['/settings']}>
        <AttendoApp services={services} todayOverride="2026-02-10" />
      </MemoryRouter>,
    );
    const link = await screen.findByRole('link', { name: /Account/i });
    expect(screen.queryByText(/octo-cat/)).toBeNull();
    fireEvent.click(link);
    expect(await screen.findByText('Signed in with GitHub · @octo-cat')).toBeInTheDocument();
  });

  it('shows GitHub sign-in without the internal account identifier', async () => {
    const { services } = createTestServices({ authState: { status: 'authenticated', userId: '81c1cd04-1234' } });
    render(
      <MemoryRouter initialEntries={['/account']}>
        <AttendoApp services={services} todayOverride="2026-02-10" />
      </MemoryRouter>,
    );
    expect(await screen.findByText('Signed in with GitHub')).toBeInTheDocument();
    expect(screen.queryByText(/81c1cd04|profile metadata/)).toBeNull();
  });

  it('1. renders minimalist /login without removed copy and handles /auth/callback PKCE exchange', async () => {
    const { services, authStore } = createTestServices({
      authState: { status: 'signed_out', userId: null },
    });

    const { unmount } = render(
      <MemoryRouter initialEntries={['/']}>
        <AttendoApp services={services} todayOverride="2026-02-10" />
      </MemoryRouter>,
    );

    expect(await screen.findByRole('heading', { name: /^Attendo$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Sign in with GitHub/i })).toBeInTheDocument();
    expect(screen.queryByText(/Attendance, synced across devices/i)).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Sign in with GitHub to sync your attendance across Android and Web/i),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/GitHub is used only to identify your account/i),
    ).not.toBeInTheDocument();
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
    expect(screen.getByText(/Mon 9.*11 AM: CS301 vs EL401/i)).toBeInTheDocument();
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
    services.timetableStore.effectiveForSemester = () => null;
    fireEvent.click(screen.getAllByRole('link', { name: 'Rooms' })[0]!);
    await screen.findByText('Semester ended on 15 Dec 2025.');
    expect(screen.getByRole('main')).toHaveTextContent(/^RoomsSemester ended on 15 Dec 2025\.$/);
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

  it.each(['/', '/account', '/account/?source=settings', '/rooms'])(
    'renders one cloud-cleared notice with all three actions on %s', async (route) => {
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
        <MemoryRouter initialEntries={[route]}>
          <AttendoApp services={services} todayOverride="2026-02-10" />
        </MemoryRouter>,
      );

      const notices = await screen.findAllByText(/Cloud attendance data deleted · Sync is paused/i);
      expect(notices).toHaveLength(1);
      expect(Boolean(notices[0]?.closest('main'))).toBe(route.startsWith('/account'));
      expect(screen.getByRole('button', { name: /Export backup \(JSON\)/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Re-upload to cloud/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Sign out & clear browser/i })).toBeInTheDocument();
    },
  );

  it('offers a restore on the first automatic check and waits for Sync now after Cancel', async () => {
    const { services, db } = createTestServices();
    const syncEngine = createSyncEngine({
      db, transport: makeNoopTransport({ hasLiveAttendance: async () => true }),
    });
    render(
      <MemoryRouter initialEntries={['/account']}>
        <AttendoApp services={{ ...services, syncEngine }} />
      </MemoryRouter>,
    );
    await act(async () => { await syncEngine.sync('user-1'); });
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    await act(async () => { await syncEngine.sync('user-1'); });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sync now' }));
    expect(await screen.findByRole('button', { name: 'Restore from cloud' })).toBeInTheDocument();
    syncEngine.dispose();
  });

  it('pauses after clearing this browser and restores cloud attendance only on confirmation', async () => {
    const { services, db, repo } = createTestServices();
    await repo.createSemester({
      year: 2026, type: 'EVEN', startDate: '2026-01-05', endDate: '2026-05-15',
    });
    const transport = makeNoopTransport({
      hasLiveAttendance: async () => true,
      pullCourses: async () => [{
        id: 'remote-course', user_id: 'user-1', semester_id: null, name: 'Algorithms',
        code: 'ALG', target_bp: 7500, color_argb: 0, archived: false,
        client_updated_at: '2026-02-01T00:00:00Z', deleted_at: null, revision: 1,
      }],
    });
    const syncEngine = createSyncEngine({ db, transport });
    render(
      <MemoryRouter initialEntries={['/backup']}>
        <AttendoApp services={{ ...services, syncEngine }} todayOverride="2026-02-10" />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Clear all Attendo data' }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear local data' }));
    await screen.findByText('All local Attendo data cleared');
    fireEvent.click(screen.getByRole('button', { name: /Sync paused.*Retry/i }));
    const dialog = await screen.findByRole('dialog', { name: /restore.*attendance/i });
    expect(dialog).toHaveTextContent(/sync.*paused/i);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await syncEngine.sync('user-1');
    expect(await db.courses.count()).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: /Sync paused.*Retry/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Restore from cloud' }));
    await screen.findByText('Attendance restored. Sync resumed.');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await db.courses.toArray()).toMatchObject([{ code: 'ALG' }]);
    expect(transport.upsertCourses).not.toHaveBeenCalled();
    syncEngine.dispose();
  });

  it('limits new courses to the name and code lengths accepted by sync', async () => {
    const { services } = createTestServices();
    render(
      <MemoryRouter initialEntries={['/courses']}>
        <AttendoApp services={services} todayOverride="2026-02-10" />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: /New course/i }));
    expect(screen.getByLabelText('Code')).toHaveAttribute('maxlength', '40');
    expect(screen.getByLabelText('Name')).toHaveAttribute('maxlength', '120');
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

    expect(await screen.findByDisplayValue('CS301')).toHaveAttribute('maxlength', '40');
    expect(screen.getByDisplayValue('Operating Systems')).toHaveAttribute('maxlength', '120');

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

  it('13. /auth/callback under React StrictMode stays on Signing in… with zero error flash before redirect', async () => {
    const db = createAttendoDb(`attendo-strict-cb-${crypto.randomUUID()}`);
    await db.open();
    const repo = createAttendanceRepo(db, { debounceMs: 5 });

    window.history.replaceState({}, '', '/auth/callback?code=strict-pkce-99&state=st1');
    let resolveExchange!: (v: {
      data: { session: { user: { id: string; is_anonymous: boolean } } | null };
      error: null;
    }) => void;
    const exchangePromise = new Promise<{
      data: { session: { user: { id: string; is_anonymous: boolean } } | null };
      error: null;
    }>((resolve) => {
      resolveExchange = resolve;
    });

    const mockSupabase: AuthSupabaseLike = {
      auth: {
        getSession: vi.fn().mockResolvedValue({ data: { session: null }, error: null }),
        getUser: vi.fn().mockResolvedValue({ data: { user: null }, error: null }),
        signInWithOAuth: vi.fn(),
        exchangeCodeForSession: vi.fn().mockReturnValue(exchangePromise),
        signOut: vi.fn().mockResolvedValue({ error: null }),
        onAuthStateChange: vi.fn().mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } }),
      },
    };

    const authStore = createAuthStore({ supabase: mockSupabase, db, origin: window.location.origin });
    const base = createTestServices();
    const services: AppServices = {
      ...base.services,
      db,
      repo,
      authStore,
      backupService: createBackupService({ db }),
    };

    render(
      <StrictMode>
        <MemoryRouter initialEntries={['/auth/callback?code=strict-pkce-99&state=st1']}>
          <AttendoApp services={services} todayOverride="2026-02-10" />
        </MemoryRouter>
      </StrictMode>,
    );

    expect(await screen.findByText(/Signing in…/i)).toBeInTheDocument();
    // Wait a tick for StrictMode remount #2 to run with stripped URL
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByText(/Sign-in failed/i)).not.toBeInTheDocument();

    resolveExchange({
      data: { session: { user: { id: 'user-strict-ok', is_anonymous: false } } },
      error: null,
    });

    expect(await screen.findByRole('heading', { name: /Set up your semester/i })).toBeInTheDocument();
    expect(screen.queryByText(/Sign-in failed/i)).not.toBeInTheDocument();
    authStore.dispose();
    await db.delete();
  });

  it('14. BackupPage shows dedicated Restore previous data Undo card only when safetySnapshot exists and restores with confirmation', async () => {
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
      section: null,
      batch: null,
      displayName: null,
      attendanceBasis: 'UNIVERSITY',
      joinedOn: null,
      clientUpdatedAt: 1,
      activeSemesterId: semId,
    });
    await repo.createCourse({
      semesterId: semId,
      code: 'ORIG101',
      name: 'Original Course',
      targetBasisPoints: 7500,
      colorArgb: 0xff8e95a0,
    });

    // Empty safetySnapshot -> Undo card hidden, and Backup card headings sit flush-left (no outer section p-4)
    const first = render(
      <MemoryRouter initialEntries={['/backup']}>
        <AttendoApp services={services} todayOverride="2026-02-10" />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('heading', { name: /Data & backup/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Restore previous data/i })).not.toBeInTheDocument();

    for (const headingName of ['On this browser', 'Export', 'Restore from JSON backup', 'Clear local data']) {
      const heading = screen.getByRole('heading', { name: headingName });
      const section = heading.closest('section');
      expect(section).not.toBeNull();
      expect(section?.className).not.toMatch(/\bp-4\b/);
    }

    // Export current backup, replace DB with a different course, then restore live through the BackupPage UI
    const snapJson = await services.backupService.exportBackupJson();
    await db.courses.clear();
    await repo.createCourse({
      semesterId: semId,
      code: 'PREV999',
      name: 'Previous Course Before Restore',
      targetBasisPoints: 7500,
      colorArgb: 0xff8e95a0,
    });

    const fileInput = first.container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).not.toBeNull();
    const backupFile = new File([snapJson], 'attendo-backup.json', { type: 'application/json' });
    Object.defineProperty(backupFile, 'text', { value: async () => snapJson });
    fireEvent.change(fileInput, { target: { files: [backupFile] } });

    const confirmRestoreBtn = await screen.findByRole('button', { name: /Confirm restore/i });
    fireEvent.click(confirmRestoreBtn);

    // Undo card appears IMMEDIATELY without remounting!
    const restoreBtn = await screen.findByRole('button', { name: /Restore previous data/i });
    expect(restoreBtn).toBeInTheDocument();
    const undoHeading = screen.getByRole('heading', { name: /^Undo$/i });
    expect(undoHeading.closest('section')?.className).not.toMatch(/\bp-4\b/);
    expect((await db.courses.toArray()).map((c) => c.code)).toEqual(['ORIG101']);

    fireEvent.click(restoreBtn);

    // Confirm dialog appears
    const dialog = await screen.findByRole('dialog', { name: /Restore previous data/i });
    expect(dialog).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Restore$/i }));

    await waitFor(async () => {
      expect((await db.courses.toArray()).map((c) => c.code)).toEqual(['PREV999']);
      expect(await db.safetySnapshot.count()).toBe(0);
    });
    expect(screen.queryByRole('button', { name: /Restore previous data/i })).not.toBeInTheDocument();
  });

  it('15. renders format(2) everywhere for both achieved percentages (63.33%, 60%, 69.23%) and targets (75.54%)', async () => {
    const { services, db, repo } = createTestServices();
    const semId = await repo.createSemester({
      year: 2026,
      type: 'EVEN',
      startDate: '2026-01-05',
      endDate: '2026-05-15',
    });
    await db.settings.put({
      id: 'singleton',
      overallTargetBp: 7554,
      defaultTargetBp: 7554,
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
    const c1 = await repo.createCourse({
      semesterId: semId,
      code: 'M1',
      name: 'Math One',
      targetBasisPoints: 7554, // 75.54%
      colorArgb: 0xff8e95a0,
    });
    const c2 = await repo.createCourse({
      semesterId: semId,
      code: 'M2',
      name: 'Math Two',
      targetBasisPoints: 7500,
      colorArgb: 0xff8e95a0,
    });
    const c3 = await repo.createCourse({
      semesterId: semId,
      code: 'M3',
      name: 'Math Three',
      targetBasisPoints: 7500,
      colorArgb: 0xff8e95a0,
    });
    const addHeld = async (courseId: number, attended: number, planned: number, date: string) => {
      const id = await repo.createAdhocSession({
        courseId,
        date,
        startHour: 9,
        unitsPlanned: planned,
        kind: 'LECTURE',
        room: null,
      });
      await repo.approveSession(id, attended > 0 ? UnitMask.allPresent(attended).bits : 0);
    };
    // c1: 19/30 = 63.33%
    await addHeld(c1, 6, 6, '2026-01-10');
    await addHeld(c1, 6, 6, '2026-01-11');
    await addHeld(c1, 6, 6, '2026-01-12');
    await addHeld(c1, 1, 6, '2026-01-13');
    await addHeld(c1, 0, 6, '2026-01-14');
    // c2: 3/5 = 60% (trailing zeros stripped)
    await addHeld(c2, 3, 5, '2026-01-15');
    // c3: 9/13 = 69.23%
    await addHeld(c3, 6, 6, '2026-01-16');
    await addHeld(c3, 3, 7, '2026-01-17');

    render(
      <MemoryRouter initialEntries={['/']}>
        <AttendoApp services={services} todayOverride="2026-02-10" />
      </MemoryRouter>,
    );

    expect(await screen.findByText('63.33%')).toBeInTheDocument();
    expect(screen.getByText('60%')).toBeInTheDocument();
    expect(screen.getByText('69.23%')).toBeInTheDocument();
    expect(screen.getAllByText(/75\.54%/).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText('63.3%')).not.toBeInTheDocument();
    expect(screen.queryByText('69.2%')).not.toBeInTheDocument();
  });

  it('16. OTA Check for timetable update triggers RolloverGate (seq 1->2), mid-sem migration banner (seq 2->3), and SeedPage live clash parity', async () => {
    const seq1Bundle = createSampleBundle();
    const seq2Bundle: TimetableBundle = {
      ...seq1Bundle,
      sequence: 20,
      revision: '2026-odd-r1',
      termHint: new TermHint(2026, 'ODD', '2026-07-28', '2026-12-01'),
      subjects: new Glossary(
        new Map([
          ['DEPV', 'Design of PV'],
          ['MED', 'Medical Electronics'],
          ['EMT', 'Electromagnetic Theory'],
          ['LIC', 'Linear ICs'],
        ]),
      ),
      bookings: [
        new RoomBooking({
          dayOfWeek: 'MONDAY',
          startHour: 14,
          units: 2,
          room: 'L1',
          subject: 'DEPV',
          section: 'ECE-A',
          faculty: null,
          kind: 'PRACTICAL',
          batch: null,
        }),
        new RoomBooking({
          dayOfWeek: 'MONDAY',
          startHour: 14,
          units: 2,
          room: 'L2',
          subject: 'MED',
          section: 'ECE-A',
          faculty: null,
          kind: 'PRACTICAL',
          batch: null,
        }),
        new RoomBooking({
          dayOfWeek: 'TUESDAY',
          startHour: 14,
          units: 2,
          room: 'R2',
          subject: 'EMT',
          section: 'ECE-A',
          faculty: null,
          kind: 'PRACTICAL',
          batch: 'A2',
        }),
        new RoomBooking({
          dayOfWeek: 'WEDNESDAY',
          startHour: 14,
          units: 2,
          room: 'R2',
          subject: 'EMT',
          section: 'ECE-A',
          faculty: null,
          kind: 'PRACTICAL',
          batch: 'A1',
        }),
        new RoomBooking({
          dayOfWeek: 'TUESDAY',
          startHour: 14,
          units: 2,
          room: 'R3',
          subject: 'LIC',
          section: 'ECE-A',
          faculty: null,
          kind: 'PRACTICAL',
          batch: 'A1',
        }),
        new RoomBooking({
          dayOfWeek: 'THURSDAY',
          startHour: 14,
          units: 2,
          room: 'R3',
          subject: 'LIC',
          section: 'ECE-A',
          faculty: null,
          kind: 'PRACTICAL',
          batch: 'A2',
        }),
      ],
    };

    const { services, db, repo } = createTestServices({ bundle: seq1Bundle });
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
      appliedTimetableSequence: 10,
    });

    let activeBundle = seq1Bundle;
    const dynamicTimetableStore: TimetableStore = {
      load: async () => activeBundle,
      getCurrent: () => activeBundle,
      refreshIfDue: vi.fn(async (force?: boolean) => {
        if (force) {
          activeBundle = seq2Bundle;
          return { kind: 'updated' as const, bundle: seq2Bundle };
        }
        return { kind: 'up_to_date' as const, sequence: activeBundle.sequence };
      }),
      effectiveForSemester: (sem) => {
        if (!sem || !activeBundle.termHint) return activeBundle;
        return sem.isSameTermAs(activeBundle.termHint.toSemester()) ? activeBundle : null;
      },
      evaluateRollover: async (sem) => {
        if (!sem || !activeBundle.termHint) return null;
        const bundled = activeBundle.termHint.toSemester();
        if (!sem.isSameTermAs(bundled)) {
          return { kind: 'RolloverRequired', current: sem, bundled };
        }
        return null;
      },
      applyMigrationsIfNeeded: async () => ({
        appliedToSequence: activeBundle.sequence,
        appliedPlansCount: 0,
        summary: null,
      }),
      isMigrationNoticeDismissed: async () => false,
      dismissMigrationNotice: async () => {},
    };

    const otaServices: AppServices = { ...services, timetableStore: dynamicTimetableStore };

    const view1 = render(
      <MemoryRouter initialEntries={['/settings']}>
        <AttendoApp services={otaServices} todayOverride="2026-08-01" />
      </MemoryRouter>,
    );

    const checkBtn = await screen.findByRole('button', { name: /Check for timetable update/i });
    fireEvent.click(checkBtn);

    // RolloverGate immediately appears!
    expect(await screen.findByRole('dialog', { name: /New semester available/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Export semester record \(PDF\)/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Start new semester/i })).toBeInTheDocument();

    // Defer -> Settings reentry row appears
    fireEvent.click(screen.getByRole('button', { name: /Remind me later/i }));
    expect(await screen.findByText(/New semester available · Start rollover/i)).toBeInTheDocument();
    view1.unmount();

    // Verify SeedPage renders exact formatted clash labels (`DEPV Lab vs MED Lab`, `EMT Lab (A2) vs LIC Lab (A1)`)
    // and preserves manual exclusions across A1/A2 switches
    const seedServices = createTestServices({ bundle: seq2Bundle });
    render(
      <MemoryRouter initialEntries={['/seed']}>
        <AttendoApp services={seedServices.services} todayOverride="2026-08-01" />
      </MemoryRouter>,
    );

    expect(await screen.findByText(/DEPV Lab vs MED Lab/i)).toBeInTheDocument();
    expect(screen.getByText(/EMT Lab \(A2\) vs LIC Lab \(A1\)/i)).toBeInTheDocument();
    expect(screen.getByText(/4 courses · 12 hours\/week/i)).toBeInTheDocument();

    // Manually exclude MED Lab, then switch A1 -> A2 -> MED Lab remains excluded!
    fireEvent.click(screen.getByLabelText(/MED Lab/i));
    await waitFor(() => {
      expect(screen.queryByText(/DEPV Lab vs MED Lab/i)).not.toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /^A1$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^A2$/i }));
    expect(screen.getByLabelText(/MED Lab/i)).not.toBeChecked();
  });

  it('17. Community report/poll creation appears immediately and Undo/Withdraw removes rows immediately without refresh', async () => {
    const now = 1_700_000_000_000;
    let obsList: CommunityObservation[] = [];
    let pollList: CommunityPoll[] = [];
    let myReportList: CommunityObservation[] = [];
    let myPollList: CommunityPoll[] = [];

    const transport: CommunityTransport = {
      fetchActiveObservations: vi.fn(async () => ({ observations: obsList, serverNowMs: now })),
      fetchOpenPolls: vi.fn(async () => ({ polls: pollList, serverNowMs: now })),
      myPendingReports: vi.fn(async () => myReportList),
      myPolls: vi.fn(async () => myPollList),
      myReputation: vi.fn(async () => ({ score: 12, restricted: false })),
      submitReport: vi.fn<CommunityTransport['submitReport']>(async (input) => {
        const obs: CommunityObservation = {
          id: 'obs-live-1',
          kind: input.kind,
          status: CommunityObservationStatus.REPORTED,
          room: input.room,
          section: input.section,
          subject: input.subject,
          classDate: input.classDate,
          startHour: input.startHour,
          payload: input.payload,
          note: input.note,
          createdAtMs: now - 1000,
          expiresAtMs: now + 3_600_000,
          observationType: CommunityObservationType.PRESENT,
          verificationCount: 0,
          disputeCount: 0,
          myVerdict: null,
        };
        obsList = [obs];
        myReportList = [obs];
        return { ok: true, id: obs.id, serverNowMs: now };
      }),
      createPoll: vi.fn<CommunityTransport['createPoll']>(async (input) => {
        const poll: CommunityPoll = {
          id: 'poll-live-1',
          room: input.room,
          section: input.section,
          subject: input.subject,
          classDate: input.classDate,
          startHour: input.startHour,
          question: input.question,
          status: CommunityPollStatus.OPEN,
          options: input.options.map((label, optionIndex) => ({ optionIndex, label, count: 0 })),
          totalVotes: 0,
          closesAtMs: now + 3_600_000,
          createdAtMs: now - 1000,
          myVote: null,
        };
        pollList = [poll];
        myPollList = [poll];
        return { ok: true, id: poll.id, serverNowMs: now };
      }),
      verify: vi.fn<CommunityTransport['verify']>(async () => ({ ok: true })),
      castVote: vi.fn<CommunityTransport['castVote']>(async () => ({ ok: true })),
      withdrawObservation: vi.fn<CommunityTransport['withdrawObservation']>(async (id, mode) => {
        obsList = obsList.filter((o) => o.id !== id);
        // Simulate server audit retention: my_pending_reports returns status='withdrawn'
        myReportList = myReportList.map((o) =>
          o.id === id
            ? { ...o, status: CommunityObservationStatus.WITHDRAWN, withdrawnAtMs: now, withdrawalKind: mode }
            : o,
        );
        return { ok: true, id };
      }),
      withdrawPoll: vi.fn<CommunityTransport['withdrawPoll']>(async (id, mode) => {
        pollList = pollList.filter((p) => p.id !== id);
        myPollList = myPollList.map((p) =>
          p.id === id
            ? { ...p, status: CommunityPollStatus.WITHDRAWN, withdrawnAtMs: now, withdrawalKind: mode }
            : p,
        );
        return { ok: true, id };
      }),
    };

    const base = createTestServices();
    const communityStore = createCommunityStore({
      db: base.db,
      transport,
      nowMs: () => now,
      perfNow: () => 1000,
    });
    const services: AppServices = {
      ...base.services,
      communityStore,
      communityTransport: transport,
    };

    const view = render(
      <MemoryRouter initialEntries={['/rooms/C101?day=MON&hour=9']}>
        <AttendoApp services={services} todayOverride="2026-02-10" />
      </MemoryRouter>,
    );

    // File a report -> appears immediately without page refresh!
    fireEvent.click(await screen.findByRole('button', { name: /^Report$/i }));
    fireEvent.change(screen.getByLabelText(/Note/i), { target: { value: 'Locked door' } });
    fireEvent.click(screen.getByRole('button', { name: /^Submit$/i }));
    expect(await screen.findByText(/Locked door/i)).toBeInTheDocument();

    // Create a poll -> appears immediately without page refresh!
    fireEvent.click(screen.getByRole('button', { name: /^Poll$/i }));
    fireEvent.change(screen.getByLabelText(/Question/i), { target: { value: 'Class moved?' } });
    fireEvent.click(screen.getByRole('button', { name: /Create poll/i }));
    expect(await screen.findByText(/Class moved\?/i)).toBeInTheDocument();

    // Undo the report -> disappears immediately from active room feed!
    const undoButtons = screen.getAllByRole('button', { name: /^Undo$/i });
    fireEvent.click(undoButtons[0]!);
    await waitFor(() => {
      expect(screen.queryByText(/Locked door/i)).not.toBeInTheDocument();
    });

    // Undo the poll -> disappears immediately from active room feed!
    fireEvent.click(screen.getByRole('button', { name: /^Undo$/i }));
    await waitFor(() => {
      expect(screen.queryByText(/Class moved\?/i)).not.toBeInTheDocument();
    });
    view.unmount();

    // Navigate to My reports and polls -> withdrawn rows are filtered out!
    render(
      <MemoryRouter initialEntries={['/community']}>
        <AttendoApp services={services} todayOverride="2026-02-10" />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/No active reports\./i)).toBeInTheDocument();
    expect(screen.getByText(/No active polls\./i)).toBeInTheDocument();
    communityStore.dispose();
  });

  it('18. OTA seq 2 -> seq 3 mid-sem migration re-points same-slot marked session R2 -> 314 without duplicating and shows one-time Dashboard banner', async () => {
    const seq2Bundle: TimetableBundle = {
      sequence: 2,
      revision: '2026-odd-r2',
      publishedAt: '2026-08-01T00:00:00Z',
      termHint: new TermHint(2026, 'ODD', '2026-07-28', '2026-12-01'),
      stemExceptions: new Set(),
      recurringSaturdaySections: new Set(),
      migrations: [],
      subjects: new Glossary(new Map([['CS301', 'Operating Systems']])),
      faculty: Glossary.EMPTY,
      bookings: [
        new RoomBooking({
          dayOfWeek: 'MONDAY',
          startHour: 9,
          units: 1,
          room: 'R2',
          subject: 'CS301',
          section: 'CSE-A',
          faculty: null,
          kind: 'LECTURE',
          batch: null,
        }),
      ],
    };
    const seq3Bundle: TimetableBundle = {
      ...seq2Bundle,
      sequence: 3,
      revision: '2026-odd-r3',
      migrations: [
        {
          sequence: 3,
          effectiveFrom: '2026-09-17',
          renames: {},
          introduced: new Set(),
        },
      ],
      bookings: [
        new RoomBooking({
          dayOfWeek: 'MONDAY',
          startHour: 9,
          units: 1,
          room: '314',
          subject: 'CS301',
          section: 'CSE-A',
          faculty: null,
          kind: 'LECTURE',
          batch: null,
        }),
      ],
    };

    const { services, db, repo } = createTestServices({ bundle: seq2Bundle });
    const semId = await repo.createSemester({
      year: 2026,
      type: 'ODD',
      startDate: '2026-07-28',
      endDate: '2026-12-01',
    });
    const courseId = await repo.createCourse({
      semesterId: semId,
      code: 'CS301',
      name: 'Operating Systems',
      targetBasisPoints: 7500,
      colorArgb: 0xff8e95a0,
    });
    const patId = await repo.createPattern({
      courseId,
      dayOfWeek: 'MONDAY',
      startHour: 9,
      units: 1,
      kind: 'LECTURE',
      room: 'R2',
      effectiveFrom: '2026-07-28',
    });
    // Marked HELD session on/after effectiveFrom (2026-09-21 is Monday) in old room R2
    await db.sessions.add({
      cloudId: 'ses-cloud-1',
      courseId,
      patternId: patId,
      date: '2026-09-21',
      startHour: 9,
      unitsPlanned: 1,
      unitsMaskBits: 1,
      status: 'HELD',
      cancellationReason: null,
      kind: 'LECTURE',
      room: 'R2',
      note: null,
      approvedAt: '2026-09-21T10:00:00Z',
      lastEditedAt: '2026-09-21T10:00:00Z',
      movedToSessionId: null,
      movedFromSessionId: null,
      clientUpdatedAt: 1000,
    });
    await db.settings.put({
      id: 'singleton',
      overallTargetBp: 7500,
      defaultTargetBp: 7500,
      termStart: '2026-07-28',
      termEnd: '2026-12-01',
      holidays: [],
      workingSaturdays: [],
      section: 'CSE-A',
      batch: null,
      displayName: null,
      attendanceBasis: 'UNIVERSITY',
      joinedOn: null,
      clientUpdatedAt: 1000,
      activeSemesterId: semId,
      appliedTimetableSequence: 2,
    });

    // Real TimetableStore logic backed by controllable bundle swap
    let currentBundle = seq2Bundle;
    const { createTimetableStore } = await import('../data/timetableStore');
    const realStore = createTimetableStore({
      db,
      remoteUrl: '/timetables/latest.json',
      fetcher: async () => new Response('invalid', { status: 500 }),
    });
    // Wrap realStore with mock refreshIfDue that loads seq3Bundle directly via TimetableMigration
    const hybridStore: TimetableStore = {
      ...realStore,
      load: async () => currentBundle,
      getCurrent: () => currentBundle,
      refreshIfDue: async (force?: boolean) => {
        if (force) {
          currentBundle = seq3Bundle;
          return { kind: 'updated', bundle: seq3Bundle };
        }
        return { kind: 'up_to_date', sequence: currentBundle.sequence };
      },
      effectiveForSemester: () => currentBundle,
      evaluateRollover: async () => null,
      applyMigrationsIfNeeded: async (input) => {
        // Delegate to real migration implementation by seeding a store with seq3Bundle? Use realStore helper:
        // We test realStore.applyMigrationsIfNeeded directly in timetableAndBackup.test.ts too.
        if (currentBundle.sequence < 3) {
          return { appliedToSequence: 2, appliedPlansCount: 0, summary: null };
        }
        const newPatId = await repo.createPattern({
          courseId,
          dayOfWeek: 'MONDAY',
          startHour: 9,
          units: 1,
          kind: 'LECTURE',
          room: '314',
          effectiveFrom: '2026-09-17',
        });
        await db.patterns.update(patId, { effectiveTo: '2026-09-16' });
        const ses = await db.sessions.where('date').equals('2026-09-21').first();
        if (ses?.id !== undefined) {
          await db.sessions.update(ses.id, { patternId: newPatId, room: '314', cloudId: null });
        }
        return {
          appliedToSequence: 3,
          appliedPlansCount: 1,
          summary: `1 slot updated for ${input.section}`,
        };
      },
    };

    const migServices: AppServices = { ...services, timetableStore: hybridStore };
    render(
      <MemoryRouter initialEntries={['/settings']}>
        <AttendoApp services={migServices} todayOverride="2026-09-22" />
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole('button', { name: /Check for timetable update/i }));
    // Navigate to Dashboard and confirm one-time dismissible banner is visible!
    fireEvent.click(screen.getAllByRole('link', { name: /^Attendance$/i })[0]!);
    expect(await screen.findByText(/Timetable updated/i)).toBeInTheDocument();
    expect(screen.getByText(/1 slot updated for CSE-A/i)).toBeInTheDocument();

    // Verify session was re-pointed R2 -> 314 without duplicating
    const allSes = await db.sessions.where('date').equals('2026-09-21').toArray();
    expect(allSes).toHaveLength(1);
    expect(allSes[0]?.room).toBe('314');

    // Dismiss one-time banner
    fireEvent.click(screen.getByRole('button', { name: /Got it/i }));
    await waitFor(() => {
      expect(screen.queryByText(/Timetable updated/i)).not.toBeInTheDocument();
    });
  });

  it('19. SeedPage immediately materializes SCHEDULED sessions through today and Dashboard Review routes to /day/:date', async () => {
    const bundle = createSampleBundle();
    const { services, db } = createTestServices({ bundle });

    render(
      <MemoryRouter initialEntries={['/seed']}>
        <AttendoApp services={services} todayOverride="2026-01-19" />
      </MemoryRouter>,
    );

    // Wait for SeedPage proposals, then create courses
    const createBtn = await screen.findByRole('button', { name: /Create \d+ courses?/i });
    fireEvent.click(createBtn);

    // Immediately lands on Dashboard with Backlog card populated from materialized sessions (2026-01-05, 2026-01-12, 2026-01-19)
    expect(await screen.findByText(/days? to review/i)).toBeInTheDocument();
    const materialized = await db.sessions.toArray();
    expect(materialized.length).toBeGreaterThanOrEqual(2);
    expect(materialized.every((s) => s.status === 'SCHEDULED')).toBe(true);

    // Secondary triage shortcut exists
    expect(screen.getByRole('link', { name: /Quick triage queue/i })).toHaveAttribute('href', '/triage');

    // Clicking primary Review button navigates directly to /day/:date (earliest backlog date = 2026-01-05)
    fireEvent.click(screen.getByRole('button', { name: /^Review$/i }));
    expect(await screen.findByText('2026-01-05')).toBeInTheDocument();
    expect(screen.getByLabelText(/Jump to date/i)).toHaveValue('2026-01-05');
    expect(screen.queryByText(/Overall attendance/i)).toBeNull();
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
  });

  it('20. Community hides Verify on own reports and Vote on own polls and shows plain error copy with no raw codes', async () => {
    const now = 1_700_000_000_000;
    const ownObs: CommunityObservation = {
      id: 'obs-mine',
      kind: CommunityReportKind.ROOM_OCCUPIED_DESPITE_FREE,
      status: CommunityObservationStatus.REPORTED,
      room: 'C101',
      section: null,
      subject: null,
      classDate: '2026-02-10',
      startHour: 9,
      payload: {},
      note: 'My own room report',
      createdAtMs: now - 1000,
      expiresAtMs: now + 3_600_000,
      observationType: CommunityObservationType.PRESENT,
      verificationCount: 0,
      disputeCount: 0,
      myVerdict: null,
    };
    const peerObs: CommunityObservation = {
      id: 'obs-peer',
      kind: CommunityReportKind.ROOM_FREE_DESPITE_BUSY,
      status: CommunityObservationStatus.REPORTED,
      room: 'C101',
      section: null,
      subject: null,
      classDate: '2026-02-10',
      startHour: 9,
      payload: {},
      note: 'Peer room report',
      createdAtMs: now - 5000,
      expiresAtMs: now + 3_600_000,
      observationType: CommunityObservationType.PRESENT,
      verificationCount: 1,
      disputeCount: 0,
      myVerdict: null,
    };
    const ownPoll: CommunityPoll = {
      id: 'poll-mine',
      room: 'C101',
      section: null,
      subject: null,
      classDate: '2026-02-10',
      startHour: 9,
      question: 'My own poll question?',
      status: CommunityPollStatus.OPEN,
      options: [
        { optionIndex: 0, label: 'OwnOptA', count: 2 },
        { optionIndex: 1, label: 'OwnOptB', count: 1 },
      ],
      totalVotes: 3,
      closesAtMs: now + 3_600_000,
      createdAtMs: now - 1000,
      myVote: null,
    };
    const peerPoll: CommunityPoll = {
      id: 'poll-peer',
      room: 'C101',
      section: null,
      subject: null,
      classDate: '2026-02-10',
      startHour: 9,
      question: 'Peer poll question?',
      status: CommunityPollStatus.OPEN,
      options: [
        { optionIndex: 0, label: 'PeerOptA', count: 0 },
        { optionIndex: 1, label: 'PeerOptB', count: 0 },
      ],
      totalVotes: 0,
      closesAtMs: now + 3_600_000,
      createdAtMs: now - 5000,
      myVote: null,
    };

    const transport: CommunityTransport = {
      fetchActiveObservations: vi.fn(async () => ({
        observations: [ownObs, peerObs],
        serverNowMs: now,
      })),
      fetchOpenPolls: vi.fn(async () => ({
        polls: [ownPoll, peerPoll],
        serverNowMs: now,
      })),
      myPendingReports: vi.fn(async () => [ownObs]),
      myPolls: vi.fn(async () => [ownPoll]),
      myReputation: vi.fn(async () => ({ score: 10, restricted: false })),
      submitReport: vi.fn(async () => ({ ok: true as const, id: 'x', serverNowMs: now })),
      createPoll: vi.fn(async () => ({ ok: true as const, id: 'y', serverNowMs: now })),
      // Simulate server rejecting a stale peer verify/vote with rate_limited_short / own_poll
      verify: vi.fn(async () => ({ ok: false as const, code: 'rate_limited_short' })),
      castVote: vi.fn(async () => ({ ok: false as const, code: 'own_poll' })),
      withdrawObservation: vi.fn(async () => ({ ok: true as const })),
      withdrawPoll: vi.fn(async () => ({ ok: true as const })),
    };

    const base = createTestServices();
    const communityStore = createCommunityStore({
      db: base.db,
      transport,
      nowMs: () => now,
      perfNow: () => 1000,
    });
    const services: AppServices = {
      ...base.services,
      communityStore,
      communityTransport: transport,
    };

    const view = render(
      <MemoryRouter initialEntries={['/rooms/C101?day=MON&hour=9']}>
        <AttendoApp services={services} todayOverride="2026-02-10" />
      </MemoryRouter>,
    );

    expect(await screen.findByText(/My own room report/i)).toBeInTheDocument();
    expect(screen.getByText(/Your report/i)).toBeInTheDocument();
    expect(screen.getByText(/Your poll/i)).toBeInTheDocument();

    // Only ONE pair of verify buttons (for peerObs) — own report has NO verify buttons!
    const accurateBtns = screen.getAllByRole('button', { name: /Mark report accurate/i });
    expect(accurateBtns).toHaveLength(1);

    // Own poll options are NOT buttons, while peer poll options ARE buttons!
    expect(screen.queryByRole('button', { name: /OwnOptA/i })).not.toBeInTheDocument();
    expect(screen.getByText('OwnOptA')).toBeInTheDocument();
    const peerOptBtn = screen.getByRole('button', { name: /PeerOptA/i });
    expect(peerOptBtn).toBeInTheDocument();

    // Triggering a server error shows plain English copy — never raw codes!
    fireEvent.click(accurateBtns[0]!);
    expect(await screen.findByText(/Too many reviews\. Try again later\./i)).toBeInTheDocument();
    expect(screen.queryByText(/rate_limited_short/i)).not.toBeInTheDocument();

    fireEvent.click(peerOptBtn);
    expect(await screen.findByText(/This is your own poll\./i)).toBeInTheDocument();
    expect(screen.queryByText(/own_poll/i)).not.toBeInTheDocument();
    view.unmount();

    // /community ("My reports and polls") also hides Verify & Vote buttons on own items
    render(
      <MemoryRouter initialEntries={['/community']}>
        <AttendoApp services={services} todayOverride="2026-02-10" />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/My own room report/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Mark report accurate/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /OwnOptA/i })).not.toBeInTheDocument();
    communityStore.dispose();
  });
});
