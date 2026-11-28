import { AppAuthError, toAuthError } from '../errors';

describe('toAuthError', () => {
  test.each([
    [{ code: 'invalid_credentials', status: 400 }, 'invalid_credentials'],
    [{ code: 'user_already_exists', status: 422 }, 'email_taken'],
    [{ code: 'email_exists', status: 422 }, 'email_taken'],
    [{ code: 'weak_password', status: 422 }, 'weak_password'],
    [{ code: 'email_not_confirmed', status: 400 }, 'email_not_confirmed'],
    [{ code: 'over_request_rate_limit', status: 429 }, 'rate_limited'],
    [{ code: 'over_email_send_rate_limit', status: 429 }, 'rate_limited'],
    [{ code: 'refresh_token_not_found', status: 400 }, 'session_expired'],
    [{ code: 'refresh_token_already_used', status: 400 }, 'session_expired'],
    [{ code: 'session_not_found', status: 403 }, 'session_expired'],
    [{ status: 429 }, 'rate_limited'],
    [{ status: 401 }, 'session_expired'],
    [{ name: 'AuthRetryableFetchError', status: 0 }, 'network'],
    [{ name: 'FunctionsFetchError' }, 'network'],
    [new TypeError('Network request failed'), 'network'],
    [{ code: 'something_new' }, 'unknown'],
    [undefined, 'unknown'],
    ['boom', 'unknown'],
  ])('%j -> %s', (input, expected) => {
    expect(toAuthError(input).code).toBe(expected);
  });

  test('exposes an i18n key and keeps the original error as cause', () => {
    const original = { code: 'invalid_credentials', message: 'Invalid login credentials' };
    const err = toAuthError(original);
    expect(err.i18nKey).toBe('auth.errors.invalid_credentials');
    expect((err as { cause?: unknown }).cause).toBe(original);
    // the raw Supabase message is never the user-facing message
    expect(err.message).toBe('invalid_credentials');
  });

  test('passes an AppAuthError through unchanged', () => {
    const e = new AppAuthError('age_required');
    expect(toAuthError(e)).toBe(e);
  });
});
