-- ============================================================================
-- Twofold: full schema for all 40 screens.  Run order: 01_schema, 02_functions, 03_security.
-- uuid primary keys, timestamptz in UTC, plain dates for calendar days.
-- Every table that holds couple data carries couple_id (the access rules key on it).
-- ============================================================================

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------- enums
create type public.mood_type        as enum ('happy', 'loved', 'excited', 'calm', 'tired', 'sad');
create type public.event_type       as enum ('birthday', 'anniversary', 'trip', 'reunion', 'other');
create type public.distance_unit    as enum ('km', 'mi');
create type public.location_sharing as enum ('off', 'distance', 'city');
create type public.thread_type      as enum ('question');
create type public.game_type        as enum ('who_is_more_likely', 'this_or_that', 'how_well_do_you_know_me',
                                              'would_you_rather', 'finish_my_sentence');
create type public.game_status      as enum ('in_progress', 'complete', 'abandoned');
create type public.touch_kind       as enum ('pulse', 'hug', 'kiss', 'hold_hands');
create type public.ritual_period    as enum ('morning', 'night');
create type public.journal_source   as enum ('manual', 'note', 'game', 'letter', 'capsule');
create type public.rsvp_status      as enum ('pending', 'in', 'declined');
create type public.date_night_mode  as enum ('video_call', 'in_person');

-- ============================================================================
-- CORE (screens 1, 2, 3, 4, 6, 9, 10, 12, 14, 15, 16, 19, 25)
-- ============================================================================

create table public.couples (
  id               uuid primary key default gen_random_uuid(),
  started_on       date        not null default current_date,       -- anniversary
  streak_count     integer     not null default 0 check (streak_count >= 0),
  streak_last_day  date,
  plus_until       timestamptz,                                      -- latest plus_expires_at of the members
  created_at       timestamptz not null default now(),
  archived_at      timestamptz
);

create table public.profiles (
  id                     uuid primary key references auth.users (id) on delete cascade,
  name                   text        not null default '',
  avatar_url             text,
  birthday               date,
  couple_id              uuid references public.couples (id) on delete set null,
  timezone               text        not null default 'UTC',
  locale                 text        not null default 'en',
  distance_unit          public.distance_unit    not null default 'km',
  location_sharing       public.location_sharing not null default 'distance',   -- screen 10
  expo_push_token        text,
  -- long-distance mode (screen 22) and morning/night ritual (screen 39)
  wake_time              time        not null default '07:00',
  hold_notes_until_wake  boolean     not null default false,
  dual_clock_widget      boolean     not null default true,
  ritual_nudge_time      time,                                       -- null = no evening nudge
  -- Plus: the buyer's own expiry, so Plus follows the buyer to their next couple
  plus_expires_at        timestamptz,
  plus_welcome_seen_at   timestamptz,                                -- screen 25 is shown once
  age_confirmed_at       timestamptz,                                -- 18+ confirmation at sign-up
  created_at             timestamptz not null default now()
);
create index profiles_couple_id_idx on public.profiles (couple_id);

-- One switch per push type (the handoff lists six push types plus streak; screen 10 shows a few).
create table public.notification_prefs (
  user_id          uuid primary key references public.profiles (id) on delete cascade,
  daily_question   boolean not null default true,
  partner_answered boolean not null default true,
  mood             boolean not null default true,
  message          boolean not null default true,
  note             boolean not null default true,
  event_reminder   boolean not null default true,
  streak           boolean not null default true,
  game             boolean not null default true,
  letter           boolean not null default true,
  touch            boolean not null default true,
  ritual           boolean not null default true,
  promise_reminder boolean not null default true,
  capsule_unlock   boolean not null default true,
  journal          boolean not null default true
);

create table public.invites (
  code        text primary key check (code ~ '^[A-HJ-NP-Z2-9]{6}$'),   -- no I, O, 0, 1
  created_by  uuid        not null references public.profiles (id) on delete cascade,
  expires_at  timestamptz not null default now() + interval '48 hours',
  used_by     uuid references public.profiles (id) on delete set null,
  used_at     timestamptz,
  created_at  timestamptz not null default now()
);
create index invites_created_by_idx on public.invites (created_by);

