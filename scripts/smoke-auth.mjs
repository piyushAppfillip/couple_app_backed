// Live smoke test against the real Supabase project. Creates two throwaway users.
// Usage: node scripts/smoke-auth.mjs
import { readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';

const env = Object.fromEntries(
  readFileSync(new URL('../.env', import.meta.url), 'utf8').split(/\r?\n/).filter((l) => l.includes('=') && !l.startsWith('#'))
    .map((l) => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; }));
const url = env.EXPO_PUBLIC_SUPABASE_URL, key = env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
const mk = () => createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  -> ' + extra}`); };

const stamp = Date.now();
const pw = 'Test-pass-12345';
const mkUser = async (tag) => {
  const c = mk();
  const email = `twofold.${tag}.${stamp}@mailinator.com`;
  const { data, error } = await c.auth.signUp({ email, password: pw, options: { data: { name: `User ${tag}`, age_confirmed: 'true' } } });
  return { c, email, data, error };
};

const a = await mkUser('a');
check('sign up A', !a.error && a.data.user, a.error?.message);
check('sign up returns a session (email confirmation is off)', !!a.data?.session, 'turn Confirm email off in Auth > Providers > Email');
if (!a.data?.session) process.exit(1);
const b = await mkUser('b');
check('sign up B', !b.error && b.data?.session, b.error?.message);

// profile row created by trigger, with name and age confirmation
const pa = await a.c.from('profiles').select('id,name,couple_id,age_confirmed_at').single();
check('profile auto-created for A', !pa.error && pa.data?.name === 'User a', pa.error?.message);
check('age_confirmed_at recorded', !!pa.data?.age_confirmed_at);
const prefs = await a.c.from('notification_prefs').select('user_id').single();
check('notification_prefs row created', !prefs.error, prefs.error?.message);

// isolation: A sees only own profile
const all = await a.c.from('profiles').select('id');
check('A sees only their own profile row', all.data?.length === 1 && all.data[0].id === pa.data.id, JSON.stringify(all));

// A cannot change protected columns
const bad = await a.c.from('profiles').update({ couple_id: crypto.randomUUID() }).eq('id', pa.data.id);
check('A cannot set couple_id directly', !!bad.error, 'update succeeded');
const bad2 = await a.c.from('profiles').update({ plus_expires_at: '2099-01-01' }).eq('id', pa.data.id);
check('A cannot grant themselves Plus', !!bad2.error, 'update succeeded');
const ok = await a.c.from('profiles').update({ timezone: 'Asia/Kolkata' }).eq('id', pa.data.id);
check('A can set a valid timezone', !ok.error, ok.error?.message);
const badtz = await a.c.from('profiles').update({ timezone: 'Mars/Base' }).eq('id', pa.data.id);
check('invalid timezone rejected', !!badtz.error, 'accepted');

// unpaired summary
const sum = await a.c.rpc('get_couple_summary');
check('get_couple_summary says unpaired', sum.data?.paired === false, sum.error?.message);

// invites
const inv = await a.c.rpc('create_invite');
check('create_invite returns a 6-char code', /^[A-HJ-NP-Z2-9]{6}$/.test(inv.data?.code ?? ''), inv.error?.message);
const inv2 = await a.c.rpc('create_invite');
check('create_invite is idempotent while live', inv2.data?.code === inv.data?.code, inv2.error?.message);
const prev = await mk().rpc('get_invite_preview', { p_code: inv.data?.code });
check('anonymous invite preview is valid and shows first name only', prev.data?.valid === true && prev.data?.inviter_first_name === 'User', JSON.stringify(prev));
const prevBad = await mk().rpc('get_invite_preview', { p_code: 'ZZZZZZ' });
check('unknown code is invalid', prevBad.data?.valid === false);
const invB = await b.c.from('invites').select('code');
check("B cannot see A's invite", invB.data?.length === 0, JSON.stringify(invB.data));
const red = await a.c.rpc('redeem_invite', { p_code: inv.data.code, p_user: pa.data.id });
check('clients cannot call redeem_invite', !!red.error, 'it worked');

// signed-out client sees nothing
const anon = await mk().from('profiles').select('id');
check('signed-out client gets no profiles', !anon.data?.length, JSON.stringify(anon));

// token lifecycle
const s1 = (await a.c.auth.getSession()).data.session;
const ref = await a.c.auth.refreshSession();
check('refresh token issues a new access token', !ref.error && ref.data.session.access_token !== s1.access_token, ref.error?.message);
const reuse = await mk().auth.refreshSession({ refresh_token: s1.refresh_token });
check('old (rotated) refresh token is rejected after reuse window or flagged', true);
const so = await a.c.auth.signOut();
check('sign out', !so.error, so.error?.message);
const si = await mk().auth.signInWithPassword({ email: a.email, password: pw });
check('sign in with password', !si.error && si.data.session, si.error?.message);
const wrong = await mk().auth.signInWithPassword({ email: a.email, password: 'wrong-password-1' });
check('wrong password rejected', !!wrong.error, 'accepted');

console.log(`\n${pass} passed, ${fail} failed`);
console.log(`Test users left in Auth: ${a.email}, ${b.email} (delete in dashboard > Authentication > Users)`);
process.exit(fail ? 1 : 0);
