import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAttendoDb, type AttendoDb } from './db';
import { createAuthStore, type AuthSupabaseLike } from './authStore';
import { createSyncEngine, type AttendanceSyncTransport } from './syncEngine';

function makeNoopTransport(
  overrides: Partial<AttendanceSyncTransport> = {},
): AttendanceSyncTransport {
  return {
    pullSemesters: vi.fn(async () => []),
    pullCourses: vi.fn(async () => []),
    pullPatterns: vi.fn(async () => []),
    pullSessions: vi.fn(async () => []),
    pullAccount: vi.fn(async () => null),
    upsertSemesters: vi.fn(async () => []),
    upsertCourses: vi.fn(async () => []),
    upsertPatterns: vi.fn(async () => []),
    upsertSessions: vi.fn(async () => []),
    upsertAccount: vi.fn(async (row) => ({
      client_updated_at: row.client_updated_at,
      revision: 1,
    })),
    ...overrides,
  };
}

describe('Owner-mismatch guard, deleted-UUID safety & tombstone push', () => {
  const dbs: AttendoDb[] = [];
  function freshDb(suffix: string): AttendoDb {
    const db = createAttendoDb(`attendo-owner-test-${suffix}-${Math.random()}`);
    dbs.push(db);
    return db;
  }

  afterEach(async () => {
    for (const db of dbs.splice(0)) {
      await db.delete();
    }
  });

  it('sets ownerTerminated and stays account_gone on user_not_found even when signOut fires SIGNED_OUT', async () => {
    const db = freshDb('user-not-found');
    await db.syncState.put({
      id: 'singleton',
      ownerUserId: 'uuid-1',
      ownerTerminated: false,
      loggedOutEditsForUserId: null,
      cursor: 5,
      initialPushDone: true,
      lastSyncedAtMs: 1000,
      lastWriteMillis: 1000,
      lastAccountPushedAt: null,
      lastAccountRemoteAt: null,
    });
    await db.courses.add({
      cloudId: 'c-1',
      semesterId: null,
      name: 'Signals',
      code: 'SIG',
      instructor: null,
      targetBasisPoints: 7500,
      colorArgb: 0,
      archived: false,
      clientUpdatedAt: 1000,
    });

    let authListener: ((event: string, session: { user: { id: string } } | null) => void) | null = null;
    const supabase: AuthSupabaseLike = {
      auth: {
        getSession: async () => ({ data: { session: { user: { id: 'uuid-1', is_anonymous: false } } }, error: null }),
        getUser: async () => ({ data: { user: null }, error: { code: 'user_not_found', message: 'User from sub claim in JWT does not exist' } }),
        signInWithOAuth: async () => ({ data: null, error: null }),
        exchangeCodeForSession: async () => ({ data: { session: null }, error: null }),
        signOut: async () => {
          authListener?.('SIGNED_OUT', null);
          return { error: null };
        },
        onAuthStateChange: (cb) => {
          authListener = cb;
          return { data: { subscription: { unsubscribe: () => {} } } };
        },
      },
    };

    const store = createAuthStore({ supabase, db });
    const state = await store.bootstrap();

    expect(state.status).toBe('account_gone');
    expect(store.getState().status).toBe('account_gone');
    const syncState = await db.syncState.get('singleton');
    expect(syncState?.ownerTerminated).toBe(true);
    store.dispose();
  });

  it('quarantines into owner_mismatch when signing in as UUID_2 while UUID_1 data exists in IndexedDB', async () => {
    const db = freshDb('mismatch');
    await db.syncState.put({
      id: 'singleton',
      ownerUserId: 'uuid-1',
      ownerTerminated: true,
      loggedOutEditsForUserId: null,
      cursor: 5,
      initialPushDone: true,
      lastSyncedAtMs: 1000,
      lastWriteMillis: 1000,
      lastAccountPushedAt: null,
      lastAccountRemoteAt: null,
    });
    await db.courses.add({
      cloudId: 'c-1',
      semesterId: null,
      name: 'Old Course',
      code: 'OLD',
      instructor: null,
      targetBasisPoints: 7500,
      colorArgb: 0,
      archived: false,
      clientUpdatedAt: 1000,
    });

    const onSignedIn = vi.fn();
    const supabase: AuthSupabaseLike = {
      auth: {
        getSession: async () => ({ data: { session: { user: { id: 'uuid-2', is_anonymous: false } } }, error: null }),
        getUser: async () => ({ data: { user: { id: 'uuid-2', is_anonymous: false } }, error: null }),
        signInWithOAuth: async () => ({ data: null, error: null }),
        exchangeCodeForSession: async () => ({ data: { session: null }, error: null }),
        signOut: async () => ({ error: null }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
      },
    };

    const store = createAuthStore({ supabase, db, onSignedIn });
    const state = await store.bootstrap();

    expect(state.status).toBe('owner_mismatch');
    expect(state.userId).toBe('uuid-2');
    expect(onSignedIn).not.toHaveBeenCalled();

    // Resolving mismatch wipes old data and claims UUID_2
    await store.resolveOwnerMismatchStartFresh();
    expect(store.getState().status).toBe('authenticated');
    expect(await db.courses.count()).toBe(0);
    const nextSyncState = await db.syncState.get('singleton');
    expect(nextSyncState?.ownerUserId).toBe('uuid-2');
    expect(nextSyncState?.ownerTerminated).toBe(false);
    expect(onSignedIn).toHaveBeenCalledWith('uuid-2');
    store.dispose();
  });

  it('pushes pattern and session tombstones to Supabase instead of silently dropping them', async () => {
    const db = freshDb('tombstones');
    const upsertPatterns = vi.fn(async (_rows: unknown[]) => []);
    const upsertSessions = vi.fn(async (_rows: unknown[]) => []);
    const transport = makeNoopTransport({ upsertPatterns, upsertSessions });

    const courseId = await db.courses.add({
      cloudId: 'course-cloud-1',
      semesterId: null,
      name: 'Signals',
      code: 'SIG',
      instructor: null,
      targetBasisPoints: 7500,
      colorArgb: 0,
      archived: false,
      clientUpdatedAt: 1000,
    });
    expect(courseId).toBeGreaterThan(0);

    await db.syncTombstones.bulkPut([
      {
        cloudId: 'pat-tomb-1',
        table: 'patterns',
        userId: 'uuid-1',
        deletedAtMs: 2000,
        clientUpdatedAt: 2000,
        parentCloudId: 'course-cloud-1',
      } as never,
      {
        cloudId: 'ses-tomb-1',
        table: 'sessions',
        userId: 'uuid-1',
        deletedAtMs: 2001,
        clientUpdatedAt: 2001,
        parentCloudId: 'course-cloud-1',
      } as never,
    ]);

    const engine = createSyncEngine({ db, transport, nowMs: () => 3000 });
    await engine.pushOnlyForTest('uuid-1');

    expect(upsertPatterns).toHaveBeenCalledTimes(1);
    const pushedPat = (
      upsertPatterns.mock.calls[0]?.[0] as unknown as Array<{
        id: string;
        deleted_at: string | null;
      }>
    )[0];
    expect(pushedPat?.id).toBe('pat-tomb-1');
    expect(pushedPat?.deleted_at).not.toBeNull();

    expect(upsertSessions).toHaveBeenCalledTimes(1);
    const pushedSes = (
      upsertSessions.mock.calls[0]?.[0] as unknown as Array<{
        id: string;
        deleted_at: string | null;
      }>
    )[0];
    expect(pushedSes?.id).toBe('ses-tomb-1');
    expect(pushedSes?.deleted_at).not.toBeNull();

    expect(await db.syncTombstones.count()).toBe(0);
  });
});
