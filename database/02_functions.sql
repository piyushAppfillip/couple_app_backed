-- ============================================================================
-- Twofold: helper functions, triggers and server-side logic.  Run after 01_schema.sql.
-- Every SECURITY DEFINER function pins search_path; grants are at the bottom.
-- ============================================================================

-- ================================================================ helpers

-- The caller's couple. SECURITY DEFINER so policies can use it without recursing into profiles.
create function public.my_couple_id()
returns uuid language sql stable security definer set search_path = '' as $$
  select couple_id from public.profiles where id = auth.uid()
$$;

-- The caller's local calendar date (from profiles.timezone).
create function public.my_local_date()
returns date language sql stable security definer set search_path = '' as $$
  select (now() at time zone coalesce((select timezone from public.profiles where id = auth.uid()), 'UTC'))::date
$$;

-- Is today the couple's anniversary (month and day of couples.started_on) for the caller?
create function public.is_anniversary_today()
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select extract(month from c.started_on) = extract(month from public.my_local_date())
        and extract(day   from c.started_on) = extract(day   from public.my_local_date())
     from public.couples c where c.id = public.my_couple_id()), false)
$$;

create function public.is_plus_couple(p_couple uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select plus_until > now() from public.couples where id = p_couple), false)
$$;

-- Has the caller answered this daily question? (a policy on answers that selects from answers
-- would recurse, so the check lives in a definer function)
create function public.has_answered(p_daily_question_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.answers
                 where daily_question_id = p_daily_question_id and user_id = auth.uid())
$$;

create function public.has_answered_round(p_round_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.game_answers
                 where round_id = p_round_id and user_id = auth.uid())
$$;

create function public.haversine_km(lat1 numeric, lng1 numeric, lat2 numeric, lng2 numeric)
returns numeric language sql immutable set search_path = '' as $$
  select round((2 * 6371 * asin(sqrt(
    power(sin(radians((lat2 - lat1)::float8) / 2), 2) +
    cos(radians(lat1::float8)) * cos(radians(lat2::float8)) *
    power(sin(radians((lng2 - lng1)::float8) / 2), 2)
  )))::numeric, 1)
$$;

-- Next date an event happens, on or after p_today. Yearly events roll forward.
create function public.next_occurrence(p_date date, p_repeats boolean, p_today date)
returns date language plpgsql immutable set search_path = '' as $$
declare n date;
begin
  if not p_repeats or p_date >= p_today then return p_date; end if;
  n := (p_date + make_interval(years => extract(year from p_today)::int - extract(year from p_date)::int))::date;
  if n < p_today then n := (n + interval '1 year')::date; end if;
  return n;
end $$;

-- Free-tier numbers are open product decisions. Change them here only.
create function public.free_notes_per_day()    returns integer language sql immutable set search_path = '' as $$ select 3 $$;
create function public.free_journal_photos()   returns integer language sql immutable set search_path = '' as $$ select 5 $$;

create function public.touch_updated_at()
returns trigger language plpgsql set search_path = '' as $$
begin new.updated_at := now(); return new; end $$;

-- ================================================================ profiles

create function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  -- name and the 18+ confirmation come from the sign-up call's metadata (see features/auth/api.ts)
  insert into public.profiles (id, name, age_confirmed_at)
  values (
    new.id,
    coalesce(nullif(trim(new.raw_user_meta_data ->> 'name'), ''), ''),
    case when new.raw_user_meta_data ->> 'age_confirmed' = 'true' then now() end);
  insert into public.notification_prefs (user_id) values (new.id);
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- An unknown time zone name would break every "at time zone" query.
create function public.validate_profile_timezone()
returns trigger language plpgsql set search_path = '' as $$
begin
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = new.timezone) then
    raise exception 'invalid_timezone' using errcode = '22023';
  end if;
  return new;
end $$;

create trigger profiles_validate_timezone
  before insert or update of timezone on public.profiles
  for each row execute function public.validate_profile_timezone();

create trigger locations_touch      before update on public.locations
  for each row execute function public.touch_updated_at();
create trigger couple_songs_touch   before update on public.couple_songs
  for each row execute function public.touch_updated_at();
create trigger couple_plants_touch  before update on public.couple_plants
  for each row execute function public.touch_updated_at();

-- ================================================================ invites and pairing

create function public.generate_invite_code()
returns text language plpgsql volatile set search_path = '' as $$
declare
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';  -- 32 chars, no I O 0 1
  bytes bytea := extensions.gen_random_bytes(6);
  result text := '';
