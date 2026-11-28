// Edge Function: delete-account (Deno runtime, runs on Supabase).
// Called by the app with the signed-in user's token. Deletes the user's auth account (the database
// cascades their rows), archives the couple and returns the partner to the pairing screen.
// Deploy: supabase functions deploy delete-account
//
// Logging: one JSON line per event in the Supabase function logs, tied together by a requestId.
// Only ids (shortened) and error codes are logged: never tokens, emails or names.
import { createClient } from 'jsr:@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

type Level = 'debug' | 'info' | 'warn' | 'error';

function makeLogger(requestId: string) {
  const write = (level: Level, msg: string, ctx: Record<string, unknown> = {}) => {
    const line = JSON.stringify({ fn: 'delete-account', level, requestId, msg, ...ctx });
    if (level === 'error') console.error(line);
    else if (level === 'warn') console.warn(line);
    else console.log(line);
  };
  return {
    info: (msg: string, ctx?: Record<string, unknown>) => write('info', msg, ctx),
    warn: (msg: string, ctx?: Record<string, unknown>) => write('warn', msg, ctx),
    error: (msg: string, ctx?: Record<string, unknown>) => write('error', msg, ctx),
  };
}

/** Error details that are safe to log: a code and status, never the full message. */
function errorInfo(e: { code?: string; status?: number; name?: string } | null | undefined) {
  return { errorCode: e?.code, errorStatus: e?.status, errorName: e?.name };
}

const short = (id: string | undefined | null) => (id ? id.slice(0, 8) : undefined);

Deno.serve(async (req) => {
  const requestId = crypto.randomUUID();
  const log = makeLogger(requestId);

  const json = (status: number, body: unknown): Response =>
    new Response(JSON.stringify({ ...(body as object), requestId }), {
      status,
      headers: { ...CORS, 'Content-Type': 'application/json' },
    });

  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') {
    log.warn('rejected: wrong method', { method: req.method });
    return json(405, { error: 'method_not_allowed' });
  }

  const authorization = req.headers.get('Authorization');
  if (!authorization) {
    log.warn('rejected: no Authorization header');
    return json(401, { error: 'missing_token' });
  }

  // SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are provided to every function.
  const url = Deno.env.get('SUPABASE_URL')!;
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

  // Who is calling? Verified against Supabase Auth with the caller's own token. Never trust a user
  // id sent in the request body.
  const asUser = createClient(url, anonKey, { global: { headers: { Authorization: authorization } } });
  const { data: userData, error: userError } = await asUser.auth.getUser();
  if (userError || !userData.user) {
    log.warn('rejected: token not valid', errorInfo(userError));
    return json(401, { error: 'invalid_token' });
  }
  const userId = userData.user.id;
  log.info('delete requested', { userId: short(userId) });

  const admin = createClient(url, serviceKey, { auth: { persistSession: false } });

  const { data: profile, error: profileError } = await admin
    .from('profiles')
    .select('couple_id')
    .eq('id', userId)
    .maybeSingle();
  if (profileError) {
    log.error('profile lookup failed', { userId: short(userId), ...errorInfo(profileError) });
    return json(500, { error: 'profile_lookup_failed' });
  }

  if (profile?.couple_id) {
    // Archive the couple and free the partner (and this user) from it.
    const { error: archiveError } = await admin
      .from('couples')
      .update({ archived_at: new Date().toISOString() })
      .eq('id', profile.couple_id);
    if (archiveError) {
      log.error('archiving the couple failed', { userId: short(userId), coupleId: short(profile.couple_id), ...errorInfo(archiveError) });
      return json(500, { error: 'archive_failed' });
    }
    const { error: unlinkError } = await admin
      .from('profiles')
      .update({ couple_id: null })
      .eq('couple_id', profile.couple_id);
    if (unlinkError) {
      // The couple is archived but members are still linked: needs a human to look at it.
      log.error('unlinking members failed after archiving', { userId: short(userId), coupleId: short(profile.couple_id), ...errorInfo(unlinkError) });
      return json(500, { error: 'unlink_failed' });
    }
    log.info('couple archived and members unlinked', { userId: short(userId), coupleId: short(profile.couple_id) });
    // TODO(send-push): tell the partner once the send-push function exists.
  } else {
    log.info('user was not paired', { userId: short(userId) });
  }

  // profiles.id references auth.users ON DELETE CASCADE, and every table the user wrote to cascades
  // from profiles, so this removes the person's data too.
  const { error: deleteError } = await admin.auth.admin.deleteUser(userId);
  if (deleteError) {
    log.error('deleting the auth user failed', { userId: short(userId), ...errorInfo(deleteError) });
    return json(500, { error: 'delete_failed' });
  }

  log.info('account deleted', { userId: short(userId) });
  return json(200, { ok: true });
});
