-- ============================================================================
-- Twofold: access rules.  Run after 02_functions.sql.
-- The app connects as `authenticated`; Edge Functions use service_role (bypasses all of this).
--  1. Privileges are granted per table AND per column, so a client can never write couple_id,
--     plus_*, streak_* or another person's rows, even on a row it may see.
--  2. Row policies then limit every row to the caller's couple.
--  3. Anything that must stay hidden until later is hidden by a policy, not by the app:
--     answers, game answers, capsule text, undelivered letters, date-night plans,
--     other people's wish claims, unpulled jar reasons.
-- Updates are granted only where a screen needs them; most content is append-only.
-- ============================================================================

alter default privileges in schema public revoke all on tables from anon, authenticated;
revoke all on all tables in schema public from anon, authenticated;

alter table public.profiles            enable row level security;
alter table public.notification_prefs  enable row level security;
alter table public.couples             enable row level security;
alter table public.invites             enable row level security;
alter table public.moods               enable row level security;
alter table public.locations           enable row level security;
alter table public.questions           enable row level security;
alter table public.question_texts      enable row level security;
alter table public.daily_questions     enable row level security;
alter table public.answers             enable row level security;
alter table public.messages            enable row level security;
alter table public.events              enable row level security;
alter table public.notes               enable row level security;
alter table public.game_prompts        enable row level security;
alter table public.game_prompt_texts   enable row level security;
alter table public.game_sessions       enable row level security;
alter table public.game_rounds         enable row level security;
alter table public.game_answers        enable row level security;
alter table public.journal_entries     enable row level security;
alter table public.story_moments       enable row level security;
alter table public.time_capsules       enable row level security;
alter table public.capsule_contents    enable row level security;
alter table public.love_letters        enable row level security;
alter table public.voice_notes         enable row level security;
alter table public.couple_songs        enable row level security;
alter table public.song_listens        enable row level security;
alter table public.jar_reasons         enable row level security;
alter table public.date_nights         enable row level security;
alter table public.date_night_plans    enable row level security;
alter table public.wishes              enable row level security;
alter table public.wish_claims         enable row level security;
alter table public.touches             enable row level security;
alter table public.ritual_checkins     enable row level security;
alter table public.promises            enable row level security;
alter table public.promise_reminders   enable row level security;
alter table public.promise_keeps       enable row level security;
alter table public.couple_plants       enable row level security;
alter table public.plant_checkins      enable row level security;
alter table public.monthly_recaps      enable row level security;
alter table public.recap_consents      enable row level security;
alter table public.occasions           enable row level security;
alter table public.occasion_dates      enable row level security;
alter table public.couple_occasions    enable row level security;
alter table public.widget_prefs        enable row level security;
alter table public.revenuecat_events   enable row level security;   -- no policies: service role only

-- ============================================================================ account
-- Own row only. Rows are created by the sign-up trigger. couple_id, plus_expires_at, id and
-- created_at are not updatable by clients.
grant select on public.profiles to authenticated;
grant update (name, avatar_url, birthday, timezone, locale, distance_unit, location_sharing,
              expo_push_token, wake_time, hold_notes_until_wake, dual_clock_widget,
              ritual_nudge_time, plus_welcome_seen_at, age_confirmed_at)
  on public.profiles to authenticated;
create policy profiles_select_own on public.profiles for select to authenticated using (id = auth.uid());
create policy profiles_update_own on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

-- The partner sees only name, avatar, birthday and time zone, through this view.
create view public.partner_profiles as
  select id, couple_id, name, avatar_url, birthday, timezone
  from public.profiles
  where couple_id is not null and couple_id = public.my_couple_id() and id <> auth.uid();
grant select on public.partner_profiles to authenticated;
comment on view public.partner_profiles is
  'Deliberately runs with the owner''s rights: limited columns of the caller''s partner only.';

grant select, update (daily_question, partner_answered, mood, message, note, event_reminder, streak, game,
                      letter, touch, ritual, promise_reminder, capsule_unlock, journal)
  on public.notification_prefs to authenticated;
grant select on public.notification_prefs to authenticated;
create policy notification_prefs_own_select on public.notification_prefs for select to authenticated
  using (user_id = auth.uid());
