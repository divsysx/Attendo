import {
  createClient,
  type SupabaseClient,
  type SupabaseClientOptions,
} from '@supabase/supabase-js';

/**
 * Builds mandatory PKCE options for `@supabase/supabase-js` v2.
 *
 * - `flowType: 'pkce'` (never implicit; never anonymous).
 * - `detectSessionInUrl: false` so `/auth/callback` runs explicit `exchangeCodeForSession`
 *   and strips `?code`/`?state` cleanly via `history.replaceState`.
 * - Uses `navigator.locks` when available so multi-tab token refreshes serialize cleanly.
 */
export function buildSupabaseClientOptions(): SupabaseClientOptions<'public'> {
  const hasWebLocks =
    typeof navigator !== 'undefined' &&
    typeof navigator.locks !== 'undefined' &&
    typeof navigator.locks.request === 'function';

  const auth: NonNullable<SupabaseClientOptions<'public'>['auth']> = {
    flowType: 'pkce',
    detectSessionInUrl: false,
    persistSession: true,
    autoRefreshToken: true,
    ...(hasWebLocks
      ? {
          lock: async <R>(
            name: string,
            acquireTimeout: number,
            fn: () => Promise<R>,
          ): Promise<R> => {
            const timeoutMs = acquireTimeout > 0 ? acquireTimeout : 10_000;
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), timeoutMs);
            try {
              return await navigator.locks.request(
                name,
                { signal: controller.signal },
                async () => {
                  clearTimeout(timer);
                  return fn();
                },
              );
            } catch (err) {
              clearTimeout(timer);
              // On suspended Safari/iOS PWA tabs, a stale lock can abort the request;
              // fall back to running `fn` directly rather than deadlocking auth/sync.
              if (err instanceof DOMException && err.name === 'AbortError') {
                return fn();
              }
              throw err;
            }
          },
        }
      : {}),
  };

  return { auth };
}

export function createSupabaseBrowserClient(
  url: string,
  publishableKey: string,
): SupabaseClient {
  if (!url || !publishableKey) {
    throw new Error(
      'Missing VITE_SUPABASE_URL or VITE_SUPABASE_PUBLISHABLE_KEY for Supabase client.',
    );
  }
  return createClient(url, publishableKey, buildSupabaseClientOptions());
}

export function createSupabaseFromEnv(): SupabaseClient | null {
  const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
  const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined;
  if (!url || !key) return null;
  return createSupabaseBrowserClient(url, key);
}
