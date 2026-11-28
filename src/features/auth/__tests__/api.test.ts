import { createAuthApi, parseParams } from '../api';
import { AppAuthError } from '../errors';
import { fakeClient } from './fakeClient';


const goodSignUp = {
  name: ' Maya ',
  email: ' Maya@Example.com ',
  password: 'correct-horse',
  ageConfirmed: true,
};

describe('signUp', () => {
  test('rejects bad input before calling Supabase, listing every field', async () => {
    const { client, auth } = fakeClient();
    const api = createAuthApi(client);
    const err = await api.signUp({ ...goodSignUp, name: '', email: 'x', password: '1' }).catch((e) => e);
    expect(err).toBeInstanceOf(AppAuthError);
    expect(err.code).toBe('validation_failed');
    expect(Object.keys(err.fields).sort()).toEqual(['email', 'name', 'password']);
    expect(auth.signUp).not.toHaveBeenCalled();
  });

  test('requires the 18+ confirmation', async () => {
    const { client, auth } = fakeClient();
    await expect(createAuthApi(client).signUp({ ...goodSignUp, ageConfirmed: false })).rejects.toMatchObject({
      code: 'age_required',
    });
    expect(auth.signUp).not.toHaveBeenCalled();
  });

  test('normalises the email and sends name + age confirmation as metadata', async () => {
    const { client, auth } = fakeClient();
    auth.signUp.mockResolvedValue({ data: { user: { id: 'u1' }, session: { access_token: 'a' } }, error: null });
    const result = await createAuthApi(client).signUp({ ...goodSignUp, emailRedirectTo: 'twofold://auth/callback' });
    expect(auth.signUp).toHaveBeenCalledWith({
      email: 'maya@example.com',
      password: 'correct-horse',
      options: { data: { name: 'Maya', age_confirmed: true }, emailRedirectTo: 'twofold://auth/callback' },
    });
    expect(result.needsEmailConfirmation).toBe(false);
  });

  test('no session back means the email must be confirmed first', async () => {
    const { client, auth } = fakeClient();
    auth.signUp.mockResolvedValue({ data: { user: { id: 'u1' }, session: null }, error: null });
    expect((await createAuthApi(client).signUp(goodSignUp)).needsEmailConfirmation).toBe(true);
  });

  test('maps Supabase errors to our codes', async () => {
    const { client, auth } = fakeClient();
    auth.signUp.mockResolvedValue({ data: {}, error: { code: 'weak_password', status: 422 } });
    await expect(createAuthApi(client).signUp(goodSignUp)).rejects.toMatchObject({ code: 'weak_password' });
  });
});

describe('signIn', () => {
  test('returns the session', async () => {
    const { client, auth } = fakeClient();
    auth.signInWithPassword.mockResolvedValue({ data: { session: { access_token: 'a', refresh_token: 'r' } }, error: null });
    const session = await createAuthApi(client).signIn({ email: 'Maya@Example.com', password: 'pw' });
    expect(auth.signInWithPassword).toHaveBeenCalledWith({ email: 'maya@example.com', password: 'pw' });
    expect(session.access_token).toBe('a');
  });

  test('wrong password -> invalid_credentials (same code whether the email exists or not)', async () => {
    const { client, auth } = fakeClient();
    auth.signInWithPassword.mockResolvedValue({ data: {}, error: { code: 'invalid_credentials', status: 400 } });
    await expect(createAuthApi(client).signIn({ email: 'a@b.co', password: 'x' })).rejects.toMatchObject({
      code: 'invalid_credentials',
    });
  });

  test('empty password never reaches the network', async () => {
    const { client, auth } = fakeClient();
    await expect(createAuthApi(client).signIn({ email: 'a@b.co', password: '' })).rejects.toMatchObject({
      code: 'validation_failed',
    });
    expect(auth.signInWithPassword).not.toHaveBeenCalled();
  });
});