create policy notification_prefs_own_update on public.notification_prefs for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Clients read their couple and edit the anniversary date. plus_until and streak_* are server-written.
grant select on public.couples to authenticated;
grant update (started_on) on public.couples to authenticated;
create policy couples_select on public.couples for select to authenticated using (id = public.my_couple_id());
create policy couples_update on public.couples for update to authenticated
  using (id = public.my_couple_id()) with check (id = public.my_couple_id());

-- Invites are created by create_invite() and redeemed by redeem_invite().
grant select on public.invites to authenticated;
create policy invites_select_own on public.invites for select to authenticated using (created_by = auth.uid());

grant select, insert, delete on public.widget_prefs to authenticated;
grant update (style, color) on public.widget_prefs to authenticated;
create policy widget_prefs_select on public.widget_prefs for select to authenticated using (user_id = auth.uid());
create policy widget_prefs_insert on public.widget_prefs for insert to authenticated with check (user_id = auth.uid());
create policy widget_prefs_update on public.widget_prefs for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy widget_prefs_delete on public.widget_prefs for delete to authenticated using (user_id = auth.uid());

-- ============================================================================ daily loop
grant select, insert on public.moods to authenticated;
create policy moods_select on public.moods for select to authenticated using (couple_id = public.my_couple_id());
create policy moods_insert on public.moods for insert to authenticated
  with check (couple_id = public.my_couple_id() and user_id = auth.uid());

grant select, insert on public.locations to authenticated;
grant update (city, lat, lng) on public.locations to authenticated;
create policy locations_select on public.locations for select to authenticated using (couple_id = public.my_couple_id());
create policy locations_insert on public.locations for insert to authenticated
  with check (couple_id = public.my_couple_id() and user_id = auth.uid());
create policy locations_update on public.locations for update to authenticated
  using (user_id = auth.uid()) with check (couple_id = public.my_couple_id() and user_id = auth.uid());

-- The question library is not browsable: a couple reads only what was assigned to it.
grant select on public.questions, public.question_texts, public.daily_questions to authenticated;
create policy daily_questions_select on public.daily_questions for select to authenticated
  using (couple_id = public.my_couple_id());
create policy questions_select on public.questions for select to authenticated using (
  exists (select 1 from public.daily_questions dq
          where dq.question_id = questions.id and dq.couple_id = public.my_couple_id()));
create policy question_texts_select on public.question_texts for select to authenticated using (
  exists (select 1 from public.daily_questions dq
          where dq.question_id = question_texts.question_id and dq.couple_id = public.my_couple_id()));

-- A partner's answer stays hidden until you have answered. The composite foreign key already
-- proves the question belongs to the couple.
grant select, insert on public.answers to authenticated;
create policy answers_select on public.answers for select to authenticated using (
  user_id = auth.uid() or (couple_id = public.my_couple_id() and public.has_answered(daily_question_id)));
create policy answers_insert on public.answers for insert to authenticated
  with check (couple_id = public.my_couple_id() and user_id = auth.uid());

-- "Alex has answered": presence only, never the text.
create view public.answer_status as
  select daily_question_id, couple_id, user_id, created_at
  from public.answers where couple_id = public.my_couple_id();
grant select on public.answer_status to authenticated;

grant select, insert on public.messages to authenticated;
create policy messages_select on public.messages for select to authenticated using (couple_id = public.my_couple_id());
create policy messages_insert on public.messages for insert to authenticated with check (
  couple_id = public.my_couple_id() and user_id = auth.uid() and thread_type = 'question'
  and exists (select 1 from public.daily_questions dq
              where dq.id = thread_id and dq.couple_id = public.my_couple_id()));

grant select, insert, delete on public.events to authenticated;
grant update (title, date, type, repeats_yearly, show_on_home, remind_days_before) on public.events to authenticated;
create policy events_select on public.events for select to authenticated using (couple_id = public.my_couple_id());
create policy events_insert on public.events for insert to authenticated
  with check (couple_id = public.my_couple_id() and created_by = auth.uid());
create policy events_update on public.events for update to authenticated
  using (couple_id = public.my_couple_id()) with check (couple_id = public.my_couple_id());
create policy events_delete on public.events for delete to authenticated using (couple_id = public.my_couple_id());