create table public.moods (
  id          uuid primary key default gen_random_uuid(),
  couple_id   uuid        not null references public.couples (id) on delete cascade,
  user_id     uuid        not null references public.profiles (id) on delete cascade,
  mood        public.mood_type not null,
  note        text check (char_length(note) <= 280),
  created_at  timestamptz not null default now()
);
create index moods_couple_created_idx on public.moods (couple_id, created_at desc);

-- One coarse row per user (numeric(5,2) rounds to two decimals). No history.
create table public.locations (
  user_id     uuid primary key references public.profiles (id) on delete cascade,
  couple_id   uuid        not null references public.couples (id) on delete cascade,
  city        text,
  lat         numeric(5,2) not null check (lat between -90 and 90),
  lng         numeric(5,2) not null check (lng between -180 and 180),
  updated_at  timestamptz not null default now()
);
create index locations_couple_idx on public.locations (couple_id);

create table public.questions (
  id        uuid primary key default gen_random_uuid(),
  category  text    not null default 'general',
  pack      text    not null default 'free',
  is_plus   boolean not null default false
);

-- One row per language (use the language subtag: 'en', 'es', 'hi'). Every question needs 'en'.
create table public.question_texts (
  question_id uuid not null references public.questions (id) on delete cascade,
  locale      text not null,
  text        text not null,
  primary key (question_id, locale)
);

create table public.daily_questions (
  id           uuid primary key default gen_random_uuid(),
  couple_id    uuid not null references public.couples (id) on delete cascade,
  question_id  uuid not null references public.questions (id),
  day          date not null,                 -- the local date it was assigned for
  created_at   timestamptz not null default now(),
  unique (couple_id, day),
  unique (id, couple_id)
);

create table public.answers (
  id                 uuid primary key default gen_random_uuid(),
  daily_question_id  uuid not null,
  couple_id          uuid not null,
  user_id            uuid not null references public.profiles (id) on delete cascade,
  text               text not null check (char_length(text) between 1 and 2000),
  created_at         timestamptz not null default now(),
  unique (daily_question_id, user_id),
  foreign key (daily_question_id, couple_id)
    references public.daily_questions (id, couple_id) on delete cascade
);
create index answers_couple_idx on public.answers (couple_id);

create table public.messages (
  id           uuid primary key default gen_random_uuid(),
  couple_id    uuid not null references public.couples (id) on delete cascade,
  thread_type  public.thread_type not null default 'question',
  thread_id    uuid not null,                 -- daily_questions.id when thread_type = 'question'
  user_id      uuid not null references public.profiles (id) on delete cascade,
  text         text not null check (char_length(text) between 1 and 2000),
  created_at   timestamptz not null default now()
);
create index messages_thread_idx on public.messages (thread_type, thread_id, created_at);
create index messages_couple_idx on public.messages (couple_id);

create table public.events (
  id                 uuid primary key default gen_random_uuid(),
  couple_id          uuid not null references public.couples (id) on delete cascade,
  created_by         uuid references public.profiles (id) on delete set null,
  -- '' for the anniversary and birthdays seeded at pairing: the app renders those from
  -- type + created_by (the birthday person) in the user's language.
  title              text not null check (char_length(title) <= 120),
  date               date not null,
  type               public.event_type not null default 'other',
  repeats_yearly     boolean not null default false,
  show_on_home       boolean not null default true,
  remind_days_before integer check (remind_days_before between 0 and 365),   -- null = no reminder
  created_at         timestamptz not null default now()
);
create index events_couple_idx on public.events (couple_id);

-- Drawn notes (screens 14, 15, 17). Strokes keep the ink so more inks can ship later.
create table public.notes (
  id          uuid primary key default gen_random_uuid(),
  couple_id   uuid  not null references public.couples (id) on delete cascade,
  from_user   uuid  not null references public.profiles (id) on delete cascade,
  strokes     jsonb not null,
  image_path  text  not null,                 -- {couple_id}/notes/{id}.png in the private 'couples' bucket
  created_at  timestamptz not null default now(),
  seen_at     timestamptz
);
create index notes_couple_created_idx on public.notes (couple_id, created_at desc);

