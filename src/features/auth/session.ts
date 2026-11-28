/**
 * The route guard from the handoff, as pure logic:
 *   no session                    -> sign-up
 *   a session without couple_id   -> pairing
 *   otherwise                     -> the tabs
 */
export type AuthState =
  | { status: 'loading' }
  | { status: 'signed_out' }
  | { status: 'needs_pairing'; userId: string }
  | { status: 'ready'; userId: string; coupleId: string };

export type AuthInputs = {
  /** undefined = not read from device storage yet; null = signed out. */
  session: { user: { id: string } } | null | undefined;
  /** undefined = not loaded yet; null = no profile row found. */
  profile: { couple_id: string | null } | null | undefined;
};

export function resolveAuthState({ session, profile }: AuthInputs): AuthState {
  if (session === undefined) return { status: 'loading' };
  if (session === null) return { status: 'signed_out' };
  if (profile === undefined) return { status: 'loading' };
  // Signed in but the profile row is missing (trigger failure): treat as unpaired, never as ready.
  if (profile === null || profile.couple_id === null) {
    return { status: 'needs_pairing', userId: session.user.id };
  }
  return { status: 'ready', userId: session.user.id, coupleId: profile.couple_id };
}

export type GuardRoute = '/(auth)/sign-up' | '/(pairing)/pair' | '/(tabs)';

/** Where a state belongs; null while loading (show a splash, do not navigate). */
export function routeFor(state: AuthState): GuardRoute | null {
  switch (state.status) {
    case 'loading':
      return null;
    case 'signed_out':
      return '/(auth)/sign-up';
    case 'needs_pairing':
      return '/(pairing)/pair';
    case 'ready':
      return '/(tabs)';
  }
}