begin
  for i in 0..5 loop
    result := result || substr(alphabet, (get_byte(bytes, i) % 32) + 1, 1);  -- 256 % 32 = 0: unbiased
  end loop;
  return result;
end $$;

-- Screen 1: the caller's live invite, creating one if needed. Single use, 48 hours.
create function public.create_invite()
returns public.invites language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  inv public.invites;
begin
  if uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if (select couple_id from public.profiles where id = uid) is not null then
    raise exception 'already_paired';
  end if;

  select * into inv from public.invites
  where created_by = uid and used_at is null and expires_at > now()
  order by created_at desc limit 1;
  if found then return inv; end if;

  for attempt in 1..5 loop
    begin
      insert into public.invites (code, created_by)
      values (public.generate_invite_code(), uid)
      returning * into inv;
      return inv;
    exception when unique_violation then
      null;
    end;
  end loop;
  raise exception 'could_not_create_invite';
end $$;

-- Screen 19 (public, before sign-up): validity and the inviter's first name only.
-- Rate-limit this endpoint at the edge: the code space is ~1e9 and codes live 48 hours.
create function public.get_invite_preview(p_code text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select jsonb_build_object('valid', true, 'inviter_first_name', split_part(trim(p.name), ' ', 1))
     from public.invites i join public.profiles p on p.id = i.created_by
     where i.code = upper(trim(p_code)) and i.used_at is null and i.expires_at > now()),
    jsonb_build_object('valid', false))
$$;