-- ============================================================================
-- GAMES (screens 5, 11, 26, 27, 28, 29)
-- ============================================================================

-- Prompt library. Clients only see prompts that were dealt to their couple.
create table public.game_prompts (
  id        uuid primary key default gen_random_uuid(),
  game      public.game_type not null,
  category  text    not null default 'general',
  is_plus   boolean not null default false
);
create index game_prompts_game_idx on public.game_prompts (game);

-- text for 'who is more likely' ("forget an anniversary?"), 'finish my sentence' and the
-- quiz ("{name}'s comfort food?" - the app fills {name}). options = the choices for
-- this-or-that, would-you-rather and the quiz; null for the other two games.
create table public.game_prompt_texts (
  prompt_id  uuid not null references public.game_prompts (id) on delete cascade,
  locale     text not null,
  text       text not null,
  options    text[],
  primary key (prompt_id, locale)
);

create table public.game_sessions (
  id               uuid primary key default gen_random_uuid(),
  couple_id        uuid not null references public.couples (id) on delete cascade,
  game             public.game_type   not null,
  status           public.game_status not null default 'in_progress',
  started_by       uuid not null references public.profiles (id) on delete cascade,
  -- Quiz only: the person the quiz is about. They answer about themselves; the other guesses.
  subject_user_id  uuid references public.profiles (id) on delete cascade,
  total_rounds     smallint not null check (total_rounds between 1 and 50),
  created_at       timestamptz not null default now(),
  completed_at     timestamptz,
  check ((game = 'how_well_do_you_know_me') = (subject_user_id is not null)),
  unique (id, couple_id)
);
create index game_sessions_couple_idx on public.game_sessions (couple_id, created_at desc);

create table public.game_rounds (
  id          uuid primary key default gen_random_uuid(),
  session_id  uuid not null,
  couple_id   uuid not null,
  position    smallint not null check (position >= 1),
  prompt_id   uuid not null references public.game_prompts (id),
  unique (session_id, position),
  unique (id, couple_id),
  foreign key (session_id, couple_id) references public.game_sessions (id, couple_id) on delete cascade
);

-- Exactly one of: option index, a chosen person (who is more likely), or free text.
-- Matching is computed (game_session_score), never stored.
create table public.game_answers (
  id              uuid primary key default gen_random_uuid(),
  round_id        uuid not null,
  couple_id       uuid not null,
  user_id         uuid not null references public.profiles (id) on delete cascade,
  choice_index    smallint check (choice_index >= 0),
  choice_user_id  uuid references public.profiles (id) on delete cascade,
  text            text check (char_length(text) between 1 and 1000),
  locked_at       timestamptz not null default now(),
  check (num_nonnulls(choice_index, choice_user_id, text) = 1),
  unique (round_id, user_id),
  foreign key (round_id, couple_id) references public.game_rounds (id, couple_id) on delete cascade
);
create index game_answers_couple_idx on public.game_answers (couple_id);

-- ============================================================================
-- JOURNAL AND OUR STORY (screens 7, 13, 34)
-- ============================================================================

create table public.journal_entries (
  id          uuid primary key default gen_random_uuid(),
  couple_id   uuid not null references public.couples (id) on delete cascade,
  created_by  uuid not null references public.profiles (id) on delete cascade,
  title       text not null check (char_length(title) between 1 and 120),
  taken_on    date not null,
  note        text check (char_length(note) <= 2000),
  photo_path  text,                            -- {couple_id}/journal/{id}.jpg
  source      public.journal_source not null default 'manual',   -- 'note', 'game', ... = "save to journal"
  source_id   uuid,
  created_at  timestamptz not null default now()
);
create index journal_couple_taken_idx on public.journal_entries (couple_id, taken_on desc);

-- Every first, in order. Each moment becomes a yearly event (see trigger in 02_functions).
create table public.story_moments (
  id           uuid primary key default gen_random_uuid(),
  couple_id    uuid not null references public.couples (id) on delete cascade,
  created_by   uuid not null references public.profiles (id) on delete cascade,
  happened_on  date not null,
  title        text not null check (char_length(title) between 1 and 120),
  description  text check (char_length(description) <= 500),
  event_id     uuid references public.events (id) on delete set null,
  created_at   timestamptz not null default now()
);
create index story_couple_idx on public.story_moments (couple_id, happened_on);

