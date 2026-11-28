import { supabase } from '../../lib/supabase';
import { createAuthApi } from './api';

/** The app's auth API, bound to the real Supabase client. */
export const authApi = createAuthApi(supabase);

export { createAuthApi, parseParams } from './api';
export type { AuthApi, SignUpInput, SignUpResult, SocialProvider, SocialSignInInput, AuthLinkResult } from './api';
export { AppAuthError, toAuthError } from './errors';
export type { AuthErrorCode, FieldErrors } from './errors';
export { resolveAuthState, routeFor } from './session';
export type { AuthState, GuardRoute } from './session';
export { useAuthState } from './useAuthState';
export * from './validation';
