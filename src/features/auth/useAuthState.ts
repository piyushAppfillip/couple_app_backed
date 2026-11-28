import type { Session } from '@supabase/supabase-js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createLogger, shortId } from '../../lib/logger';
import { supabase } from '../../lib/supabase';
import { resolveAuthState, type AuthState } from './session';

const log = createLogger('auth.state');

type Profile = { couple_id: string | null } | null;

/**
 * The current auth state for the route guard. Updates on sign-in, sign-out and token refresh,
 * and `refresh()` re-reads the profile (call it after pairing completes or on app focus, since
 * a partner redeeming your invite changes couple_id).
 */
export function useAuthState(): AuthState & { refresh: () => Promise<void> } {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [profile, setProfile] = useState<Profile | undefined>(undefined);

  useEffect(() => {
    let active = true;
    void supabase.auth.getSession().then(({ data, error }) => {
      if (error) log.warn('could not read the stored session', { error });
      if (active) setSession(data.session);
    });
    // Keep this callback synchronous: awaiting Supabase calls inside it can deadlock the client.
    const { data } = supabase.auth.onAuthStateChange((_event, next) => setSession(next));
    return () => {
      active = false;
      data.subscription.unsubscribe();
    };
  }, []);

  const userId = session?.user.id;
  const loadProfile = useCallback(async () => {
    if (!userId) return;
    const { data, error } = await supabase
      .from('profiles')
      .select('couple_id')
      .eq('id', userId)
      .maybeSingle();
    if (error) {
      // Keep the previous value on a network error instead of bouncing the user to pairing.
      log.warn('profile load failed; keeping the previous state', { userId: shortId(userId), error });
      return;
    }
    if (data === null) log.warn('signed in but no profile row exists', { userId: shortId(userId) });
    setProfile(data);
  }, [userId]);

  useEffect(() => {
    setProfile(undefined);
    void loadProfile();
  }, [loadProfile]);

  const state = resolveAuthState({ session, profile });

  // Log transitions only, not every render.
  const previous = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (previous.current !== state.status) {
      log.debug('route guard state', { from: previous.current ?? 'start', to: state.status });
      previous.current = state.status;
    }
  }, [state.status]);

  return { ...state, refresh: loadProfile };
}
