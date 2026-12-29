import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAttendoDb, type AttendoDb } from './db';
import { buildSupabaseClientOptions } from './supabase';
import { createAuthStore, type AuthSupabaseLike } from './authStore';

describe('Supabase client options & GitHub PKCE AuthStore', () => {
  let db: AttendoDb;

  beforeEach(async () => {
    db = createAttendoDb(`attendo-auth-test-${crypto.randomUUID()}`);
    await db.open();
  });

  it('configures mandatory PKCE options with detectSessionInUrl=false and persistSession=true', () => {
    const opts = buildSupabaseClientOptions();
    expect(opts.auth?.flowType).toBe('pkce');
    expect(opts.auth?.detectSessionInUrl).toBe(false);
    expect(opts.auth?.persistSession).toBe(true);
    expect(opts.auth?.autoRefreshToken).toBe(true);
  });

  it('signs in with GitHub redirecting to ${origin}/auth/callback', async () => {
    const signInWithOAuth = vi.fn().mockResolvedValue({ data: { url: 'https://github.com/login' }, error: null });
    const mockClient: AuthSupabaseLike = {
      auth: {
        getSession: vi.fn().mockResolvedValue({ data: { session: null }, error: null }),
        getUser: vi.fn().mockResolvedValue({ data: { user: null }, error: null }),
        signInWithOAuth,
        exchangeCodeForSession: vi.fn(),
        signOut: vi.fn().mockResolvedValue({ error: null }),
        onAuthStateChange: vi.fn().mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } }),
      },
    };

    const store = createAuthStore({
      supabase: mockClient,
      db,
      origin: 'https://attendo.pages.dev',
    });

    await store.signInWithGitHub();
    expect(signInWithOAuth).toHaveBeenCalledWith({
      provider: 'github',
      options: { redirectTo: 'https://attendo.pages.dev/auth/callback' },
    });
  });

  it('handles PKCE callback, strips ?code/&?state via replaceState, and exposes only opaque userId', async () => {
    const replaceState = vi.fn();
    const mockClient: AuthSupabaseLike = {
      auth: {
        getSession: vi.fn().mockResolvedValue({ data: { session: null }, error: null }),
        getUser: vi.fn().mockResolvedValue({ data: { user: null }, error: null }),
        signInWithOAuth: vi.fn(),
        exchangeCodeForSession: vi.fn().mockResolvedValue({
          data: {
            session: {
              user: {
                id: 'user-opaque-uuid-123',
                is_anonymous: false,
                email: 'leak@example.com',
                user_metadata: { user_name: 'octocat', avatar_url: 'https://x' },
              },
            },
          },
          error: null,
        }),
        signOut: vi.fn().mockResolvedValue({ error: null }),
        onAuthStateChange: vi.fn().mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } }),
      },
    };

    const store = createAuthStore({
      supabase: mockClient,
      db,
      origin: 'https://attendo.pages.dev',
      replaceUrl: replaceState,
    });

    const result = await store.handleAuthCallback(
      'https://attendo.pages.dev/auth/callback?code=pkce-code-1&state=abc123&next=/today',
    );
    expect(result).toEqual({ ok: true, userId: 'user-opaque-uuid-123' });
    expect(replaceState).toHaveBeenCalledWith('/auth/callback?next=%2Ftoday');

    const snapshot = store.getState();
    expect(snapshot).toEqual({ status: 'authenticated', userId: 'user-opaque-uuid-123' });
    expect(Object.keys(snapshot).sort()).toEqual(['status', 'userId']);
    expect(store.getGithubUsername()).toBe('octocat');
    await store.signOut();
    expect(store.getGithubUsername()).toBeNull();
  });

  it.each([
    [{ user_name: ' octo-cat ', preferred_username: 'other' }, 'octo-cat'],
    [{ user_name: ' ', preferred_username: ' fallback ' }, 'fallback'],
    [{ preferred_username: 'fallback' }, 'fallback'],
    [{ user_name: 42, preferred_username: 'fallback' }, 'fallback'],
    [{ user_name: ' ', preferred_username: '\t' }, null],
    [{ user_name: '81c1cd04-1234-4567-89ab-000000000001', preferred_username: 'private@example.org' }, null],
    [{ preferred_username: '81c1cd04-1234-4567-89ab-000000000002' }, null],
    [{ email: 'private@example.org', avatar_url: 'https://example.org' }, null],
    [null, null],
    [undefined, null],
  ] as const)('reads only a valid handle from session metadata %j', async (metadata, expected) => {
    const id = '81c1cd04-1234-4567-89ab-000000000001';
    const user = { id, user_metadata: metadata };
    const store = createAuthStore({ db, supabase: { auth: {
      getSession: async () => ({ data: { session: { user } }, error: null }),
      getUser: async () => ({ data: { user: { id } }, error: null }),
      signInWithOAuth: vi.fn(), exchangeCodeForSession: vi.fn(), signOut: vi.fn(),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: vi.fn() } } }),
    } } });
    expect(await store.bootstrap()).toEqual({ status: 'authenticated', userId: id });
    expect(store.getGithubUsername()).toBe(expected);
    store.dispose();
  });

  it('rejects anonymous sessions (0022 is_linked_account) and handles user_not_found', async () => {
    const signOut = vi.fn().mockResolvedValue({ error: null });
    const mockClient: AuthSupabaseLike = {
      auth: {
        getSession: vi.fn().mockResolvedValue({
          data: { session: { user: { id: 'anon-1', is_anonymous: true } } },
          error: null,
        }),
        getUser: vi.fn().mockResolvedValue({
          data: { user: null },
          error: { code: 'user_not_found', message: 'User from sub claim in JWT does not exist' },
        }),
        signInWithOAuth: vi.fn(),
        exchangeCodeForSession: vi.fn(),
        signOut,
        onAuthStateChange: vi.fn().mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } }),
      },
    };

    const store = createAuthStore({ supabase: mockClient, db, origin: 'https://attendo.pages.dev' });
    await store.bootstrap();
    expect(store.getState()).toEqual({ status: 'signed_out', userId: null });
    expect(signOut).toHaveBeenCalled();

    // Also test explicit user_not_found after token refresh
    const goneClient: AuthSupabaseLike = {
      auth: {
        getSession: vi.fn().mockResolvedValue({
          data: { session: { user: { id: 'gone-user', is_anonymous: false } } },
          error: null,
        }),
        getUser: vi.fn().mockResolvedValue({
          data: { user: null },
          error: { code: 'user_not_found', message: 'User not found' },
        }),
        signInWithOAuth: vi.fn(),
        exchangeCodeForSession: vi.fn(),
        signOut: vi.fn().mockResolvedValue({ error: null }),
        onAuthStateChange: vi.fn().mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } }),
      },
    };
    const store2 = createAuthStore({ supabase: goneClient, db, origin: 'https://attendo.pages.dev' });
    await store2.bootstrap();
    expect(store2.getState()).toEqual({ status: 'account_gone', userId: null });
  });

  it('does not restart sync when getUser resolves after signing out', async () => {
    let resolveUser!: (result: Awaited<ReturnType<AuthSupabaseLike['auth']['getUser']>>) => void;
    const getUser = vi.fn(() => new Promise<Awaited<ReturnType<AuthSupabaseLike['auth']['getUser']>>>(
      resolve => { resolveUser = resolve; },
    ));
    const user = { id: 'first' };
    const onSignedIn = vi.fn();
    const store = createAuthStore({ db, onSignedIn, supabase: { auth: {
      getSession: async () => ({ data: { session: { user } }, error: null }),
      getUser, signOut: async () => ({ error: null }),
      signInWithOAuth: vi.fn(), exchangeCodeForSession: vi.fn(),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: vi.fn() } } }),
    } } });
    const boot = store.bootstrap();
    await vi.waitFor(() => expect(getUser).toHaveBeenCalled());
    await store.signOut();
    resolveUser({ data: { user }, error: null });
    await boot;
    expect(store.getState().status).toBe('signed_out');
    expect(onSignedIn).not.toHaveBeenCalled();
  });

  it('signOut pauses sync, wipes all private IndexedDB tables (C4), and clears Supabase session', async () => {
    const pauseSync = vi.fn().mockResolvedValue(undefined);
    const signOut = vi.fn().mockResolvedValue({ error: null });
    const mockClient: AuthSupabaseLike = {
      auth: {
        getSession: vi.fn().mockResolvedValue({
          data: { session: { user: { id: 'u1', is_anonymous: false } } },
          error: null,
        }),
        getUser: vi.fn().mockResolvedValue({
          data: { user: { id: 'u1', is_anonymous: false } },
          error: null,
        }),
        signInWithOAuth: vi.fn(),
        exchangeCodeForSession: vi.fn(),
        signOut,
        onAuthStateChange: vi.fn().mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } }),
      },
    };

    // Populate private IndexedDB tables + public timetable cache
    await db.semesters.add({
      cloudId: 's1',
      year: 2026,
      type: 'ODD',
      startDate: '2026-07-28',
      endDate: '2026-12-01',
      archived: false,
      clientUpdatedAt: 1000,
    });
    await db.settings.put({ id: 'singleton', overallTargetBp: 7500, defaultTargetBp: 7500, termStart: '2026-07-28', termEnd: '2026-12-01', holidays: [], workingSaturdays: [], section: '2nd Yr CSE-A', batch: 'A1', displayName: null, attendanceBasis: 'UNIVERSITY', joinedOn: null, clientUpdatedAt: 1000, activeSemesterId: 1 });
    await db.safetySnapshot.put({ id: 'latest', payloadJson: '{}', createdAtMs: 1000 });
    await db.communityOutbox.put({ id: 'o1', kind: 'report', observationType: 'present', payloadJson: '{}', createdAtMs: 1000, eventDate: null, targetStartHour: null, failedAttempts: 0, nextDueAtMs: 1000, status: 'pending', lastError: null });
    await db.timetableCache.put({ id: 'latest', rawJson: '{}', etag: '"e1"', sequence: 1, fetchedAtMs: 1000 });

    const store = createAuthStore({
      supabase: mockClient,
      db,
      origin: 'https://attendo.pages.dev',
      onBeforeSignOut: pauseSync,
    });
    await store.bootstrap();
    await store.signOut();

    expect(pauseSync).toHaveBeenCalledTimes(1);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(store.getState()).toEqual({ status: 'signed_out', userId: null });

    // Private tables wiped (C4)
    expect(await db.semesters.count()).toBe(0);
    expect(await db.settings.count()).toBe(0);
    expect(await db.safetySnapshot.count()).toBe(0);
    expect(await db.communityOutbox.count()).toBe(0);
    // Non-private public timetable cache preserved
    expect(await db.timetableCache.count()).toBe(1);
  });

  it('handles React StrictMode double callback cleanly after ?code is stripped without returning missing_pkce_code', async () => {
    let currentUrl = 'https://attendo.pages.dev/auth/callback?code=pkce-strict-1&state=s1';
    const replaceState = vi.fn((next: string) => {
      currentUrl = `https://attendo.pages.dev${next}`;
    });

    let resolveExchange!: (val: {
      data: { session: { user: { id: string; is_anonymous: boolean } } | null };
      error: null;
    }) => void;
    const exchangePromise = new Promise<{
      data: { session: { user: { id: string; is_anonymous: boolean } } | null };
      error: null;
    }>((resolve) => {
      resolveExchange = resolve;
    });

    const exchangeCodeForSession = vi.fn().mockReturnValue(exchangePromise);
    const mockClient: AuthSupabaseLike = {
      auth: {
        getSession: vi.fn().mockResolvedValue({ data: { session: null }, error: null }),
        getUser: vi.fn().mockResolvedValue({ data: { user: null }, error: null }),
        signInWithOAuth: vi.fn(),
        exchangeCodeForSession,
        signOut: vi.fn().mockResolvedValue({ error: null }),
        onAuthStateChange: vi.fn().mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } }),
      },
    };

    const store = createAuthStore({
      supabase: mockClient,
      db,
      origin: 'https://attendo.pages.dev',
      replaceUrl: replaceState,
    });

    // Mount #1 calls handleAuthCallback with ?code=... which strips ?code synchronously
    const p1 = store.handleAuthCallback(currentUrl);
    expect(currentUrl).toBe('https://attendo.pages.dev/auth/callback');

    // Mount #2 (StrictMode remount) calls handleAuthCallback with the already-stripped URL
    const p2 = store.handleAuthCallback(currentUrl);
    // Concurrent bootstrap() while callback is in flight must not clobber state to signed_out
    const bootPromise = store.bootstrap();

    resolveExchange({
      data: { session: { user: { id: 'strict-user-1', is_anonymous: false } } },
      error: null,
    });

    const [r1, r2, bootState] = await Promise.all([p1, p2, bootPromise]);
    expect(r1).toEqual({ ok: true, userId: 'strict-user-1' });
    expect(r2).toEqual({ ok: true, userId: 'strict-user-1' });
    expect(bootState).toEqual({ status: 'authenticated', userId: 'strict-user-1' });
    expect(exchangeCodeForSession).toHaveBeenCalledTimes(1);
    store.dispose();
  });
});
