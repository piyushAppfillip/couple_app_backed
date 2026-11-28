import { createLogger } from '../../lib/logger';

const log = createLogger('auth.errors');

/**
 * Every failure the auth layer can raise, as a stable code the UI maps to translated text
 * (i18n key `auth.errors.<code>`). Raw Supabase messages are never shown to users.
 */
export type AuthErrorCode =
  | 'validation_failed'
  | 'age_required'
  | 'invalid_credentials'
  | 'email_taken'
  | 'weak_password'
  | 'same_password'
  | 'email_not_confirmed'
  | 'rate_limited'
  | 'network'
  | 'session_expired'
  | 'user_not_found'
  | 'cancelled'
  | 'unknown';

export type FieldErrors = Partial<Record<'name' | 'email' | 'password', string>>;

export class AppAuthError extends Error {
  readonly code: AuthErrorCode;
  /** i18n key for the message. */
  readonly i18nKey: string;
  /** Per-field i18n keys, set only for validation_failed. */
  readonly fields?: FieldErrors;

  constructor(code: AuthErrorCode, options?: { fields?: FieldErrors; cause?: unknown }) {
    super(code);
    this.name = 'AppAuthError';
    this.code = code;
    this.i18nKey = `auth.errors.${code}`;
    this.fields = options?.fields;
    if (options?.cause !== undefined) (this as { cause?: unknown }).cause = options.cause;
  }
}

type SupabaseLikeError = { code?: unknown; status?: unknown; name?: unknown; message?: unknown };

// Supabase Auth error codes -> ours. https://supabase.com/docs/reference/javascript/auth-error-codes
const CODE_MAP: Record<string, AuthErrorCode> = {
  invalid_credentials: 'invalid_credentials',
  user_already_exists: 'email_taken',
  email_exists: 'email_taken',
  weak_password: 'weak_password',
  same_password: 'same_password',
  email_not_confirmed: 'email_not_confirmed',
  over_request_rate_limit: 'rate_limited',
  over_email_send_rate_limit: 'rate_limited',
  over_sms_send_rate_limit: 'rate_limited',
  user_not_found: 'user_not_found',
  validation_failed: 'validation_failed',
  email_address_invalid: 'validation_failed',
  // The refresh token was used, revoked or expired: the person has to log in again.
  refresh_token_not_found: 'session_expired',
  refresh_token_already_used: 'session_expired',
  session_not_found: 'session_expired',
  session_expired: 'session_expired',
  bad_jwt: 'session_expired',
};

export function toAuthError(error: unknown): AppAuthError {
  if (error instanceof AppAuthError) return error;
  const e = (error ?? {}) as SupabaseLikeError;

  if (typeof e.code === 'string' && CODE_MAP[e.code]) {
    return new AppAuthError(CODE_MAP[e.code] as AuthErrorCode, { cause: error });
  }
  if (typeof e.code === 'string' && e.status !== 429 && e.status !== 401 && e.status !== 0) {
    // A code Supabase added that we have not mapped yet: worth knowing about.
    log.warn('unmapped Supabase auth error code', { supabaseCode: e.code, status: e.status, name: e.name });
  }
  if (e.status === 429) return new AppAuthError('rate_limited', { cause: error });
  if (e.status === 401) return new AppAuthError('session_expired', { cause: error });
  // Offline, DNS failure, timeout (supabase-js: AuthRetryableFetchError, status 0 or 5xx)
  if (
    e.name === 'AuthRetryableFetchError' ||
    e.name === 'FunctionsFetchError' ||
    e.status === 0 ||
    (typeof e.message === 'string' && /network request failed|failed to fetch/i.test(e.message))
  ) {
    return new AppAuthError('network', { cause: error });
  }
  return new AppAuthError('unknown', { cause: error });
}
