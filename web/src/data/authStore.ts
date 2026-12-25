import { wipePrivateTables, type AttendoDb } from './db';

/**
 * Minimal user shape read from Supabase Auth.
 * Intentionally ignores email, avatar, username, and user_metadata — zero GitHub metadata
 * is ever persisted or exposed (only opaque `id` and `is_anonymous` guard).
 */
export interface AuthUserLike {
  readonly id: string;
  readonly is_anonymous?: boolean;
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

export type AuthStatus = 'loading' | 'signed_out' | 'authenticated' | 'account_gone';

/** Public state exposed to UI: strictly status + opaque userId (zero GitHub metadata). */
export interface AuthState {
  readonly status: AuthStatus;
  readonly userId: string | null;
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
  subscribe(listener: (state: AuthState) => void): () => void;
  bootstrap(): Promise<AuthState>;
  signInWithGitHub(): Promise<{ ok: boolean; error?: string }>;
  handleAuthCallback(callbackUrl: string): Promise<AuthCallbackResult>;
  signOut(): Promise<void>;
  dispose(): void;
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

/**
 * Mandatory GitHub PKCE auth store for Attendo Web.
 *
 * - Never calls `signInAnonymously()` and refuses anonymous JWTs (`0022` `is_linked_account`).
 * - Exposes only opaque `userId` (never GitHub name, email, avatar, or token).
 * - Handles `user_not_found` after token refresh by transitioning to `account_gone`.
 * - `signOut()` pauses sync, wipes all private IndexedDB tables (C4), and clears Supabase session.
 */
export function createAuthStore(options: AuthStoreOptions): AuthStore {
  const { supabase, db } = options;
  const origin = options.origin ?? defaultOrigin();
  const replaceUrl = options.replaceUrl ?? defaultReplaceUrl;

  let state: AuthState = { status: 'loading', userId: null };
  const listeners = new Set<(next: AuthState) => void>();

  function setState(next: AuthState): void {
    state = next;
    for (const listener of listeners) {
      listener(state);
    }
  }

  async function validateSessionUser(user: AuthUserLike): Promise<AuthState> {
    if (user.is_anonymous === true) {
      await supabase.auth.signOut();
      const signedOut: AuthState = { status: 'signed_out', userId: null };
      setState(signedOut);
      return signedOut;
    }

    const { data, error } = await supabase.auth.getUser();
    if (isUserNotFoundError(error)) {
      await options.onBeforeSignOut?.();
      await supabase.auth.signOut();
      const gone: AuthState = { status: 'account_gone', userId: null };
      setState(gone);
      return gone;
    }
    if (error || !data.user || data.user.is_anonymous === true) {
      const signedOut: AuthState = { status: 'signed_out', userId: null };
      setState(signedOut);
      return signedOut;
    }

    const authed: AuthState = { status: 'authenticated', userId: data.user.id };
    setState(authed);
    options.onSignedIn?.(data.user.id);
    return authed;
  }

  const {
    data: { subscription },
  } = supabase.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_OUT' || !session?.user) {
      if (state.status !== 'account_gone') {
        setState({ status: 'signed_out', userId: null });
      }
      return;
    }
    if (event === 'TOKEN_REFRESHED' || event === 'SIGNED_IN') {
      void validateSessionUser(session.user);
    }
  });

  return {
    getState(): AuthState {
      return state;
    },

    subscribe(listener: (next: AuthState) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    async bootstrap(): Promise<AuthState> {
      const { data, error } = await supabase.auth.getSession();
      if (error || !data.session?.user) {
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
      const oauthError = parsed.searchParams.get('error_description') ?? parsed.searchParams.get('error');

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

      const { data, error } = await supabase.auth.exchangeCodeForSession(code);
      if (isUserNotFoundError(error)) {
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
      setState({ status: 'authenticated', userId });
      options.onSignedIn?.(userId);
      return { ok: true, userId };
    },

    async signOut(): Promise<void> {
      await options.onBeforeSignOut?.();
      await wipePrivateTables(db);
      await supabase.auth.signOut();
      setState({ status: 'signed_out', userId: null });
    },

    dispose(): void {
      subscription.unsubscribe();
      listeners.clear();
    },
  };
}
