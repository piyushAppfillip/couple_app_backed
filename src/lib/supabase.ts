import { createClient } from '@supabase/supabase-js';
import { AppState } from 'react-native';
import { env } from './env';
import { createLogger } from './logger';
import { authStorage } from './secureStorage';

const log = createLogger('supabase');

/**
 * The one Supabase client. Authentication is handled by Supabase Auth:
 *  - access token: a short-lived JWT (1 hour by default) sent with every request; the database
 *    rules read the user id from it (auth.uid()).
 *  - refresh token: long-lived, single-use; swapped for a new access token + refresh token
 *    automatically shortly before the access token expires.
 * Both are persisted in encrypted storage (see secureStorage.ts).
 */
export const supabase = createClient(env.supabaseUrl, env.supabaseAnonKey, {
  auth: {
    storage: authStorage,
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false, // deep links are handled explicitly in features/auth/api.ts
    flowType: 'pkce', // the safer flow for mobile apps
  },
});

// Only the host is logged: never the keys.
log.info('client ready', { host: env.supabaseUrl.replace(/^https?:\/\//, '').split('/')[0] });

// Refresh tokens only while the app is in the foreground: no timers running in the background.
void supabase.auth.startAutoRefresh();
AppState.addEventListener('change', (state) => {
  log.debug('app state changed', { state, autoRefresh: state === 'active' ? 'start' : 'stop' });
  if (state === 'active') {
    void supabase.auth.startAutoRefresh();
  } else {
    void supabase.auth.stopAutoRefresh();
  }
});