describe('signInWithProvider', () => {
  test('exchanges the identity token and records age + name on the profile', async () => {
    const { client, auth, profileCalls } = fakeClient();
    auth.signInWithIdToken.mockResolvedValue({ data: { user: { id: 'u1' }, session: { access_token: 'a' } }, error: null });
    await createAuthApi(client).signInWithProvider({
      provider: 'apple', idToken: 'tok', nonce: 'n', fullName: ' Maya ', ageConfirmed: true,
    });
    expect(auth.signInWithIdToken).toHaveBeenCalledWith({ provider: 'apple', token: 'tok', nonce: 'n' });
    expect(profileCalls).toHaveLength(2);

    // 18+ confirmation: only written if it was never recorded (a returning user keeps the original date)
    const [age, name] = profileCalls;
    expect(Object.keys(age?.patch as object)).toEqual(['age_confirmed_at']);
    expect(age?.eq).toEqual([['id', 'u1']]);
    expect(age?.is).toEqual(['age_confirmed_at', null]);

    // name: only filled in while the profile name is still empty (never overwrites a chosen name)
    expect(name?.patch).toEqual({ name: 'Maya' });
    expect(name?.eq).toEqual([['id', 'u1'], ['name', '']]);
  });

  test('without a name from the provider, only the age confirmation is written', async () => {
    const { client, auth, profileCalls } = fakeClient();
    auth.signInWithIdToken.mockResolvedValue({ data: { user: { id: 'u1' }, session: { access_token: 'a' } }, error: null });
    await createAuthApi(client).signInWithProvider({ provider: 'google', idToken: 'tok', ageConfirmed: true });
    expect(profileCalls).toHaveLength(1);
  });

  test('a failed profile update does not fail the sign-in', async () => {
    const { client, auth, from } = fakeClient();
    auth.signInWithIdToken.mockResolvedValue({ data: { user: { id: 'u1' }, session: { access_token: 'ok' } }, error: null });
    from.mockImplementation(() => {
      throw new Error('profiles unavailable');
    });
    const session = await createAuthApi(client).signInWithProvider({
      provider: 'google', idToken: 'tok', fullName: 'Maya', ageConfirmed: true,
    });
    expect(session.access_token).toBe('ok');
  });

  test('a rejected identity token is reported and writes nothing', async () => {
    const { client, auth, from } = fakeClient();
    auth.signInWithIdToken.mockResolvedValue({ data: {}, error: { code: 'validation_failed', status: 400 } });
    await expect(
      createAuthApi(client).signInWithProvider({ provider: 'apple', idToken: 'bad', ageConfirmed: true }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    expect(from).not.toHaveBeenCalled();
  });

  test('requires the 18+ confirmation', async () => {
    const { client, auth } = fakeClient();
    await expect(
      createAuthApi(client).signInWithProvider({ provider: 'google', idToken: 't', ageConfirmed: false }),
    ).rejects.toMatchObject({ code: 'age_required' });
    expect(auth.signInWithIdToken).not.toHaveBeenCalled();
  });
});

describe('tokens', () => {
  test('refreshSession returns the new session', async () => {
    const { client, auth } = fakeClient();
    auth.refreshSession.mockResolvedValue({ data: { session: { access_token: 'new' } }, error: null });
    expect((await createAuthApi(client).refreshSession()).access_token).toBe('new');
  });

  test('a used or revoked refresh token means log in again', async () => {
    const { client, auth } = fakeClient();
    auth.refreshSession.mockResolvedValue({ data: { session: null }, error: { code: 'refresh_token_already_used' } });
    await expect(createAuthApi(client).refreshSession()).rejects.toMatchObject({ code: 'session_expired' });
  });

  test('refresh that returns no session also means log in again', async () => {
    const { client, auth } = fakeClient();
    auth.refreshSession.mockResolvedValue({ data: { session: null }, error: null });
    await expect(createAuthApi(client).refreshSession()).rejects.toMatchObject({ code: 'session_expired' });
  });

  test('getAccessToken is null when signed out', async () => {
    const { client, auth } = fakeClient();
    auth.getSession.mockResolvedValue({ data: { session: null }, error: null });
    expect(await createAuthApi(client).getAccessToken()).toBeNull();
    auth.getSession.mockResolvedValue({ data: { session: { access_token: 'tok' } }, error: null });
    expect(await createAuthApi(client).getAccessToken()).toBe('tok');
  });
});

describe('signOut', () => {
  test('signs out this device by default', async () => {
    const { client, auth } = fakeClient();
    await createAuthApi(client).signOut();
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });

  test('an already-expired session is not an error', async () => {
    const { client, auth } = fakeClient();
    auth.signOut.mockResolvedValue({ error: { code: 'session_not_found' } });
    await expect(createAuthApi(client).signOut()).resolves.toBeUndefined();
  });

  test('other failures surface', async () => {
    const { client, auth } = fakeClient();
    auth.signOut.mockResolvedValue({ error: { name: 'AuthRetryableFetchError', status: 0 } });
    await expect(createAuthApi(client).signOut('global')).rejects.toMatchObject({ code: 'network' });
  });
});

describe('password reset', () => {
  test('does not reveal whether the email has an account', async () => {
    const { client, auth } = fakeClient();
    auth.resetPasswordForEmail.mockResolvedValue({ error: { code: 'user_not_found' } });
    await expect(createAuthApi(client).requestPasswordReset('nobody@example.com')).resolves.toBeUndefined();
  });

  test('rate limits still surface', async () => {
    const { client, auth } = fakeClient();
    auth.resetPasswordForEmail.mockResolvedValue({ error: { code: 'over_email_send_rate_limit', status: 429 } });
    await expect(createAuthApi(client).requestPasswordReset('a@b.co')).rejects.toMatchObject({ code: 'rate_limited' });
  });

  test('a new password is validated before it is sent', async () => {
    const { client, auth } = fakeClient();
    await expect(createAuthApi(client).updatePassword('short')).rejects.toMatchObject({ code: 'validation_failed' });
    expect(auth.updateUser).not.toHaveBeenCalled();
    await createAuthApi(client).updatePassword('a-good-password');
    expect(auth.updateUser).toHaveBeenCalledWith({ password: 'a-good-password' });
  });
});

describe('resendConfirmation', () => {
  test('sends a signup confirmation to the normalised address', async () => {
    const { client, auth } = fakeClient();
    await createAuthApi(client).resendConfirmation(' Maya@Example.com ', 'twofold://auth/callback');
    expect(auth.resend).toHaveBeenCalledWith({
      type: 'signup',
      email: 'maya@example.com',
      options: { emailRedirectTo: 'twofold://auth/callback' },
    });
  });

  test('rejects a malformed address without calling Supabase', async () => {
    const { client, auth } = fakeClient();
    await expect(createAuthApi(client).resendConfirmation('nope')).rejects.toMatchObject({ code: 'validation_failed' });
    expect(auth.resend).not.toHaveBeenCalled();
  });

  test('surfaces rate limits', async () => {
    const { client, auth } = fakeClient();
    auth.resend.mockResolvedValue({ error: { code: 'over_email_send_rate_limit', status: 429 } });
    await expect(createAuthApi(client).resendConfirmation('a@b.co')).rejects.toMatchObject({ code: 'rate_limited' });
  });
});

describe('handleAuthLink', () => {
  test('PKCE link: exchanges the code', async () => {
    const { client, auth } = fakeClient();
    const r = await createAuthApi(client).handleAuthLink('twofold://auth/callback?code=abc123&type=recovery');
    expect(auth.exchangeCodeForSession).toHaveBeenCalledWith('abc123');
    expect(r).toEqual({ kind: 'session', type: 'recovery' });
  });

  test('implicit link: sets the session from the fragment', async () => {
    const { client, auth } = fakeClient();
    const r = await createAuthApi(client).handleAuthLink(
      'twofold://auth/callback#access_token=AT&refresh_token=RT&expires_in=3600&type=signup',
    );
    expect(auth.setSession).toHaveBeenCalledWith({ access_token: 'AT', refresh_token: 'RT' });
    expect(r).toEqual({ kind: 'session', type: 'signup' });
  });

  test('an expired or used link surfaces as an error, not a silent no-op', async () => {
    const { client } = fakeClient();
    await expect(
      createAuthApi(client).handleAuthLink(
        'twofold://auth/callback#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid',
      ),
    ).rejects.toBeInstanceOf(AppAuthError);
  });

  test('links with nothing to do are ignored', async () => {
    const { client, auth } = fakeClient();
    expect(await createAuthApi(client).handleAuthLink('twofold://invite/KM482Q')).toEqual({ kind: 'ignored' });
    expect(auth.exchangeCodeForSession).not.toHaveBeenCalled();
    expect(auth.setSession).not.toHaveBeenCalled();
  });

  test('parseParams decodes values', () => {
    expect(parseParams('a=1&b=hello%20world&c=x+y&d')).toEqual({ a: '1', b: 'hello world', c: 'x y', d: '' });
  });
});

describe('deleteAccount', () => {
  test('calls the Edge Function, then clears the local session', async () => {
    const { client, functions, auth } = fakeClient();
    await createAuthApi(client).deleteAccount();
    expect(functions.invoke).toHaveBeenCalledWith('delete-account', { method: 'POST' });
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });

  test('keeps the session if deletion failed', async () => {
    const { client, functions, auth } = fakeClient();
    functions.invoke.mockResolvedValue({ error: { name: 'FunctionsHttpError', status: 500 } });
    await expect(createAuthApi(client).deleteAccount()).rejects.toBeInstanceOf(AppAuthError);
    expect(auth.signOut).not.toHaveBeenCalled();
  });
});

describe('onAuthStateChange', () => {
  test('forwards sessions and returns an unsubscribe', () => {
    const { client, auth } = fakeClient();
    const unsubscribe = jest.fn();
    let listener: (event: string, session: unknown) => void = () => undefined;
    auth.onAuthStateChange.mockImplementation((cb: typeof listener) => {
      listener = cb;
      return { data: { subscription: { unsubscribe } } };
    });
    const seen: unknown[] = [];
    const stop = createAuthApi(client).onAuthStateChange((s) => seen.push(s));
    listener('TOKEN_REFRESHED', { access_token: 'x' });
    listener('SIGNED_OUT', null);
    expect(seen).toEqual([{ access_token: 'x' }, null]);
    stop();
    expect(unsubscribe).toHaveBeenCalled();
  });
});