-- Called by the redeem-invite Edge Function (service role) with the verified caller id.
-- One transaction: validate, create the couple, set couple_id on both profiles, seed data.
create function public.redeem_invite(p_code text, p_user uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  inv public.invites;
  me public.profiles;
  inviter public.profiles;
  new_couple uuid;
begin
  select * into inv from public.invites where code = upper(trim(p_code)) for update;
  if not found or inv.used_at is not null or inv.expires_at <= now() then
    raise exception 'invalid_invite';
  end if;
  if inv.created_by = p_user then raise exception 'own_invite'; end if;

  perform 1 from public.profiles where id in (p_user, inv.created_by) order by id for update;
  select * into me from public.profiles where id = p_user;
  select * into inviter from public.profiles where id = inv.created_by;
  if me.id is null or inviter.id is null then raise exception 'invalid_invite'; end if;
  if me.couple_id is not null or inviter.couple_id is not null then raise exception 'already_paired'; end if;

  insert into public.couples default values returning id into new_couple;
  update public.profiles set couple_id = new_couple where id in (p_user, inv.created_by);
  update public.invites set used_by = p_user, used_at = now() where code = inv.code;

  -- Anniversary (follows couples.started_on) and each partner's birthday. Empty title = system
  -- event, localised by the app from type and created_by.
  insert into public.events (couple_id, created_by, title, date, type, repeats_yearly, show_on_home, remind_days_before)
  values (new_couple, inv.created_by, '', current_date, 'anniversary', true, true, 1);
  insert into public.events (couple_id, created_by, title, date, type, repeats_yearly, show_on_home, remind_days_before)
  select new_couple, p.id, '', p.birthday, 'birthday', true, true, 1
  from public.profiles p where p.id in (p_user, inv.created_by) and p.birthday is not null;

  insert into public.couple_plants (couple_id) values (new_couple);
  insert into public.couple_occasions (couple_id, occasion_id)
  select new_couple, o.id from public.occasions o where o.key in ('valentines_day', 'new_years_eve');

  perform public.recompute_couple_plus(new_couple);
  return new_couple;
end $$;

-- Keep the seeded anniversary event in step with couples.started_on.
create function public.sync_anniversary_event()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.events set date = new.started_on
  where couple_id = new.id and type = 'anniversary' and title = '';
  return new;
end $$;

create trigger couples_sync_anniversary
  after update of started_on on public.couples
  for each row when (old.started_on is distinct from new.started_on)
  execute function public.sync_anniversary_event();

-- Settings > Unpair. The couple is archived (data kept, unreachable); both return to pairing.
create function public.unpair()
returns void language plpgsql security definer set search_path = '' as $$
declare cid uuid := public.my_couple_id();
begin
  if cid is null then raise exception 'not_paired'; end if;
  update public.couples set archived_at = now() where id = cid;
  update public.profiles set couple_id = null where couple_id = cid;
end $$;

-- ================================================================ Plus and free-tier limits

create function public.recompute_couple_plus(p_couple uuid)
returns void language sql security definer set search_path = '' as $$
  update public.couples
  set plus_until = (select max(plus_expires_at) from public.profiles where couple_id = p_couple)
  where id = p_couple
$$;

-- Called by revenuecat-webhook (service role) with the buyer's Supabase user id.
create function public.set_user_plus(p_user uuid, p_expires timestamptz)
returns void language plpgsql security definer set search_path = '' as $$
declare cid uuid;
begin
  update public.profiles set plus_expires_at = p_expires where id = p_user returning couple_id into cid;
  if cid is not null then perform public.recompute_couple_plus(cid); end if;
end $$;

create function public.enforce_note_limit()
returns trigger language plpgsql security definer set search_path = '' as $$
declare tz text; day_start timestamptz; used integer;
begin
  if public.is_plus_couple(new.couple_id) then return new; end if;
  select timezone into tz from public.profiles where id = new.from_user;
  day_start := date_trunc('day', now() at time zone tz) at time zone tz;
  select count(*) into used from public.notes where couple_id = new.couple_id and created_at >= day_start;
  if used >= public.free_notes_per_day() then raise exception 'free_note_limit_reached'; end if;
  return new;
end $$;
create trigger notes_enforce_limit before insert on public.notes
  for each row execute function public.enforce_note_limit();

create function public.enforce_journal_photo_limit()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.photo_path is null or public.is_plus_couple(new.couple_id) then return new; end if;
  if (select count(*) from public.journal_entries
      where couple_id = new.couple_id and photo_path is not null) >= public.free_journal_photos() then
    raise exception 'free_journal_photo_limit_reached';
  end if;
  return new;
end $$;
create trigger journal_enforce_photo_limit before insert on public.journal_entries
  for each row execute function public.enforce_journal_photo_limit();

-- Free couples get the 'default' widget style only.
create function public.enforce_widget_style()
returns trigger language plpgsql security definer set search_path = '' as $$
declare cid uuid;
begin
  if new.style = 'default' then return new; end if;
  select couple_id into cid from public.profiles where id = new.user_id;
  if cid is null or not public.is_plus_couple(cid) then raise exception 'plus_required'; end if;
  return new;
end $$;
create trigger widget_prefs_enforce_style before insert or update on public.widget_prefs
  for each row execute function public.enforce_widget_style();

-- ================================================================ streaks and the daily question

-- When the second answer to a daily question arrives, that day counts toward the streak.
create function public.on_answer_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
declare answered integer; d date;
begin
  select count(*) into answered from public.answers where daily_question_id = new.daily_question_id;
  if answered <> 2 then return new; end if;
  select day into d from public.daily_questions where id = new.daily_question_id;
  update public.couples set
    streak_count = case
      when streak_last_day is not null and streak_last_day >= d then streak_count
      when streak_last_day = d - 1 then streak_count + 1
      else 1 end,
    streak_last_day = greatest(coalesce(streak_last_day, d), d)
  where id = new.couple_id;
  return new;
end $$;
create trigger answers_after_insert after insert on public.answers
  for each row execute function public.on_answer_insert();

-- Hourly. "Local today" is the most-behind partner's date, so nobody loses a streak early.
create function public.reset_streaks()
returns integer language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  update public.couples c set streak_count = 0
  where c.streak_count > 0 and c.archived_at is null
    and c.streak_last_day < (
      select min((now() at time zone p.timezone)::date) from public.profiles p where p.couple_id = c.id) - 1;
  get diagnostics n = row_count;
  return n;
end $$;

-- Hourly. Once a partner's local clock passes 06:00, make sure their local date has a question.
-- One row per couple per local date. Prefers unseen questions; recycles when all are seen.
create function public.assign_daily_questions()
returns integer language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  insert into public.daily_questions (couple_id, question_id, day)
  select c.id, pick.id, d.local_day
  from public.couples c
  cross join lateral (
    select distinct (now() at time zone p.timezone)::date as local_day
    from public.profiles p
    where p.couple_id = c.id and extract(hour from now() at time zone p.timezone) >= 6
  ) d
  cross join lateral (
    select q.id from public.questions q
    where (not q.is_plus or coalesce(c.plus_until, '-infinity'::timestamptz) > now())
    order by exists (select 1 from public.daily_questions dq where dq.couple_id = c.id and dq.question_id = q.id),
             random()
    limit 1
  ) pick
  where c.archived_at is null
  on conflict (couple_id, day) do nothing;
  get diagnostics n = row_count;
  return n;
end $$;

-- ================================================================ games

-- Deals a game: checks Plus, picks prompts the couple has not seen first, creates the rounds.
-- Quiz: p_subject is the person the quiz is about (they answer about themselves first).
create function public.start_game(p_game public.game_type, p_subject uuid default null)
returns public.game_sessions language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  cid uuid := public.my_couple_id();
  plus boolean;
  n integer;
  subj uuid := p_subject;
  s public.game_sessions;
begin
  if cid is null then raise exception 'not_paired'; end if;
  plus := public.is_plus_couple(cid);
  if p_game = 'finish_my_sentence' and not plus then raise exception 'plus_required'; end if;

  n := case p_game when 'who_is_more_likely' then 10 when 'this_or_that' then 12
                   when 'how_well_do_you_know_me' then 8 when 'would_you_rather' then 15 else 10 end;

  if p_game = 'how_well_do_you_know_me' then
    if subj is null or subj = uid
       or not exists (select 1 from public.profiles where id = subj and couple_id = cid) then
      raise exception 'invalid_subject';
    end if;
  else
    subj := null;
  end if;

  insert into public.game_sessions (couple_id, game, started_by, subject_user_id, total_rounds)
  values (cid, p_game, uid, subj, n) returning * into s;

  insert into public.game_rounds (session_id, couple_id, position, prompt_id)
  select s.id, cid, (row_number() over ())::smallint, q.id
  from (
    select p.id from public.game_prompts p
    where p.game = p_game and (plus or not p.is_plus)
    order by exists (select 1 from public.game_rounds gr
                     where gr.couple_id = cid and gr.prompt_id = p.id),
             random()
    limit n
  ) q;

  update public.game_sessions
  set total_rounds = (select count(*) from public.game_rounds where session_id = s.id)
  where id = s.id returning * into s;
  return s;
end $$;

-- Rounds where both answers match, counting only rounds the caller has already answered.
-- (who/this-or-that/would-you-rather: same pick; quiz: the guess equals the subject's own answer.)
-- Finish-my-sentence is not scored.
create function public.game_session_score(p_session uuid)
returns integer language sql stable security definer set search_path = '' as $$
  select count(*)::integer
  from public.game_rounds r
  join public.game_answers a on a.round_id = r.id and a.user_id = auth.uid()
  join public.game_answers b on b.round_id = r.id and b.user_id <> auth.uid()
  where r.session_id = p_session
    and r.couple_id = public.my_couple_id()
    and (a.choice_index = b.choice_index or a.choice_user_id = b.choice_user_id)
$$;

-- ================================================================ romantic features

-- Reasons jar: pull one unread reason a day, written by your partner.
create function public.pull_reason()
returns public.jar_reasons language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  cid uuid := public.my_couple_id();
  today date := public.my_local_date();
  r public.jar_reasons;
begin
  if cid is null then raise exception 'not_paired'; end if;
  if exists (select 1 from public.jar_reasons where pulled_by = uid and pulled_on = today) then
    raise exception 'already_pulled_today';
  end if;
  update public.jar_reasons
  set pulled_by = uid, pulled_at = now(), pulled_on = today
  where id = (select id from public.jar_reasons
              where couple_id = cid and from_user <> uid and pulled_at is null
              order by random() limit 1 for update skip locked)
  returning * into r;
  if not found then raise exception 'jar_empty'; end if;
  return r;
end $$;

-- "23 reasons inside": how many you wrote, how many are waiting for you, how many you have pulled.
create function public.get_jar_counts()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'written_by_me',      count(*) filter (where from_user = auth.uid()),
    'for_me_total',       count(*) filter (where from_user <> auth.uid()),
    'for_me_pulled',      count(*) filter (where from_user <> auth.uid() and pulled_at is not null))
  from public.jar_reasons where couple_id = public.my_couple_id()
$$;

-- The invited partner answers a surprise date night. Only they can; nothing else is editable.
create function public.respond_to_date_night(p_id uuid, p_rsvp public.rsvp_status)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.date_nights set rsvp = p_rsvp, responded_at = now()
  where id = p_id and couple_id = public.my_couple_id() and planned_by <> auth.uid();
  if not found then raise exception 'not_found'; end if;
end $$;

-- Each story moment comes back as a yearly event on the countdowns.
create function public.sync_story_moment_event()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    insert into public.events (couple_id, created_by, title, date, type, repeats_yearly, show_on_home, remind_days_before)
    values (new.couple_id, new.created_by, new.title, new.happened_on, 'anniversary', true, false, 1)
    returning id into new.event_id;
  elsif new.event_id is not null then
    update public.events set title = new.title, date = new.happened_on where id = new.event_id;
  end if;
  return new;
end $$;
create trigger story_moments_sync before insert or update of title, happened_on on public.story_moments
  for each row execute function public.sync_story_moment_event();

create function public.delete_story_moment_event()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  delete from public.events where id = old.event_id;
  return old;
end $$;
create trigger story_moments_delete after delete on public.story_moments
  for each row when (old.event_id is not null) execute function public.delete_story_moment_event();

-- ================================================================ recap

-- Screen 18. Numbers for one month (UTC month bounds for timestamps; local day for questions).
-- The featured answer is returned only if BOTH partners agreed to include it.
create function public.get_monthly_recap(p_month date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  cid uuid := public.my_couple_id();
  m_start date := date_trunc('month', p_month)::date;
  m_end date := (date_trunc('month', p_month) + interval '1 month')::date;
begin
  if cid is null then raise exception 'not_paired'; end if;
  return jsonb_build_object(
    'month', m_start,
    'days_both_answered', (
      select count(*) from public.daily_questions dq
      where dq.couple_id = cid and dq.day >= m_start and dq.day < m_end
        and (select count(*) from public.answers a where a.daily_question_id = dq.id) = 2),
    'questions_answered', (
      select count(*) from public.answers a join public.daily_questions dq on dq.id = a.daily_question_id
      where a.couple_id = cid and dq.day >= m_start and dq.day < m_end),
    'notes_drawn', (
      select count(*) from public.notes n
      where n.couple_id = cid and n.created_at >= m_start and n.created_at < m_end),
    'top_mood', (
      select m.mood from public.moods m
      where m.couple_id = cid and m.created_at >= m_start and m.created_at < m_end
      group by m.mood order by count(*) desc, m.mood limit 1),
    'featured_answer', (
      select jsonb_build_object('text', a.text, 'user_id', a.user_id)
      from public.monthly_recaps r join public.answers a on a.id = r.featured_answer_id
      where r.couple_id = cid and r.month = m_start
        and (select count(*) from public.recap_consents c
             where c.couple_id = cid and c.month = m_start and c.include_answer) = 2));
end $$;

-- ================================================================ Home screen and widgets

-- One call for Home and the widgets. Raw values only: day counts, unit conversion and formatting
-- happen on the device. Never returns answer text. Question language = profiles.locale's
-- language subtag, falling back to 'en'.
create function public.get_couple_summary()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  me public.profiles;
  partner public.profiles;
  cpl public.couples;
  today date;
  lang text;
begin
  if uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  select * into me from public.profiles where id = uid;
  if me.couple_id is null then return jsonb_build_object('paired', false); end if;

  select * into cpl from public.couples where id = me.couple_id;
  select * into partner from public.profiles where couple_id = me.couple_id and id <> uid limit 1;
  today := (now() at time zone me.timezone)::date;
  lang := lower(split_part(me.locale, '-', 1));

  return jsonb_build_object(
    'paired', true,
    'couple', jsonb_build_object(
      'id', cpl.id, 'started_on', cpl.started_on,
      'streak_count', cpl.streak_count, 'streak_last_day', cpl.streak_last_day,
      'plus_until', cpl.plus_until, 'is_plus', coalesce(cpl.plus_until > now(), false),
      'free_notes_per_day', public.free_notes_per_day(),
      'free_journal_photos', public.free_journal_photos()),
    'me', jsonb_build_object(
      'id', me.id, 'name', me.name, 'avatar_url', me.avatar_url, 'timezone', me.timezone,
      'locale', me.locale, 'distance_unit', me.distance_unit, 'location_sharing', me.location_sharing),
    'partner', case when partner.id is null then null else jsonb_build_object(
      'id', partner.id, 'name', partner.name, 'avatar_url', partner.avatar_url,
      'birthday', partner.birthday, 'timezone', partner.timezone) end,
    'my_mood', (
      select jsonb_build_object('mood', m.mood, 'note', m.note, 'created_at', m.created_at)
      from public.moods m where m.couple_id = me.couple_id and m.user_id = uid
      order by m.created_at desc limit 1),
    'partner_mood', (
      select jsonb_build_object('mood', m.mood, 'note', m.note, 'created_at', m.created_at)
      from public.moods m where m.couple_id = me.couple_id and m.user_id = partner.id
      order by m.created_at desc limit 1),
    'distance', (
      select jsonb_build_object(
        'km', public.haversine_km(a.lat, a.lng, b.lat, b.lng),
        'my_city', a.city, 'partner_city', b.city, 'partner_updated_at', b.updated_at)
      from public.locations a, public.locations b
      where a.user_id = uid and b.user_id = partner.id),
    'question', (
      select jsonb_build_object(
        'daily_question_id', dq.id, 'day', dq.day, 'text', coalesce(t.text, t_en.text),
        'i_answered', exists (select 1 from public.answers a where a.daily_question_id = dq.id and a.user_id = uid),
        'partner_answered', exists (select 1 from public.answers a where a.daily_question_id = dq.id and a.user_id = partner.id))
      from public.daily_questions dq
      left join public.question_texts t    on t.question_id = dq.question_id and t.locale = lang
      left join public.question_texts t_en on t_en.question_id = dq.question_id and t_en.locale = 'en'
      where dq.couple_id = me.couple_id and dq.day = today),
    'next_event', (
      select jsonb_build_object(
        'id', e.id, 'title', e.title, 'type', e.type, 'created_by', e.created_by,
        'date', e.date, 'next_date', e.next_date, 'days_until', e.next_date - today)
      from (select ev.*, public.next_occurrence(ev.date, ev.repeats_yearly, today) as next_date
            from public.events ev where ev.couple_id = me.couple_id and ev.show_on_home) e
      where e.next_date >= today order by e.next_date limit 1),
    'latest_note', (
      select jsonb_build_object('id', n.id, 'image_path', n.image_path, 'created_at', n.created_at, 'seen_at', n.seen_at)
      from public.notes n where n.couple_id = me.couple_id and n.from_user = partner.id
      order by n.created_at desc limit 1),
    'plant', (select jsonb_build_object('species', p.species, 'level', p.level)
              from public.couple_plants p where p.couple_id = me.couple_id),
    'unread_letters', (
      select count(*) from public.love_letters l
      where l.couple_id = me.couple_id and l.from_user <> uid and l.deliver_at <= now() and l.opened_at is null),
    'partner_listening', exists (
      select 1 from public.song_listens s
      where s.couple_id = me.couple_id and s.user_id = partner.id
        and s.ended_at is null and s.started_at > now() - interval '6 hours')
  );
end $$;

-- ================================================================ grants
-- Supabase grants new functions to anon and authenticated by default: remove that, then grant
-- only what each function needs.
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;

-- used inside access policies and by the app
grant execute on function public.my_couple_id()                      to authenticated;
grant execute on function public.my_local_date()                     to authenticated;
grant execute on function public.is_anniversary_today()              to authenticated;
grant execute on function public.has_answered(uuid)                  to authenticated;
grant execute on function public.has_answered_round(uuid)            to authenticated;
-- called by the app
grant execute on function public.create_invite()                     to authenticated;
grant execute on function public.unpair()                            to authenticated;
grant execute on function public.get_couple_summary()                to authenticated;
grant execute on function public.get_monthly_recap(date)             to authenticated;
grant execute on function public.start_game(public.game_type, uuid)  to authenticated;
grant execute on function public.game_session_score(uuid)            to authenticated;
grant execute on function public.pull_reason()                       to authenticated;
grant execute on function public.get_jar_counts()                    to authenticated;
grant execute on function public.respond_to_date_night(uuid, public.rsvp_status) to authenticated;
-- public: the invite landing page runs before sign-up
grant execute on function public.get_invite_preview(text)            to anon, authenticated;
-- server only (Edge Functions with the service role, or scheduled jobs)
grant execute on function public.redeem_invite(text, uuid)           to service_role;
grant execute on function public.set_user_plus(uuid, timestamptz)    to service_role;
grant execute on function public.recompute_couple_plus(uuid)         to service_role;
grant execute on function public.is_plus_couple(uuid)                to service_role;
grant execute on function public.assign_daily_questions()            to service_role;
grant execute on function public.reset_streaks()                     to service_role;