-- Notes are sent once; only the receiver can mark one seen. The free limit is a trigger.
grant select, insert on public.notes to authenticated;
grant update (seen_at) on public.notes to authenticated;
create policy notes_select on public.notes for select to authenticated using (couple_id = public.my_couple_id());
create policy notes_insert on public.notes for insert to authenticated with check (
  couple_id = public.my_couple_id() and from_user = auth.uid()
  and image_path = couple_id::text || '/notes/' || id::text || '.png');
create policy notes_mark_seen on public.notes for update to authenticated
  using (couple_id = public.my_couple_id() and from_user <> auth.uid())
  with check (couple_id = public.my_couple_id() and from_user <> auth.uid());

-- ============================================================================ games
-- Prompts are readable only once dealt to your couple. Sessions are created by start_game().
grant select on public.game_prompts, public.game_prompt_texts, public.game_rounds to authenticated;
grant select on public.game_sessions to authenticated;
grant update (status, completed_at) on public.game_sessions to authenticated;
create policy game_sessions_select on public.game_sessions for select to authenticated
  using (couple_id = public.my_couple_id());
create policy game_sessions_update on public.game_sessions for update to authenticated
  using (couple_id = public.my_couple_id()) with check (couple_id = public.my_couple_id());
create policy game_rounds_select on public.game_rounds for select to authenticated
  using (couple_id = public.my_couple_id());
create policy game_prompts_select on public.game_prompts for select to authenticated using (
  exists (select 1 from public.game_rounds r where r.prompt_id = game_prompts.id and r.couple_id = public.my_couple_id()));
create policy game_prompt_texts_select on public.game_prompt_texts for select to authenticated using (
  exists (select 1 from public.game_rounds r where r.prompt_id = game_prompt_texts.prompt_id and r.couple_id = public.my_couple_id()));

-- Answers are hidden until you have locked yours. Append-only.
grant select, insert on public.game_answers to authenticated;
create policy game_answers_select on public.game_answers for select to authenticated using (
  user_id = auth.uid() or (couple_id = public.my_couple_id() and public.has_answered_round(round_id)));
create policy game_answers_insert on public.game_answers for insert to authenticated
  with check (couple_id = public.my_couple_id() and user_id = auth.uid());

-- "Alex has picked": presence only.
create view public.game_answer_status as
  select round_id, couple_id, user_id, locked_at
  from public.game_answers where couple_id = public.my_couple_id();
grant select on public.game_answer_status to authenticated;

-- ============================================================================ journal and story
grant select, insert, delete on public.journal_entries to authenticated;
grant update (title, taken_on, note) on public.journal_entries to authenticated;
create policy journal_select on public.journal_entries for select to authenticated using (couple_id = public.my_couple_id());
create policy journal_insert on public.journal_entries for insert to authenticated with check (
  couple_id = public.my_couple_id() and created_by = auth.uid()
  and (photo_path is null or starts_with(photo_path, couple_id::text || '/journal/')));
create policy journal_update on public.journal_entries for update to authenticated
  using (couple_id = public.my_couple_id()) with check (couple_id = public.my_couple_id());
create policy journal_delete on public.journal_entries for delete to authenticated
  using (couple_id = public.my_couple_id() and created_by = auth.uid());

grant select, insert, delete on public.story_moments to authenticated;
grant update (happened_on, title, description) on public.story_moments to authenticated;
create policy story_select on public.story_moments for select to authenticated using (couple_id = public.my_couple_id());
create policy story_insert on public.story_moments for insert to authenticated
  with check (couple_id = public.my_couple_id() and created_by = auth.uid());
create policy story_update on public.story_moments for update to authenticated
  using (couple_id = public.my_couple_id()) with check (couple_id = public.my_couple_id());
create policy story_delete on public.story_moments for delete to authenticated using (couple_id = public.my_couple_id());

-- ============================================================================ romantic features
-- Time capsules: the row (title, date) is visible at once; the text is readable by nobody,
-- the author included, until the opening date. Sealed capsules cannot be edited or deleted.
grant select, insert on public.time_capsules to authenticated;
grant select, insert on public.capsule_contents to authenticated;
create policy capsules_select on public.time_capsules for select to authenticated using (couple_id = public.my_couple_id());
create policy capsules_insert on public.time_capsules for insert to authenticated with check (
  couple_id = public.my_couple_id() and created_by = auth.uid() and opens_on > public.my_local_date());
