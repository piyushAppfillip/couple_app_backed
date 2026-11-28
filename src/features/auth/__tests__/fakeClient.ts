import type { SupabaseClient } from '@supabase/supabase-js';

/** A fake Supabase client: every auth call is a jest mock the test can program. */
export function fakeClient() {
  const profileCalls: Array<{ patch: unknown; eq: unknown[]; is?: unknown[] }> = [];
  const auth = {
    signUp: jest.fn(),
    signInWithPassword: jest.fn(),
    signInWithIdToken: jest.fn(),
    signOut: jest.fn().mockResolvedValue({ error: null }),
    refreshSession: jest.fn(),
    getSession: jest.fn(),
    resetPasswordForEmail: jest.fn().mockResolvedValue({ error: null }),
    updateUser: jest.fn().mockResolvedValue({ error: null }),
    resend: jest.fn().mockResolvedValue({ error: null }),
    exchangeCodeForSession: jest.fn().mockResolvedValue({ error: null }),
    setSession: jest.fn().mockResolvedValue({ error: null }),
    onAuthStateChange: jest.fn(),
  };
  const functions = { invoke: jest.fn().mockResolvedValue({ error: null }) };
  const from = jest.fn(() => ({
    update: (patch: unknown) => {
      const call: { patch: unknown; eq: unknown[]; is?: unknown[] } = { patch, eq: [] };
      profileCalls.push(call);
      const chain: Record<string, unknown> = {};
      chain.eq = (...args: unknown[]) => {
        call.eq.push(args);
        return chain;
      };
      chain.is = (...args: unknown[]) => {
        call.is = args;
        return Promise.resolve({ error: null });
      };
      (chain as { then?: unknown }).then = (resolve: (v: unknown) => void) => resolve({ error: null });
      return chain;
    },
  }));
  const client = { auth, functions, from } as unknown as SupabaseClient;
  return { client, auth, functions, from, profileCalls };
}
