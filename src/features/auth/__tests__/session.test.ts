import { resolveAuthState, routeFor } from '../session';

const session = { user: { id: 'u1' } };

describe('route guard', () => {
  test('loading until the stored session has been read', () => {
    expect(resolveAuthState({ session: undefined, profile: undefined })).toEqual({ status: 'loading' });
  });

  test('no session -> sign-up', () => {
    const s = resolveAuthState({ session: null, profile: undefined });
    expect(s).toEqual({ status: 'signed_out' });
    expect(routeFor(s)).toBe('/(auth)/sign-up');
  });

  test('a session whose profile has not loaded yet is still loading, not signed out', () => {
    expect(resolveAuthState({ session, profile: undefined })).toEqual({ status: 'loading' });
  });

  test('a session without couple_id -> pairing', () => {
    const s = resolveAuthState({ session, profile: { couple_id: null } });
    expect(s).toEqual({ status: 'needs_pairing', userId: 'u1' });
    expect(routeFor(s)).toBe('/(pairing)/pair');
  });

  test('a missing profile row is never treated as paired', () => {
    expect(resolveAuthState({ session, profile: null }).status).toBe('needs_pairing');
  });

  test('a session with a couple -> tabs', () => {
    const s = resolveAuthState({ session, profile: { couple_id: 'c1' } });
    expect(s).toEqual({ status: 'ready', userId: 'u1', coupleId: 'c1' });
    expect(routeFor(s)).toBe('/(tabs)');
  });

  test('no route while loading', () => {
    expect(routeFor({ status: 'loading' })).toBeNull();
  });
});