create policy capsule_contents_select on public.capsule_contents for select to authenticated using (
  couple_id = public.my_couple_id()
  and exists (select 1 from public.time_capsules c where c.id = capsule_id and c.opens_on <= public.my_local_date()));
create policy capsule_contents_insert on public.capsule_contents for insert to authenticated with check (
  couple_id = public.my_couple_id()
  and exists (select 1 from public.time_capsules c where c.id = capsule_id and c.created_by = auth.uid()));

-- Love letters: the recipient sees one only after deliver_at; the writer always sees their own.
grant select, insert on public.love_letters to authenticated;
grant update (opened_at) on public.love_letters to authenticated;
create policy letters_select on public.love_letters for select to authenticated using (
  from_user = auth.uid() or (couple_id = public.my_couple_id() and deliver_at <= now()));
create policy letters_insert on public.love_letters for insert to authenticated
  with check (couple_id = public.my_couple_id() and from_user = auth.uid());
create policy letters_mark_opened on public.love_letters for update to authenticated
  using (couple_id = public.my_couple_id() and from_user <> auth.uid() and deliver_at <= now())
  with check (couple_id = public.my_couple_id() and from_user <> auth.uid());

grant select, insert on public.voice_notes to authenticated;
grant update (played_at) on public.voice_notes to authenticated;
create policy voice_select on public.voice_notes for select to authenticated using (couple_id = public.my_couple_id());
create policy voice_insert on public.voice_notes for insert to authenticated with check (
  couple_id = public.my_couple_id() and from_user = auth.uid()
  and starts_with(audio_path, couple_id::text || '/voice/'));
create policy voice_mark_played on public.voice_notes for update to authenticated
  using (couple_id = public.my_couple_id() and from_user <> auth.uid())
  with check (couple_id = public.my_couple_id() and from_user <> auth.uid());

grant select, insert on public.couple_songs to authenticated;
grant update (title, artist, spotify_url, apple_music_url, set_by) on public.couple_songs to authenticated;
create policy songs_select on public.couple_songs for select to authenticated using (couple_id = public.my_couple_id());
create policy songs_insert on public.couple_songs for insert to authenticated
  with check (couple_id = public.my_couple_id() and set_by = auth.uid());
create policy songs_update on public.couple_songs for update to authenticated
  using (couple_id = public.my_couple_id()) with check (couple_id = public.my_couple_id() and set_by = auth.uid());

grant select, insert on public.song_listens to authenticated;
grant update (ended_at) on public.song_listens to authenticated;
create policy listens_select on public.song_listens for select to authenticated using (couple_id = public.my_couple_id());
create policy listens_insert on public.song_listens for insert to authenticated
  with check (couple_id = public.my_couple_id() and user_id = auth.uid());
create policy listens_update on public.song_listens for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Reasons jar: you see reasons you wrote and reasons you pulled; the whole jar opens on your
-- anniversary. Pulling goes through pull_reason().
grant select, insert, delete on public.jar_reasons to authenticated;
create policy jar_select on public.jar_reasons for select to authenticated using (
  couple_id = public.my_couple_id()
  and (from_user = auth.uid() or pulled_by = auth.uid() or public.is_anniversary_today()));
create policy jar_insert on public.jar_reasons for insert to authenticated with check (
  couple_id = public.my_couple_id() and from_user = auth.uid() and pulled_by is null);
create policy jar_delete on public.jar_reasons for delete to authenticated
  using (from_user = auth.uid() and pulled_at is null);

-- Date night: teasers are visible at once; the plan itself only once it starts. The invited
-- partner answers through respond_to_date_night().
grant select, insert, delete on public.date_nights to authenticated;
grant update (starts_at, mode, teasers) on public.date_nights to authenticated;
create policy date_nights_select on public.date_nights for select to authenticated using (couple_id = public.my_couple_id());
create policy date_nights_insert on public.date_nights for insert to authenticated
  with check (couple_id = public.my_couple_id() and planned_by = auth.uid() and rsvp = 'pending');