-- ============================================================================
-- ROMANTIC GESTURES (screens 21, 30-40)
-- ============================================================================

-- Time capsules (21). The title and date are visible at once; the text sits in its own table
-- that nobody, including the author, can read until opens_on.
create table public.time_capsules (
  id                 uuid primary key default gen_random_uuid(),
  couple_id          uuid not null references public.couples (id) on delete cascade,
  created_by         uuid not null references public.profiles (id) on delete cascade,
  title              text not null check (char_length(title) between 1 and 120),
  opens_on           date not null,
  opens_event_id     uuid references public.events (id) on delete set null,   -- e.g. the reunion
  unlock_notified_at timestamptz,
  created_at         timestamptz not null default now(),
  unique (id, couple_id)
);
create index capsules_couple_idx on public.time_capsules (couple_id, opens_on);

create table public.capsule_contents (
  capsule_id  uuid primary key,
  couple_id   uuid not null,
  body        text not null check (char_length(body) between 1 and 5000),
  foreign key (capsule_id, couple_id) references public.time_capsules (id, couple_id) on delete cascade
);

-- Love letters (31): slow on purpose. The recipient sees one only once deliver_at has passed.
create table public.love_letters (
  id          uuid primary key default gen_random_uuid(),
  couple_id   uuid not null references public.couples (id) on delete cascade,
  from_user   uuid not null references public.profiles (id) on delete cascade,
  body        text not null check (char_length(body) between 1 and 5000),
  deliver_at  timestamptz not null,
  opened_at   timestamptz,
  created_at  timestamptz not null default now()
);
create index letters_couple_idx on public.love_letters (couple_id, deliver_at desc);

-- Voice notes (32): ten seconds at most.
create table public.voice_notes (
  id           uuid primary key default gen_random_uuid(),
  couple_id    uuid not null references public.couples (id) on delete cascade,
  from_user    uuid not null references public.profiles (id) on delete cascade,
  audio_path   text not null,                  -- {couple_id}/voice/{id}.m4a
  duration_ms  integer not null check (duration_ms between 1 and 10000),
  created_at   timestamptz not null default now(),
  played_at    timestamptz
);
create index voice_couple_idx on public.voice_notes (couple_id, created_at desc);

-- Our song (33)
create table public.couple_songs (
  couple_id         uuid primary key references public.couples (id) on delete cascade,
  title             text not null,
  artist            text not null,
  spotify_url       text check (spotify_url ~ '^https://'),
  apple_music_url   text check (apple_music_url ~ '^https://'),
  set_by            uuid references public.profiles (id) on delete set null,
  updated_at        timestamptz not null default now()
);

-- "Maya is listening to your song": ended_at null means still listening.
create table public.song_listens (
  id          uuid primary key default gen_random_uuid(),
  couple_id   uuid not null references public.couples (id) on delete cascade,
  user_id     uuid not null references public.profiles (id) on delete cascade,
  started_at  timestamptz not null default now(),
  ended_at    timestamptz
);
create index song_listens_couple_idx on public.song_listens (couple_id, started_at desc);

-- Reasons jar (35): you write reasons for your partner; they pull one a day.
create table public.jar_reasons (
  id          uuid primary key default gen_random_uuid(),
  couple_id   uuid not null references public.couples (id) on delete cascade,
  from_user   uuid not null references public.profiles (id) on delete cascade,
  text        text not null check (char_length(text) between 1 and 280),
  created_at  timestamptz not null default now(),
  pulled_by   uuid references public.profiles (id) on delete set null,
  pulled_at   timestamptz,
  pulled_on   date,                            -- the puller's local date
  check ((pulled_by is null) = (pulled_at is null)),
  check (pulled_by is null or pulled_by <> from_user)
);
create index jar_couple_idx on public.jar_reasons (couple_id);
create unique index jar_one_pull_per_day on public.jar_reasons (pulled_by, pulled_on) where pulled_by is not null;

