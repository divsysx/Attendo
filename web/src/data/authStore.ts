import { wipePrivateTables, type AttendoDb } from './db';

/** Only the Account screen uses a handle from the active session. */
export interface AuthUserLike {
  readonly id: string;
  readonly is_anonymous?: boolean;
  readonly user_metadata?: Readonly<Record<string, unknown>> | null;
}

export interface AuthErrorLike {
  readonly code?: string;
  readonly message: string;
}

export interface AuthSupabaseLike {
  readonly auth: {
    getSession(): Promise<{
      data: { session: { user: AuthUserLike } | null };
      error: AuthErrorLike | null;
    }>;
    getUser(): Promise<{
      data: { user: AuthUserLike | null };
      error: AuthErrorLike | null;
    }>;
    signInWithOAuth(args: {
      provider: 'github';
      options?: { redirectTo?: string };
    }): Promise<{ data: { url?: string | null } | null; error: AuthErrorLike | null }>;
    exchangeCodeForSession(code: string): Promise<{
      data: { session: { user: AuthUserLike } | null };
      error: AuthErrorLike | null;
    }>;
    signOut(): Promise<{ error: AuthErrorLike | null }>;
    onAuthStateChange(
      callback: (event: string, session: { user: AuthUserLike } | null) => void,
    ): { data: { subscription: { unsubscribe(): void } } };
  };
}

export type AuthStatus =
  | 'loading'
  | 'signed_out'
  | 'authenticated'
  | 'account_gone'
  | 'owner_mismatch';

/** Public state exposed to UI: strictly status + opaque userId (zero GitHub metadata). */
export interface AuthState {
  readonly status: AuthStatus;
  readonly userId: string | null;
  readonly previousOwnerId?: string | null;
}

export type AuthCallbackResult =
  | { readonly ok: true; readonly userId: string }
  | { readonly ok: false; readonly reason: string };

export interface AuthStoreOptions {
  readonly supabase: AuthSupabaseLike;
  readonly db: AttendoDb;
  readonly origin?: string;
  readonly replaceUrl?: (cleanRelativeUrl: string) => void;
  readonly onBeforeSignOut?: () => Promise<void> | void;
  readonly onSignedIn?: (userId: string) => void;
}

export interface AuthStore {
  getState(): AuthState;
  getGithubUsername(): string | null;
  subscribe(listener: (state: AuthState) => void): () => void;
  bootstrap(): Promise<AuthState>;
  signInWithGitHub(): Promise<{ ok: boolean; error?: string }>;
  handleAuthCallback(callbackUrl: string): Promise<AuthCallbackResult>;
  resolveOwnerMismatchStartFresh(): Promise<AuthState>;
  signOut(): Promise<void>;
  dispose(): void;
}

function githubUsername(user: AuthUserLike): string | null {
  for (const key of ['user_name', 'preferred_username']) {
    const value = user.user_metadata?.[key];
    if (typeof value !== 'string') continue;
    const login = value.trim();
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,38}$/.test(login)) continue;
    if (/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(login)) continue;
    if (login.toLowerCase() !== user.id.toLowerCase()) return login;
  }
  return null;
}

function isUserNotFoundError(err: AuthErrorLike | null): boolean {
  if (!err) return false;
  if (err.code === 'user_not_found') return true;
  return /user_not_found|user from sub claim.*does not exist/i.test(err.message);
}

function defaultReplaceUrl(cleanRelativeUrl: string): void {
  if (typeof window !== 'undefined' && window.history?.replaceState) {
    window.history.replaceState({}, '', cleanRelativeUrl);
  }
}

function defaultOrigin(): string {
  return typeof window !== 'undefined' ? window.location.origin : '';
}

async function hasLocalAttendanceData(db: AttendoDb): Promise<boolean> {
  const [sems, courses, patterns, sessions] = await Promise.all([
    db.semesters.count(),
    db.courses.count(),
    db.patterns.count(),
    db.sessions.count(),
  ]);
  return sems + courses + patterns + sessions > 0;
}