create policy date_nights_update on public.date_nights for update to authenticated
  using (planned_by = auth.uid()) with check (couple_id = public.my_couple_id() and planned_by = auth.uid());
create policy date_nights_delete on public.date_nights for delete to authenticated using (planned_by = auth.uid());

grant select, insert on public.date_night_plans to authenticated;
grant update (title, details) on public.date_night_plans to authenticated;
create policy plans_select on public.date_night_plans for select to authenticated using (
  couple_id = public.my_couple_id()
  and exists (select 1 from public.date_nights d
              where d.id = date_night_id and (d.planned_by = auth.uid() or d.starts_at <= now())));
create policy plans_insert on public.date_night_plans for insert to authenticated with check (
  couple_id = public.my_couple_id()
  and exists (select 1 from public.date_nights d where d.id = date_night_id and d.planned_by = auth.uid()));
create policy plans_update on public.date_night_plans for update to authenticated using (
  exists (select 1 from public.date_nights d where d.id = date_night_id and d.planned_by = auth.uid()));

-- Wish lists: both see the list; a claim is visible only to the person who made it.
grant select, insert, delete on public.wishes to authenticated;
grant update (text, archived_at) on public.wishes to authenticated;
create policy wishes_select on public.wishes for select to authenticated using (couple_id = public.my_couple_id());
create policy wishes_insert on public.wishes for insert to authenticated
  with check (couple_id = public.my_couple_id() and owner_id = auth.uid());
create policy wishes_update on public.wishes for update to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy wishes_delete on public.wishes for delete to authenticated using (owner_id = auth.uid());

grant select, insert, delete on public.wish_claims to authenticated;
create policy claims_select on public.wish_claims for select to authenticated using (claimed_by = auth.uid());
create policy claims_insert on public.wish_claims for insert to authenticated with check (
  couple_id = public.my_couple_id() and claimed_by = auth.uid()
  and exists (select 1 from public.wishes w where w.id = wish_id and w.owner_id <> auth.uid()));
create policy claims_delete on public.wish_claims for delete to authenticated using (claimed_by = auth.uid());

grant select, insert on public.touches to authenticated;
grant update (seen_at) on public.touches to authenticated;
create policy touches_select on public.touches for select to authenticated using (couple_id = public.my_couple_id());
create policy touches_insert on public.touches for insert to authenticated
  with check (couple_id = public.my_couple_id() and from_user = auth.uid());
create policy touches_mark_seen on public.touches for update to authenticated
  using (couple_id = public.my_couple_id() and from_user <> auth.uid())
  with check (couple_id = public.my_couple_id() and from_user <> auth.uid());

grant select, insert on public.ritual_checkins to authenticated;
create policy ritual_select on public.ritual_checkins for select to authenticated using (couple_id = public.my_couple_id());
create policy ritual_insert on public.ritual_checkins for insert to authenticated
  with check (couple_id = public.my_couple_id() and user_id = auth.uid());

-- Promises: both see them; reminders are the maker's alone.
grant select, insert, delete on public.promises to authenticated;
grant update (text, archived_at) on public.promises to authenticated;
create policy promises_select on public.promises for select to authenticated using (couple_id = public.my_couple_id());
create policy promises_insert on public.promises for insert to authenticated
  with check (couple_id = public.my_couple_id() and made_by = auth.uid());
create policy promises_update on public.promises for update to authenticated
  using (made_by = auth.uid()) with check (made_by = auth.uid());
create policy promises_delete on public.promises for delete to authenticated using (made_by = auth.uid());

grant select, insert, update, delete on public.promise_reminders to authenticated;
create policy reminders_all on public.promise_reminders for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid()
              and exists (select 1 from public.promises p where p.id = promise_id and p.made_by = auth.uid()));

grant select, insert, delete on public.promise_keeps to authenticated;
create policy keeps_select on public.promise_keeps for select to authenticated using (couple_id = public.my_couple_id());
create policy keeps_insert on public.promise_keeps for insert to authenticated with check (
  couple_id = public.my_couple_id() and kept_by = auth.uid()
  and exists (select 1 from public.promises p where p.id = promise_id and p.made_by = auth.uid()));