-- Surprise date night (36). The plan is hidden until the start time.
create table public.date_nights (
  id            uuid primary key default gen_random_uuid(),
  couple_id     uuid not null references public.couples (id) on delete cascade,
  planned_by    uuid not null references public.profiles (id) on delete cascade,
  starts_at     timestamptz not null,
  mode          public.date_night_mode not null default 'video_call',
  teasers       text[] not null default '{}' check (cardinality(teasers) <= 5),   -- "Dress warm", ...
  rsvp          public.rsvp_status not null default 'pending',
  responded_at  timestamptz,
  created_at    timestamptz not null default now(),
  unique (id, couple_id)
);
create index date_nights_couple_idx on public.date_nights (couple_id, starts_at);

create table public.date_night_plans (
  date_night_id  uuid primary key,
  couple_id      uuid not null,
  title          text not null check (char_length(title) between 1 and 120),
  details        text check (char_length(details) <= 2000),
  foreign key (date_night_id, couple_id) references public.date_nights (id, couple_id) on delete cascade
);

-- Wish lists (37). Both see the list; only the claimer sees their own claims.
create table public.wishes (
  id           uuid primary key default gen_random_uuid(),
  couple_id    uuid not null references public.couples (id) on delete cascade,
  owner_id     uuid not null references public.profiles (id) on delete cascade,
  text         text not null check (char_length(text) between 1 and 200),
  created_at   timestamptz not null default now(),
  archived_at  timestamptz,
  unique (id, couple_id)
);
create index wishes_couple_idx on public.wishes (couple_id);

create table public.wish_claims (
  wish_id     uuid primary key,
  couple_id   uuid not null,
  claimed_by  uuid not null references public.profiles (id) on delete cascade,
  claimed_at  timestamptz not null default now(),
  foreign key (wish_id, couple_id) references public.wishes (id, couple_id) on delete cascade
);

-- Touches (20, 38): a thinking-of-you tap, hug, kiss or hand to hold.
create table public.touches (
  id          uuid primary key default gen_random_uuid(),
  couple_id   uuid not null references public.couples (id) on delete cascade,
  from_user   uuid not null references public.profiles (id) on delete cascade,
  kind        public.touch_kind not null,
  created_at  timestamptz not null default now(),
  seen_at     timestamptz
);
create index touches_couple_idx on public.touches (couple_id, created_at desc);

-- Good morning / good night (39). A reply is a check-in whose reply_to points at the greeting.
create table public.ritual_checkins (
  id          uuid primary key default gen_random_uuid(),
  couple_id   uuid not null references public.couples (id) on delete cascade,
  user_id     uuid not null references public.profiles (id) on delete cascade,
  period      public.ritual_period not null,
  message     text not null check (char_length(message) between 1 and 200),
  sent_on     date not null,                   -- the sender's local date
  reply_to    uuid references public.ritual_checkins (id) on delete set null,
  created_at  timestamptz not null default now()
);
create index ritual_couple_idx on public.ritual_checkins (couple_id, sent_on desc);
create unique index ritual_one_greeting_per_period on public.ritual_checkins (user_id, period, sent_on)
  where reply_to is null;
create unique index ritual_one_reply on public.ritual_checkins (reply_to, user_id)
  where reply_to is not null;

-- Promises (40). Both see the promise; only the maker has reminders.
create table public.promises (
  id           uuid primary key default gen_random_uuid(),
  couple_id    uuid not null references public.couples (id) on delete cascade,
  made_by      uuid not null references public.profiles (id) on delete cascade,
  text         text not null check (char_length(text) between 1 and 200),
  created_at   timestamptz not null default now(),
  archived_at  timestamptz,
  unique (id, couple_id)
);
create index promises_couple_idx on public.promises (couple_id);

create table public.promise_reminders (
  promise_id     uuid primary key references public.promises (id) on delete cascade,
  user_id        uuid not null references public.profiles (id) on delete cascade,
  reminder_time  time not null,
  days_of_week   smallint[] check (days_of_week <@ array[1,2,3,4,5,6,7]::smallint[]),   -- ISO, 1 = Monday; null = see on_date
  on_date        date                                                                    -- one-off reminder
);