async function markOwnerTerminated(db: AttendoDb, goneUserId: string | null): Promise<void> {
  const existing = await db.syncState.get('singleton');
  await db.syncState.put({
    id: 'singleton',
    ownerUserId: existing?.ownerUserId ?? goneUserId,
    ownerTerminated: true,
    loggedOutEditsForUserId: existing?.loggedOutEditsForUserId ?? null,
    cursor: existing?.cursor ?? 0,
    initialPushDone: existing?.initialPushDone ?? false,
    lastSyncedAtMs: existing?.lastSyncedAtMs ?? null,
    lastWriteMillis: existing?.lastWriteMillis ?? 0,
    lastAccountPushedAt: existing?.lastAccountPushedAt ?? null,
    lastAccountRemoteAt: existing?.lastAccountRemoteAt ?? null,
    cloudClearedPaused: existing?.cloudClearedPaused ?? false,
  });
}

/**
 * Mandatory GitHub PKCE auth store for Attendo Web.
 *
 * - Never calls `signInAnonymously()` and refuses anonymous JWTs (`0022` `is_linked_account`).
 * - Keeps the Account screen's display handle separate from ownership and sync state.
 * - Handles `user_not_found` by marking `ownerTerminated = true`, draining sync, and setting
 *   `account_gone` BEFORE `supabase.auth.signOut()` so `SIGNED_OUT` cannot clobber it.
 * - Enforces strict `ownerUserId` verification on every login/restore: if IndexedDB holds
 *   data from a different or removed account, pauses sync and enters `owner_mismatch` so
 *   `UUID_1`'s rows are NEVER auto-uploaded into `UUID_2`.
 * - Deduplicates PKCE callback exchange per `code` so React 18 `<StrictMode>` remounts
 *   never fail with `missing_pkce_code`.
 */
