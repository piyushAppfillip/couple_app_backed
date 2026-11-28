import { resetLogging, setLogLevel, setTransports, type LogEntry } from '../../../lib/logger';
import { createAuthApi } from '../api';
import { AppAuthError } from '../errors';
import { fakeClient } from './fakeClient';

let logs: LogEntry[];
const text = () => JSON.stringify(logs);
const byLevel = (level: string) => logs.filter((l) => l.level === level);

beforeEach(() => {
  resetLogging();
  logs = [];
  setTransports([(e) => logs.push(e)]);
  setLogLevel('debug');
});
afterAll(() => resetLogging());

const session = {
  access_token: 'AT-SECRET-ACCESS',
  refresh_token: 'RT-SECRET-REFRESH',
  user: { id: '123e4567-e89b-12d3-a456-426614174000' },
};

describe('auth API logging', () => {
  test('a successful sign-in logs start and ok with a short user id and a duration', async () => {
    const { client, auth } = fakeClient();
    auth.signInWithPassword.mockResolvedValue({ data: { session }, error: null });
    await createAuthApi(client).signIn({ email: 'maya@example.com', password: 'hunter2hunter2' });
    expect(logs.map((l) => `${l.level}:${l.message}`)).toEqual(['debug:signIn: start', 'info:signIn: ok']);
    expect(logs[1]?.namespace).toBe('auth.api');
    expect(logs[1]?.context).toMatchObject({ userId: '123e4567' });
    expect(typeof logs[1]?.context?.durationMs).toBe('number');
  });

  test('a problem while building log context can never break the call being logged', async () => {
    const { client, auth } = fakeClient();
    // a session with no user object: the log description of the result would throw
    auth.signInWithPassword.mockResolvedValue({ data: { session: { access_token: 'ok' } }, error: null });
    await expect(createAuthApi(client).signIn({ email: 'a@b.co', password: 'x' })).resolves.toMatchObject({
      access_token: 'ok',
    });
    expect(byLevel('info').map((l) => l.message)).toEqual(['signIn: ok']);
  });

  test('a throwing log transport can never break the call either', async () => {
    const { client, auth } = fakeClient();
    auth.signInWithPassword.mockResolvedValue({ data: { session }, error: null });
    setTransports([
      () => {
        throw new Error('transport down');
      },
    ]);
    await expect(createAuthApi(client).signIn({ email: 'a@b.co', password: 'x' })).resolves.toBeDefined();
  });

  test('never logs passwords, tokens or the email, on success or failure', async () => {
    const { client, auth } = fakeClient();
    auth.signInWithPassword.mockResolvedValueOnce({ data: { session }, error: null });
    auth.signInWithPassword.mockResolvedValueOnce({
      data: {},
      error: { code: 'invalid_credentials', status: 400, message: 'Invalid login for maya@example.com' },
    });
    const api = createAuthApi(client);
    await api.signIn({ email: 'maya@example.com', password: 'hunter2hunter2' });
    await api.signIn({ email: 'maya@example.com', password: 'hunter2hunter2' }).catch(() => undefined);
    for (const secret of ['hunter2hunter2', 'AT-SECRET-ACCESS', 'RT-SECRET-REFRESH', 'maya@example.com']) {
      expect(text()).not.toContain(secret);
    }
  });

  test('a wrong password is a warning, not an error', async () => {
    const { client, auth } = fakeClient();
    auth.signInWithPassword.mockResolvedValue({ data: {}, error: { code: 'invalid_credentials', status: 400 } });
    await createAuthApi(client).signIn({ email: 'a@b.co', password: 'x' }).catch(() => undefined);
    expect(byLevel('error')).toHaveLength(0);
    expect(byLevel('warn')).toHaveLength(1);
    expect(byLevel('warn')[0]?.context).toMatchObject({ code: 'invalid_credentials' });
  });

  test('being offline is a warning too', async () => {
    const { client, auth } = fakeClient();
    auth.signInWithPassword.mockResolvedValue({ data: {}, error: { name: 'AuthRetryableFetchError', status: 0 } });
    await createAuthApi(client).signIn({ email: 'a@b.co', password: 'x' }).catch(() => undefined);
    expect(byLevel('warn')[0]?.context).toMatchObject({ code: 'network' });
    expect(byLevel('error')).toHaveLength(0);
  });

  test('an unexpected fault is logged as an error with the original error attached', async () => {
    const { client, auth } = fakeClient();
    auth.signInWithPassword.mockRejectedValue(new TypeError('boom'));
    await expect(createAuthApi(client).signIn({ email: 'a@b.co', password: 'x' })).rejects.toMatchObject({
      code: 'unknown',
    });
    const error = byLevel('error')[0];
    expect(error?.message).toBe('signIn: failed');
    expect(error?.context).toMatchObject({ code: 'unknown', error: { name: 'TypeError', message: 'boom' } });
  });

  test('always rejects with an AppAuthError, even when something else was thrown', async () => {
    const { client, auth } = fakeClient();
    auth.refreshSession.mockRejectedValue(new Error('socket closed'));
    await expect(createAuthApi(client).refreshSession()).rejects.toBeInstanceOf(AppAuthError);
  });

  test('validation failures log which fields were wrong, never their values', async () => {
    const { client } = fakeClient();
    await createAuthApi(client)
      .signUp({ name: 'Maya', email: 'not-an-email', password: 'short', ageConfirmed: true })
      .catch(() => undefined);
    expect(byLevel('warn')[0]?.context).toMatchObject({ code: 'validation_failed', fields: ['email', 'password'] });
    expect(text()).not.toContain('not-an-email');
  });

  test('sign-up logs whether email confirmation is pending, without the address', async () => {
    const { client, auth } = fakeClient();
    auth.signUp.mockResolvedValue({ data: { user: { id: 'abcdef12-0000' }, session: null }, error: null });
    await createAuthApi(client).signUp({
      name: 'Maya', email: 'maya@example.com', password: 'correct-horse', ageConfirmed: true,
    });
    expect(byLevel('info')[0]?.context).toMatchObject({ userId: 'abcdef12', needsEmailConfirmation: true });
    expect(text()).not.toContain('maya@example.com');
    expect(text()).not.toContain('correct-horse');
  });

  test('email links are never logged: the URL carries the tokens', async () => {
    const { client } = fakeClient();
    const api = createAuthApi(client);
    await api.handleAuthLink('twofold://auth/callback#access_token=SECRETAT&refresh_token=SECRETRT&type=recovery');
    await api.handleAuthLink('twofold://auth/callback?code=SECRETCODE&type=recovery');
    expect(text()).not.toMatch(/SECRETAT|SECRETRT|SECRETCODE/);
    expect(byLevel('info').map((l) => l.context?.kind)).toEqual(['session', 'session']);
  });

  test('password reset logs nothing that identifies the address', async () => {
    const { client } = fakeClient();
    await createAuthApi(client).requestPasswordReset('maya@example.com');
    expect(text()).not.toMatch(/maya|example\.com/);
  });

  test('a social sign-in logs the provider; a profile-update failure is a warning', async () => {
    const { client, auth, from } = fakeClient();
    auth.signInWithIdToken.mockResolvedValue({ data: { user: { id: 'abcdef12-0000' }, session }, error: null });
    from.mockImplementation(() => {
      throw new Error('rls denied');
    });
    await createAuthApi(client).signInWithProvider({
      provider: 'apple', idToken: 'ID-TOKEN-SECRET', nonce: 'NONCE-SECRET', fullName: 'Maya', ageConfirmed: true,
    });
    expect(byLevel('debug')[0]?.context).toEqual({ provider: 'apple' });
    expect(byLevel('warn')[0]?.message).toMatch(/profile update failed/);
    expect(text()).not.toMatch(/ID-TOKEN-SECRET|NONCE-SECRET|AT-SECRET-ACCESS/);
  });

  test('auth state changes: sign-in/out at info, routine refreshes at debug', () => {
    const { client, auth } = fakeClient();
    let listener: (event: string, s: unknown) => void = () => undefined;
    auth.onAuthStateChange.mockImplementation((cb: typeof listener) => {
      listener = cb;
      return { data: { subscription: { unsubscribe: jest.fn() } } };
    });
    createAuthApi(client).onAuthStateChange(() => undefined);
    listener('TOKEN_REFRESHED', session);
    listener('SIGNED_OUT', null);
    expect(logs.map((l) => `${l.level}:${l.context?.event}`)).toEqual(['debug:TOKEN_REFRESHED', 'info:SIGNED_OUT']);
    expect(logs[0]?.context).toMatchObject({ signedIn: true, userId: '123e4567' });
    expect(text()).not.toMatch(/AT-SECRET|RT-SECRET/);
  });

  test('an account deleted but whose local sign-out then fails is a warning, not a failure', async () => {
    const { client, auth } = fakeClient();
    auth.signOut.mockRejectedValue(new Error('storage busy'));
    await expect(createAuthApi(client).deleteAccount()).resolves.toBeUndefined();
    expect(byLevel('warn').map((l) => l.message)).toContain(
      'deleteAccount: account deleted but clearing the local session failed',
    );
  });
});
