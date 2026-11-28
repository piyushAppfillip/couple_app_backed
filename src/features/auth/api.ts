import type { Session, SupabaseClient, User } from '@supabase/supabase-js';
import { createLogger, shortId } from '../../lib/logger';
import { AppAuthError, toAuthError, type AuthErrorCode } from './errors';
import {
  normalizeEmail,
  validateEmail,
  validatePassword,
  validateSignUp,
} from './validation';

const log = createLogger('auth.api');

export type SignUpInput = {
  name: string;
  email: string;
  password: string;
  /** The person confirmed they are 18 or over. Required. */
  ageConfirmed: boolean;
  /** Where the confirmation email link opens the app, e.g. `twofold://auth/callback`. */
  emailRedirectTo?: string;
};

export type SignUpResult = {
  user: User | null;
  session: Session | null;
  /** True when Supabase wants the email confirmed before a session exists. */
  needsEmailConfirmation: boolean;
};

export type SocialProvider = 'apple' | 'google';

export type SocialSignInInput = {
  provider: SocialProvider;
  /** The identity token from Apple / Google sign-in on the device. */
  idToken: string;
  /** The raw nonce whose hash was sent to the provider (Apple requires one). */
  nonce?: string;
  /** Apple only returns the name on the very first sign-in, so pass it when present. */
  fullName?: string;
  ageConfirmed: boolean;
};

export type AuthLinkResult =
  | { kind: 'session'; type: 'recovery' | 'signup' | 'magiclink' | 'invite' | 'email_change' | 'unknown' }
  | { kind: 'ignored' };

/** Parses `a=1&b=2` (from a URL query or fragment) without relying on URL support in the runtime. */
export function parseParams(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of raw.split('&')) {
    if (!pair) continue;
    const i = pair.indexOf('=');
    const key = decodeURIComponent(i === -1 ? pair : pair.slice(0, i));
    out[key] = i === -1 ? '' : decodeURIComponent(pair.slice(i + 1).replace(/\+/g, ' '));
  }
  return out;
}

// Failures that are part of normal use (a typo, no signal, an expired link): logged as warnings.
// Anything else is a fault and logged as an error.
const EXPECTED_FAILURES: ReadonlySet<AuthErrorCode> = new Set([
  'validation_failed',
  'age_required',
  'invalid_credentials',
  'email_taken',
  'weak_password',
  'same_password',
  'email_not_confirmed',
  'rate_limited',
  'network',
  'session_expired',
  'user_not_found',
  'cancelled',
]);

/** Building log context must never be able to break the call being logged. */
function safely(build: () => Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  try {
    return build();
  } catch {
    return undefined;
  }
}

type Instrumentation<A extends unknown[], R> = {
  /** Safe context for the start of the call. Never include credentials, emails or names. */
  args?: (...args: A) => Record<string, unknown>;
  /** Safe context for a successful result. */
  result?: (result: R) => Record<string, unknown>;
};

/**
 * Wraps one API call: logs start (debug), success (info) or failure (warn/error) with the
 * duration, and always rejects with an AppAuthError so callers handle a single error type.
 */
function instrument<A extends unknown[], R>(
  op: string,
  fn: (...args: A) => Promise<R>,
  options: Instrumentation<A, R> = {},
): (...args: A) => Promise<R> {
  return async (...args: A): Promise<R> => {
    const started = Date.now();
    log.debug(`${op}: start`, safely(() => options.args?.(...args)));
    try {
      const result = await fn(...args);
      log.info(`${op}: ok`, { durationMs: Date.now() - started, ...safely(() => options.result?.(result)) });
      return result;
    } catch (thrown) {
      const error = toAuthError(thrown);
      const context: Record<string, unknown> = {
        durationMs: Date.now() - started,
        code: error.code,
        ...(error.fields ? { fields: Object.keys(error.fields) } : {}),
      };
      if (EXPECTED_FAILURES.has(error.code)) {
        log.warn(`${op}: failed`, context);
      } else {
        log.error(`${op}: failed`, { ...context, error: thrown });
      }
      throw error;
    }
  };
}

/**
 * All authentication calls. Takes the Supabase client as a parameter so the logic can be
 * tested without a real project. The app uses the ready-made instance from ./index.
 */