export function createAuthStore(options: AuthStoreOptions): AuthStore {
  const { supabase, db } = options;
  const origin = options.origin ?? defaultOrigin();
  const replaceUrl = options.replaceUrl ?? defaultReplaceUrl;

  // Invalidate pending network and IndexedDB reads when the session ends.
  let sessionGeneration = 0;
  let state: AuthState = { status: 'loading', userId: null };
  let accountHandle: string | null = null;
  const listeners = new Set<(next: AuthState) => void>();
  const inflightCallbacks = new Map<string, Promise<AuthCallbackResult>>();
  let activeCallbackPromise: Promise<AuthCallbackResult> | null = null;
  let lastSettledCallback: { result: AuthCallbackResult; settledAt: number } | null = null;

  function setState(next: AuthState, handle: string | null = null): void {
    accountHandle = handle;
    state = next;
    for (const listener of listeners) {
      listener(state);
    }
  }

  async function admitAuthenticatedUser(
    userId: string, handle: string | null, generation = sessionGeneration,
  ): Promise<AuthState> {
    const syncState = await db.syncState.get('singleton');
    const localHasData = await hasLocalAttendanceData(db);
    if (generation !== sessionGeneration) return state;

    const differentOwner =
      syncState?.ownerUserId != null && syncState.ownerUserId !== userId;
    const terminatedWithData = Boolean(syncState?.ownerTerminated) && localHasData;

    if ((differentOwner && localHasData) || terminatedWithData) {
      await options.onBeforeSignOut?.();
      if (generation !== sessionGeneration) return state;
      const mismatch: AuthState = {
        status: 'owner_mismatch',
        userId,
        previousOwnerId: syncState?.ownerUserId ?? null,
      };
      setState(mismatch, handle);
      return mismatch;
    }

    // If IndexedDB is empty (or already owned by this user), ensure syncState cleanly claims userId.
    if (differentOwner || syncState?.ownerTerminated) {
      await wipePrivateTables(db);
    }

    if (generation !== sessionGeneration) return state;
    const authed: AuthState = { status: 'authenticated', userId };
    setState(authed, handle);
    options.onSignedIn?.(userId);
    return authed;
  }

  async function validateSessionUser(user: AuthUserLike): Promise<AuthState> {
    const generation = sessionGeneration;
    if (user.is_anonymous === true) {
      await supabase.auth.signOut();
      const signedOut: AuthState = { status: 'signed_out', userId: null };
      setState(signedOut);
      return signedOut;
    }

    const { data, error } = await supabase.auth.getUser();
    if (generation !== sessionGeneration) return state;
    if (isUserNotFoundError(error)) {
      await options.onBeforeSignOut?.();
      await markOwnerTerminated(db, user.id);
      const gone: AuthState = { status: 'account_gone', userId: null };
      // Set `account_gone` BEFORE calling signOut() so `onAuthStateChange('SIGNED_OUT')`
      // sees `state.status === 'account_gone'` and does not clobber it to `signed_out`.
      setState(gone);
      await supabase.auth.signOut();
      return gone;
    }
    if (error || !data.user || data.user.is_anonymous === true) {
      const signedOut: AuthState = { status: 'signed_out', userId: null };
      setState(signedOut);
      return signedOut;
    }

    const handle = data.user.id === user.id ? githubUsername(user) : null;
    return admitAuthenticatedUser(data.user.id, handle, generation);
  }

  const {
    data: { subscription },
  } = supabase.auth.onAuthStateChange((event, session) => {
    if (event === 'INITIAL_SESSION') {
      // `bootstrap()` and `handleAuthCallback()` own initial state resolution so we never
      // flash `signed_out` over an in-flight callback or a persisted `account_gone` notice.
      return;
    }
    if (event === 'SIGNED_OUT' || !session?.user) {
      if (activeCallbackPromise) return;
      sessionGeneration++;
      if (state.status !== 'account_gone') {
        setState({ status: 'signed_out', userId: null });
      }
      return;
    }
    if (event === 'USER_UPDATED' && session.user.id === state.userId && !session.user.is_anonymous) {
      setState({ ...state }, githubUsername(session.user));
      return;
    }
    if (event === 'TOKEN_REFRESHED' || event === 'SIGNED_IN') {
      if (activeCallbackPromise) return;
      sessionGeneration++;
      void validateSessionUser(session.user);
    }
  });

  return {
    getState(): AuthState {
      return state;
    },

    getGithubUsername() {
      return state.status === 'authenticated' ? accountHandle : null;
    },

    subscribe(listener: (next: AuthState) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    async bootstrap(): Promise<AuthState> {
      if (activeCallbackPromise) {
        await activeCallbackPromise;
        return state;
      }
      const generation = sessionGeneration;
      const { data, error } = await supabase.auth.getSession();
      if (generation !== sessionGeneration) return state;
      if (activeCallbackPromise) {
        await activeCallbackPromise;
        return state;
      }
      if (error || !data.session?.user) {
        const syncState = await db.syncState.get('singleton');
        if (syncState?.ownerTerminated && (await hasLocalAttendanceData(db))) {
          const gone: AuthState = { status: 'account_gone', userId: null };
          setState(gone);
          return gone;
        }
        const signedOut: AuthState = { status: 'signed_out', userId: null };
        setState(signedOut);
        return signedOut;
      }
      return validateSessionUser(data.session.user);
    },

    async signInWithGitHub(): Promise<{ ok: boolean; error?: string }> {
      const redirectTo = `${origin.replace(/\/$/, '')}/auth/callback`;
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'github',
        options: { redirectTo },
      });
      if (error) {
        return { ok: false, error: error.message };
      }
      return { ok: true };
    },

    async handleAuthCallback(callbackUrl: string): Promise<AuthCallbackResult> {
      let parsed: URL;
      try {
        parsed = new URL(callbackUrl, origin || 'https://localhost');
      } catch {
        return { ok: false, reason: 'invalid_callback_url' };
      }

      const code = parsed.searchParams.get('code');
      const oauthError =
        parsed.searchParams.get('error_description') ?? parsed.searchParams.get('error');

      if (code && inflightCallbacks.has(code)) {
        return inflightCallbacks.get(code)!;
      }

      if (!code && !oauthError) {
        if (activeCallbackPromise) {
          return activeCallbackPromise;
        }
        if (lastSettledCallback && Date.now() - lastSettledCallback.settledAt < 5_000) {
          return lastSettledCallback.result;
        }
        if (
          (state.status === 'authenticated' || state.status === 'owner_mismatch') &&
          state.userId
        ) {
          return { ok: true, userId: state.userId };
        }
        const { data: existing } = await supabase.auth.getSession();
        if (existing.session?.user && existing.session.user.is_anonymous !== true) {
          const user = existing.session.user;
          const admitted = await admitAuthenticatedUser(user.id, githubUsername(user));
          if (admitted.userId) {
            return { ok: true, userId: admitted.userId };
          }
        }
        return { ok: false, reason: 'missing_pkce_code' };
      }

      // Strip sensitive PKCE parameters before returning regardless of outcome.
      parsed.searchParams.delete('code');
      parsed.searchParams.delete('state');
      parsed.searchParams.delete('error');
      parsed.searchParams.delete('error_description');
      const cleanQuery = parsed.searchParams.toString();
      const cleanRelative = `${parsed.pathname}${cleanQuery ? `?${cleanQuery}` : ''}${parsed.hash}`;
      replaceUrl(cleanRelative);

      if (oauthError) {
        setState({ status: 'signed_out', userId: null });
        return { ok: false, reason: oauthError };
      }
      if (!code) {
        return { ok: false, reason: 'missing_pkce_code' };
      }

      const generation = ++sessionGeneration;
      const promise = (async (): Promise<AuthCallbackResult> => {
        const { data, error } = await supabase.auth.exchangeCodeForSession(code);
        if (generation !== sessionGeneration) return { ok: false, reason: 'signed_out' };
        if (isUserNotFoundError(error)) {
          await options.onBeforeSignOut?.();
          await markOwnerTerminated(db, null);
          setState({ status: 'account_gone', userId: null });
          return { ok: false, reason: 'user_not_found' };
        }
        if (error || !data.session?.user) {
          setState({ status: 'signed_out', userId: null });
          return { ok: false, reason: error?.message ?? 'exchange_failed' };
        }
        if (data.session.user.is_anonymous === true) {
          await supabase.auth.signOut();
          setState({ status: 'signed_out', userId: null });
          return { ok: false, reason: 'anonymous_not_allowed' };
        }

        const userId = data.session.user.id;
        await admitAuthenticatedUser(userId, githubUsername(data.session.user), generation);
        if (generation !== sessionGeneration) return { ok: false, reason: 'signed_out' };
        const result: AuthCallbackResult = { ok: true, userId };
        lastSettledCallback = { result, settledAt: Date.now() };
        return result;
      })();

      activeCallbackPromise = promise;
      inflightCallbacks.set(code, promise);
      try {
        return await promise;
      } finally {
        if (activeCallbackPromise === promise) {
          activeCallbackPromise = null;
        }
        // Keep briefly for StrictMode double-mount, then release.
        setTimeout(() => inflightCallbacks.delete(code), 5_000);
      }
    },

    async resolveOwnerMismatchStartFresh(): Promise<AuthState> {
      const targetUserId = state.userId;
      if (!targetUserId) {
        const signedOut: AuthState = { status: 'signed_out', userId: null };
        setState(signedOut);
        return signedOut;
      }
      await options.onBeforeSignOut?.();
      await wipePrivateTables(db);
      await db.syncState.put({
        id: 'singleton',
        ownerUserId: targetUserId,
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
      const authed: AuthState = { status: 'authenticated', userId: targetUserId };
      setState(authed, state.userId === targetUserId ? accountHandle : null);
      options.onSignedIn?.(targetUserId);
      return authed;
    },

    async signOut(): Promise<void> {
      sessionGeneration++;
      lastSettledCallback = null;
      inflightCallbacks.clear();
      await options.onBeforeSignOut?.();
      await wipePrivateTables(db);
      try {
        await supabase.auth.signOut();
      } catch {
        // Local data is already wiped; always return to signed_out even if remote signOut errors.
      } finally {
        setState({ status: 'signed_out', userId: null });
      }
    },

    dispose(): void {
      accountHandle = null;
      sessionGeneration++;
      subscription.unsubscribe();
      listeners.clear();
      inflightCallbacks.clear();
      activeCallbackPromise = null;
      lastSettledCallback = null;
    },
  };
}