create table public.promise_keeps (
  id          uuid primary key default gen_random_uuid(),
  promise_id  uuid not null,
  couple_id   uuid not null,
  kept_by     uuid not null references public.profiles (id) on delete cascade,
  week_start  date not null,                   -- Monday of the week, in the maker's local time
  kept_at     timestamptz not null default now(),
  unique (promise_id, week_start),
  foreign key (promise_id, couple_id) references public.promises (id, couple_id) on delete cascade
);

-- Couple plant (24). Grows when both check in; the server job updates level and misses.
create table public.couple_plants (
  couple_id      uuid primary key references public.couples (id) on delete cascade,
  species        text     not null default 'mango',
  level          smallint not null default 1 check (level between 1 and 5),
  growth_points  integer  not null default 0 check (growth_points >= 0),
  missed_days    smallint not null default 0 check (missed_days >= 0),
  last_grown_on  date,
  updated_at     timestamptz not null default now()
);

create table public.plant_checkins (
  user_id    uuid not null references public.profiles (id) on delete cascade,
  couple_id  uuid not null references public.couples (id) on delete cascade,
  day        date not null,                    -- the user's local date
  created_at timestamptz not null default now(),
  primary key (user_id, day)
);
create index plant_checkins_couple_idx on public.plant_checkins (couple_id, day desc);

-- Shareable monthly recap (18). Numbers are computed (get_monthly_recap); only the
-- featured answer needs storing, and it is shown only if both partners agree.
create table public.monthly_recaps (
  couple_id           uuid not null references public.couples (id) on delete cascade,
  month               date not null check (extract(day from month) = 1),   -- first day of the month
  featured_answer_id  uuid references public.answers (id) on delete set null,
  created_at          timestamptz not null default now(),
  primary key (couple_id, month)
);

create table public.recap_consents (
  couple_id       uuid not null,
  month           date not null,
  user_id         uuid not null references public.profiles (id) on delete cascade,
  include_answer  boolean not null default false,
  primary key (couple_id, month, user_id),
  foreign key (couple_id, month) references public.monthly_recaps (couple_id, month) on delete cascade
);

-- ============================================================================
-- OCCASIONS, WIDGETS, BILLING (screens 8, 16, 23, 25)
-- ============================================================================

-- Language and occasions (23). Names come from i18n by key. 'calendar' occasions move every
-- year, so their dates are listed in occasion_dates (fill a few years ahead).
create table public.occasions (
  id     uuid primary key default gen_random_uuid(),
  key    text not null unique,
  kind   text not null check (kind in ('fixed', 'calendar')),
  month  smallint check (month between 1 and 12),
  day    smallint check (day between 1 and 31),
  check ((kind = 'fixed') = (month is not null and day is not null))
);

create table public.occasion_dates (
  occasion_id  uuid not null references public.occasions (id) on delete cascade,
  year         smallint not null,
  date         date not null,
  primary key (occasion_id, year)
);

create table public.couple_occasions (
  couple_id    uuid not null references public.couples (id) on delete cascade,
  occasion_id  uuid not null references public.occasions (id) on delete cascade,
  enabled      boolean not null default true,
  primary key (couple_id, occasion_id)
);

-- Widgets (8): per-user style. Free couples get the 'default' style only (enforced by trigger).
create table public.widget_prefs (
  user_id  uuid not null references public.profiles (id) on delete cascade,
  widget   text not null check (widget in ('days_together', 'partner_mood', 'distance', 'note', 'song', 'ritual')),
  style    text not null default 'default',
  color    text not null default 'rose',
  primary key (user_id, widget)
);

-- Every RevenueCat webhook call, for idempotency and audit. Service role only.
create table public.revenuecat_events (
  event_id      text primary key,
  app_user_id   uuid,
  type          text not null,
  product_id    text,
  expires_at    timestamptz,
  payload       jsonb not null,
  received_at   timestamptz not null default now()
);

-- ---------------------------------------------------------------- reference data
insert into public.occasions (key, kind, month, day) values
  ('valentines_day',  'fixed',    2, 14),
  ('christmas',       'fixed',   12, 25),
  ('new_years_eve',   'fixed',   12, 31),
  ('lunar_new_year',  'calendar', null, null),
  ('diwali',          'calendar', null, null);