export function createAuthApi(client: SupabaseClient) {
  const auth = client.auth;

  /** Creates the account. The profile row is made by a database trigger from this metadata. */
  async function signUp(input: SignUpInput): Promise<SignUpResult> {
    const fields = validateSignUp(input);
    if (Object.keys(fields).length > 0) throw new AppAuthError('validation_failed', { fields });
    if (!input.ageConfirmed) throw new AppAuthError('age_required');

    const { data, error } = await auth.signUp({
      email: normalizeEmail(input.email),
      password: input.password,
      options: {
        data: { name: input.name.trim(), age_confirmed: true },
        emailRedirectTo: input.emailRedirectTo,
      },
    });
    if (error) throw toAuthError(error);
    // With email confirmation on, signing up an address that already exists also "succeeds" with no
    // session, on purpose, so that nobody can probe which emails have accounts. We do the same.
    return { user: data.user, session: data.session, needsEmailConfirmation: data.session === null };
  }

  async function signIn(input: { email: string; password: string }): Promise<Session> {
    const emailProblem = validateEmail(input.email);
    if (emailProblem) throw new AppAuthError('validation_failed', { fields: { email: emailProblem } });
    if (input.password.length === 0) {
      throw new AppAuthError('validation_failed', { fields: { password: 'auth.validation.password_required' } });
    }
    const { data, error } = await auth.signInWithPassword({
      email: normalizeEmail(input.email),
      password: input.password,
    });
    if (error) throw toAuthError(error);
    return data.session;
  }

  /** Apple / Google. Creates the account on first use, signs in afterwards. */
  async function signInWithProvider(input: SocialSignInInput): Promise<Session> {
    if (!input.ageConfirmed) throw new AppAuthError('age_required');
    const { data, error } = await auth.signInWithIdToken({
      provider: input.provider,
      token: input.idToken,
      nonce: input.nonce,
    });
    if (error) throw toAuthError(error);

    const userId = data.user.id;
    // Best effort: record the 18+ confirmation, and the name if the profile has none yet.
    try {
      await client
        .from('profiles')
        .update({ age_confirmed_at: new Date().toISOString() })
        .eq('id', userId)
        .is('age_confirmed_at', null);
      const name = input.fullName?.trim();
      if (name) {
        await client.from('profiles').update({ name }).eq('id', userId).eq('name', '');
      }
    } catch (profileError) {
      // The session is valid either way; the app can ask again on the next screen.
      log.warn('signInWithProvider: profile update failed (sign-in still succeeded)', {
        userId: shortId(userId),
        error: profileError,
      });
    }
    return data.session;
  }

  async function signOut(scope: 'local' | 'global' | 'others' = 'local'): Promise<void> {
    const { error } = await auth.signOut({ scope });
    if (error && toAuthError(error).code !== 'session_expired') throw toAuthError(error);
  }

  /** Forces a token refresh now. Normally unnecessary: the client refreshes automatically. */
  async function refreshSession(): Promise<Session> {
    const { data, error } = await auth.refreshSession();
    if (error) throw toAuthError(error);
    if (!data.session) throw new AppAuthError('session_expired');
    return data.session;
  }

  async function getSession(): Promise<Session | null> {
    const { data, error } = await auth.getSession();
    if (error) throw toAuthError(error);
    return data.session;
  }

  /** The current access token, for calling our own endpoints; null when signed out. */
  async function getAccessToken(): Promise<string | null> {
    return (await getSession())?.access_token ?? null;
  }

  /** Always resolves for a well-formed address, so the answer never reveals who has an account. */
  async function requestPasswordReset(email: string, redirectTo?: string): Promise<void> {
    const problem = validateEmail(email);
    if (problem) throw new AppAuthError('validation_failed', { fields: { email: problem } });
    const { error } = await auth.resetPasswordForEmail(normalizeEmail(email), { redirectTo });
    if (error && toAuthError(error).code !== 'user_not_found') throw toAuthError(error);
  }

  /** Step 2 of a reset: after the link opened the app (see handleAuthLink), set the new password. */
  async function updatePassword(newPassword: string): Promise<void> {
    const problem = validatePassword(newPassword);
    if (problem) throw new AppAuthError('validation_failed', { fields: { password: problem } });
    const { error } = await auth.updateUser({ password: newPassword });
    if (error) throw toAuthError(error);
  }

  async function resendConfirmation(email: string, emailRedirectTo?: string): Promise<void> {
    const problem = validateEmail(email);
    if (problem) throw new AppAuthError('validation_failed', { fields: { email: problem } });
    const { error } = await auth.resend({
      type: 'signup',
      email: normalizeEmail(email),
      options: { emailRedirectTo },
    });
    if (error) throw toAuthError(error);
  }

  /**
   * Handles a deep link from a confirmation or reset email. Supports both link styles:
   *   twofold://auth/callback?code=...                      (PKCE, what we use)
   *   twofold://auth/callback#access_token=...&refresh_token=...&type=recovery
   * Returns what the link was for, so the caller can route (e.g. recovery -> new password screen).
   * The URL itself is never logged: it carries the tokens.
   */
  async function handleAuthLink(url: string): Promise<AuthLinkResult> {
    const hashAt = url.indexOf('#');
    const queryAt = url.indexOf('?');
    const query = queryAt === -1 ? {} : parseParams(url.slice(queryAt + 1, hashAt === -1 ? undefined : hashAt));
    const fragment = hashAt === -1 ? {} : parseParams(url.slice(hashAt + 1));
    const params = { ...query, ...fragment };

    if (params.error_code || params.error) {
      throw toAuthError({ code: params.error_code, message: params.error_description });
    }
    const type = isLinkType(params.type) ? params.type : 'unknown';

    if (params.code) {
      const { error } = await auth.exchangeCodeForSession(params.code);
      if (error) throw toAuthError(error);
      return { kind: 'session', type };
    }
    if (params.access_token && params.refresh_token) {
      const { error } = await auth.setSession({
        access_token: params.access_token,
        refresh_token: params.refresh_token,
      });
      if (error) throw toAuthError(error);
      return { kind: 'session', type };
    }
    return { kind: 'ignored' };
  }

  /**
   * Deletes the account: the delete-account Edge Function removes the user's data and auth
   * user (and archives the couple), then the device session is cleared.
   */
  async function deleteAccount(): Promise<void> {
    const { error } = await client.functions.invoke('delete-account', { method: 'POST' });
    if (error) throw toAuthError(error);
    await auth.signOut({ scope: 'local' }).catch((signOutError: unknown) => {
      log.warn('deleteAccount: account deleted but clearing the local session failed', { error: signOutError });
    });
  }

  /** Subscribe to sign-in, sign-out, token refresh and user updates. Returns the unsubscribe. */
  function onAuthStateChange(callback: (session: Session | null) => void): () => void {
    const { data } = auth.onAuthStateChange((event, session) => {
      // Sign-in/out and recovery are worth an info line; routine token refreshes are debug.
      const important = event === 'SIGNED_IN' || event === 'SIGNED_OUT' || event === 'PASSWORD_RECOVERY';
      (important ? log.info : log.debug)('auth state change', {
        event,
        signedIn: session !== null,
        userId: shortId(session?.user?.id),
      });
      callback(session);
    });
    return () => data.subscription.unsubscribe();
  }

  return {
    signUp: instrument('signUp', signUp, {
      result: (r) => ({ userId: shortId(r.user?.id), needsEmailConfirmation: r.needsEmailConfirmation }),
    }),
    signIn: instrument('signIn', signIn, { result: (s) => ({ userId: shortId(s.user.id) }) }),
    signInWithProvider: instrument('signInWithProvider', signInWithProvider, {
      args: (input) => ({ provider: input.provider }),
      result: (s) => ({ userId: shortId(s.user.id) }),
    }),
    signOut: instrument<[scope?: 'local' | 'global' | 'others'], void>('signOut', signOut, {
      args: (scope) => ({ scope: scope ?? 'local' }),
    }),
    refreshSession: instrument('refreshSession', refreshSession),
    getSession: instrument('getSession', getSession, { result: (s) => ({ signedIn: s !== null }) }),
    getAccessToken: instrument('getAccessToken', getAccessToken, { result: (t) => ({ signedIn: t !== null }) }),
    requestPasswordReset: instrument('requestPasswordReset', requestPasswordReset),
    updatePassword: instrument('updatePassword', updatePassword),
    resendConfirmation: instrument('resendConfirmation', resendConfirmation),
    handleAuthLink: instrument('handleAuthLink', handleAuthLink, { result: (r) => ({ kind: r.kind }) }),
    deleteAccount: instrument('deleteAccount', deleteAccount),
    onAuthStateChange,
  };
}

const LINK_TYPES = ['recovery', 'signup', 'magiclink', 'invite', 'email_change'] as const;
function isLinkType(v: string | undefined): v is (typeof LINK_TYPES)[number] {
  return v !== undefined && (LINK_TYPES as readonly string[]).includes(v);
}

export type AuthApi = ReturnType<typeof createAuthApi>;