create policy keeps_delete on public.promise_keeps for delete to authenticated using (kept_by = auth.uid());

-- The plant is changed by the server job only; each person records their own daily check-in.
grant select on public.couple_plants to authenticated;
create policy plants_select on public.couple_plants for select to authenticated using (couple_id = public.my_couple_id());
grant select, insert on public.plant_checkins to authenticated;
create policy checkins_select on public.plant_checkins for select to authenticated using (couple_id = public.my_couple_id());
create policy checkins_insert on public.plant_checkins for insert to authenticated
  with check (couple_id = public.my_couple_id() and user_id = auth.uid());

-- Recap: a featured answer must belong to the couple, and shows only when both agree.
grant select, insert on public.monthly_recaps to authenticated;
grant update (featured_answer_id) on public.monthly_recaps to authenticated;
create policy recaps_select on public.monthly_recaps for select to authenticated using (couple_id = public.my_couple_id());
create policy recaps_insert on public.monthly_recaps for insert to authenticated with check (
  couple_id = public.my_couple_id()
  and (featured_answer_id is null
       or exists (select 1 from public.answers a where a.id = featured_answer_id and a.couple_id = public.my_couple_id())));
create policy recaps_update on public.monthly_recaps for update to authenticated
  using (couple_id = public.my_couple_id())
  with check (couple_id = public.my_couple_id()
              and (featured_answer_id is null
                   or exists (select 1 from public.answers a where a.id = featured_answer_id and a.couple_id = public.my_couple_id())));

grant select, insert on public.recap_consents to authenticated;
grant update (include_answer) on public.recap_consents to authenticated;
create policy consents_select on public.recap_consents for select to authenticated using (couple_id = public.my_couple_id());
create policy consents_insert on public.recap_consents for insert to authenticated
  with check (couple_id = public.my_couple_id() and user_id = auth.uid());
create policy consents_update on public.recap_consents for update to authenticated
  using (user_id = auth.uid()) with check (couple_id = public.my_couple_id() and user_id = auth.uid());

-- ============================================================================ occasions
grant select on public.occasions, public.occasion_dates to authenticated;
create policy occasions_select on public.occasions for select to authenticated using (true);
create policy occasion_dates_select on public.occasion_dates for select to authenticated using (true);

grant select, insert, delete on public.couple_occasions to authenticated;
grant update (enabled) on public.couple_occasions to authenticated;
create policy couple_occasions_select on public.couple_occasions for select to authenticated
  using (couple_id = public.my_couple_id());
create policy couple_occasions_insert on public.couple_occasions for insert to authenticated
  with check (couple_id = public.my_couple_id());
create policy couple_occasions_update on public.couple_occasions for update to authenticated
  using (couple_id = public.my_couple_id()) with check (couple_id = public.my_couple_id());
create policy couple_occasions_delete on public.couple_occasions for delete to authenticated
  using (couple_id = public.my_couple_id());

-- ============================================================================ storage
-- One private bucket. Object names start with the couple id:
--   {couple_id}/notes/{note_id}.png   {couple_id}/journal/...   {couple_id}/voice/...
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('couples', 'couples', false, 5242880,
        array['image/png', 'image/jpeg', 'image/webp', 'audio/mp4', 'audio/x-m4a', 'audio/aac', 'audio/mpeg'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create policy couples_bucket_select on storage.objects for select to authenticated using (
  bucket_id = 'couples' and (storage.foldername(name))[1] = public.my_couple_id()::text);
create policy couples_bucket_insert on storage.objects for insert to authenticated with check (
  bucket_id = 'couples' and (storage.foldername(name))[1] = public.my_couple_id()::text);
create policy couples_bucket_delete on storage.objects for delete to authenticated using (
  bucket_id = 'couples' and (storage.foldername(name))[1] = public.my_couple_id()::text);

-- ============================================================================ realtime
-- One channel per couple carries inserts on these tables. Realtime applies the policies above,
-- so a partner's answer is delivered only once you have answered too.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table
      public.moods, public.answers, public.messages, public.notes, public.touches,
      public.ritual_checkins, public.voice_notes, public.song_listens, public.game_answers,
      public.game_sessions, public.date_nights;
  end if;
end $$;
