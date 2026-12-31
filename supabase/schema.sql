-- TrackTale schema. Apply once per environment (Supabase SQL editor or MCP apply_migration).

create table if not exists users (
  telegram_id bigint primary key,
  display_name text not null,
  is_owner boolean not null default false,
  -- Secret slug for this traveller's permanent /traveler/{slug} page.
  traveler_slug text unique,
  created_at timestamptz not null default now()
);

create table if not exists invites (
  code text primary key,
  created_by bigint not null references users(telegram_id),
  used_by bigint references users(telegram_id),
  expires_at timestamptz,
  created_at timestamptz not null default now()
);

-- A trip belongs to the Telegram chat it was created in — a private chat or a
-- group where several travellers contribute to the same journey.
create table if not exists chats (
  chat_id bigint primary key,
  type text not null default 'private',
  title text,
  active_trip_id uuid,
  created_at timestamptz not null default now()
);

create table if not exists trips (
  id uuid primary key default gen_random_uuid(),
  chat_id bigint not null references chats(chat_id) on delete cascade,
  owner_telegram_id bigint not null references users(telegram_id),
  name text not null,
  start_date date not null,
  end_date date not null,
  timezone text not null default 'Europe/Berlin',
  share_slug text not null unique,
  current_day_number int,
  live_url text,
  live_expires_at timestamptz,
  -- Set by /endtrip. A finished trip keeps its pages but stops being written to.
  finished_at timestamptz,
  reminders_enabled boolean not null default true,
  og_path text,
  og_updated_at timestamptz,
  archive_path text,
  archived_at timestamptz,
  created_at timestamptz not null default now()
);

alter table chats
  add constraint chats_active_trip_fk
  foreign key (active_trip_id) references trips(id) on delete set null;

create table if not exists plan_segments (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references trips(id) on delete cascade,
  source_url text,
  name text,
  geojson jsonb not null,
  distance_m double precision not null default 0,
  elevation_up double precision not null default 0,
  sort_order int not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists days (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references trips(id) on delete cascade,
  day_number int not null,
  date date not null,
  color text not null,
  unique (trip_id, day_number)
);

create table if not exists track_segments (
  id uuid primary key default gen_random_uuid(),
  day_id uuid not null references days(id) on delete cascade,
  geojson jsonb not null,
  distance_m double precision not null default 0,
  duration_s double precision not null default 0,
  moving_s double precision not null default 0,
  elevation_up double precision not null default 0,
  elevation_down double precision not null default 0,
  sport text,
  name text,
  source text not null check (source in ('komoot', 'gpx', 'fit')),
  source_url text,
  started_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists media (
  id uuid primary key default gen_random_uuid(),
  day_id uuid not null references days(id) on delete cascade,
  storage_path text not null,
  thumb_path text,
  caption text,
  telegram_date timestamptz not null,
  -- When the shutter actually fired, from EXIF. Photos sent hours later still
  -- land in the right place on the route.
  taken_at timestamptz,
  matched_lat double precision,
  matched_lng double precision,
  -- 'exif' for a camera's own fix, 'track' for one inferred from the timeline.
  location_source text check (location_source in ('exif', 'track')),
  -- Difference hash of the picture, so an edited re-upload can be recognised
  -- as the same shot and swapped in rather than added alongside.
  phash text,
  -- The motion half of an iPhone Live Photo: the three seconds behind the
  -- still, stored beside it and played on the page. NULL for an ordinary photo,
  -- which is nearly all of them.
  motion_path text,
  motion_ms integer,
  author_telegram_id bigint,
  author_name text,
  created_at timestamptz not null default now()
);

-- The trip's packing list: what was taken along, one row per thing. Belongs to
-- the trip rather than to a day — it is packed once, before the first day, and
-- the family page shows it beside the download centre rather than on a date.
create table if not exists pack_items (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references trips(id) on delete cascade,
  title text not null,
  -- Both optional: "spare tube" is a complete entry, and plenty of things have
  -- a link that says more than any model number would.
  model text,
  url text,
  -- Camping, Bike, Kitchen… — the traveller's own words, free text rather than
  -- a table of its own. A category has nothing to it but its name, and the set
  -- of them is whatever the list happens to use; a lookup table would add a
  -- join, a second delete path and a way for a category to outlive its things.
  category text,
  author_telegram_id bigint,
  author_name text,
  created_at timestamptz not null default now()
);

-- The half-finished packing list entry a chat is currently being asked about.
--
-- Adding something is a short conversation — name, model, link, category — and
-- Telegram brings every answer in as its own unrelated update, so the question
-- that is outstanding has to be written down somewhere. One row per chat, like
-- pending_replacements: a chat is only ever being asked one thing at a time,
-- and starting again replaces whatever was half-typed.
create table if not exists pack_sessions (
  chat_id bigint primary key references chats(chat_id) on delete cascade,
  trip_id uuid not null references trips(id) on delete cascade,
  -- What the next message in the chat will be taken to mean.
  step text not null check (step in ('title', 'model', 'url', 'category', 'edit')),
  -- The entry being built, as far as it has got.
  title text,
  model text,
  url text,
  category text,
  -- Set instead of the draft when an existing entry is being changed: which
  -- one, and which of its fields the answer belongs in.
  item_id uuid references pack_items(id) on delete cascade,
  field text check (field in ('title', 'model', 'url', 'category')),
  created_at timestamptz not null default now()
);

create table if not exists notes (
  id uuid primary key default gen_random_uuid(),
  day_id uuid not null references days(id) on delete cascade,
  text text not null,
  author_telegram_id bigint,
  author_name text,
  created_at timestamptz not null default now()
);

-- Messages left by family on the public trip page.
create table if not exists comments (
  id uuid primary key default gen_random_uuid(),
  day_id uuid not null references days(id) on delete cascade,
  author_name text not null,
  text text not null,
  created_at timestamptz not null default now()
);

-- Maps each of the bot's confirmation messages to the row it created, so that
-- replying /delete to one removes exactly that thing.
create table if not exists bot_actions (
  chat_id bigint not null,
  message_id bigint not null,
  entity_type text not null check (
    entity_type in ('note', 'media', 'track_segment', 'plan_segment', 'comment', 'pack_item')
  ),
  entity_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (chat_id, message_id)
);

create table if not exists weather_cache (
  day_id uuid primary key references days(id) on delete cascade,
  data jsonb not null,
  fetched_at timestamptz not null default now()
);

create table if not exists gpx_merge_sessions (
  chat_id bigint primary key references chats(chat_id) on delete cascade,
  name text not null,
  tracks jsonb not null default '[]',
  created_at timestamptz not null default now()
);

-- /replace picks a photo with a button and then has to wait for the next one
-- sent into the chat, which arrives as its own update with nothing tying it
-- back. One row per chat: the pick is a conversation, and a chat only has one
-- going at a time. `on delete cascade` means a photo deleted from under a
-- waiting /replace takes the wait with it rather than leaving it pointing at a
-- row that has gone.
create table if not exists pending_replacements (
  chat_id bigint primary key references chats(chat_id) on delete cascade,
  media_id uuid not null references media(id) on delete cascade,
  day_number int not null,
  requested_by bigint,
  created_at timestamptz not null default now()
);

-- The motion half of a Live Photo with no still to attach to yet: it arrived
-- before its photo, or nothing on the trip looked like it. It waits here —
-- already uploaded — until a photo claims it, and the nightly cron clears out
-- whatever never was.
--
-- Several per chat, deliberately. Keying this by chat and overwriting looked
-- reasonable until six edited photos were sent and then six videos: each one
-- would have thrown away the last, and the uploads with it.
create table if not exists pending_motions (
  id uuid primary key default gen_random_uuid(),
  chat_id bigint not null references chats(chat_id) on delete cascade,
  trip_id uuid not null references trips(id) on delete cascade,
  storage_path text not null,
  duration_ms integer,
  -- Fingerprint of the video's cover frame, so the photo that claims it has to
  -- look like the photo it is a recording of.
  cover_phash text,
  created_at timestamptz not null default now()
);
create index if not exists pending_motions_chat_idx on pending_motions(chat_id);

-- Who on the family side asked to be told about new entries. There are no
-- accounts, so a row is one browser on one trip: the endpoint is the address its
-- push service handed out, and the two keys encrypt what is sent there.
create table if not exists push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references trips(id) on delete cascade,
  endpoint text not null,
  p256dh text not null,
  auth text not null,
  locale text not null default 'en',
  -- Everything newer than this is news to this reader. Null until the first
  -- notification, when created_at stands in for it.
  last_sent_at timestamptz,
  created_at timestamptz not null default now(),
  unique (trip_id, endpoint)
);

create index if not exists track_segments_day_idx on track_segments(day_id);
create index if not exists days_trip_idx on days(trip_id);
create index if not exists pack_items_trip_idx on pack_items(trip_id, created_at);
create index if not exists media_day_idx on media(day_id);
create index if not exists notes_day_idx on notes(day_id);
create index if not exists comments_day_idx on comments(day_id);
create index if not exists trips_chat_idx on trips(chat_id);
-- /undo reads the newest action in a chat.
create index if not exists bot_actions_recent_idx on bot_actions(chat_id, created_at desc);

-- All access goes through the service-role key on the server; lock everything else out.
alter table users enable row level security;
alter table invites enable row level security;
alter table chats enable row level security;
alter table trips enable row level security;
alter table plan_segments enable row level security;
alter table days enable row level security;
alter table track_segments enable row level security;
alter table media enable row level security;
alter table notes enable row level security;
alter table comments enable row level security;
alter table bot_actions enable row level security;
alter table weather_cache enable row level security;
alter table gpx_merge_sessions enable row level security;
alter table pending_replacements enable row level security;
alter table pending_motions enable row level security;
alter table pack_items enable row level security;
alter table pack_sessions enable row level security;
alter table push_subscriptions enable row level security;

grant usage on schema public to service_role;
grant all privileges on all tables in schema public to service_role;
alter default privileges in schema public grant all on tables to service_role;

-- Storage: `photos` is read directly by the viewer page and also holds the
-- generated share cards under og/; `archives` holds /archive bundles too large
-- to send through Telegram. Both are public, because a browser fetches them.
insert into storage.buckets (id, name, public)
values ('photos', 'photos', true), ('archives', 'archives', true)
on conflict (id) do nothing;

-- `plans` holds each planned route as it was imported, at full resolution, for
-- /route to cut a rideable file out of; `tracks` does the same for a ridden day,
-- which the download centre hands back as GPX. Private: only the server reads
-- them, with the service key, and unlike a photo neither is ever put in front of
-- a visitor.
insert into storage.buckets (id, name, public)
values ('plans', 'plans', false), ('tracks', 'tracks', false)
on conflict (id) do nothing;

-- Columns added after the first release. Safe to re-run; new environments get
-- them from the create table statements above.
alter table trips add column if not exists finished_at timestamptz;
alter table trips add column if not exists reminders_enabled boolean not null default true;
alter table trips add column if not exists og_path text;
alter table trips add column if not exists og_updated_at timestamptz;
alter table trips add column if not exists archive_path text;
alter table trips add column if not exists archived_at timestamptz;
alter table invites add column if not exists expires_at timestamptz;
-- Where the untouched imported route lives in the `plans` bucket. The geojson
-- column beside it is a thinned copy sized for drawing the whole tour on a
-- page; this is the line itself, which is what a navigation device needs.
alter table plan_segments add column if not exists source_path text;
-- The same for a ridden day: where the recording as it arrived lives in the
-- `tracks` bucket. Null where the line on the row is already the whole of it,
-- which is every segment that came in under the drawing budget.
alter table track_segments add column if not exists source_path text;
-- Photos sent as files keep their EXIF, so we can record the real capture time
-- and tell an exact fix apart from one inferred off the track.
alter table media add column if not exists taken_at timestamptz;
alter table media add column if not exists location_source text;
do $$ begin
  alter table media add constraint media_location_source_check
    check (location_source in ('exif', 'track'));
exception when duplicate_object then null;
end $$;
-- Existing pins all came from timeline matching.
update media set location_source = 'track' where matched_lat is not null and location_source is null;
-- Recognises an edited re-upload as the same photograph. Filled in lazily, so
-- existing rows need no backfill here.
alter table media add column if not exists phash text;
-- The three seconds behind an iPhone Live Photo. Existing rows are stills and
-- stay stills, so there is nothing to backfill.
alter table media add column if not exists motion_path text;
alter table media add column if not exists motion_ms integer;
-- /newtrip takes an optional end date; a trip runs until /endtrip otherwise.
alter table trips alter column end_date drop not null;
alter table users add column if not exists traveler_slug text unique;
-- A packing list entry is deletable like everything else the bot creates, so
-- the record of which message made it has to be allowed to name one. Dropping
-- and re-adding is the only way to widen a check constraint in place.
-- Categories, and the questions the bot asks to fill an entry in, both came
-- after the list itself.
alter table pack_items add column if not exists category text;
alter table bot_actions drop constraint if exists bot_actions_entity_type_check;
alter table bot_actions add constraint bot_actions_entity_type_check check (
  entity_type in ('note', 'media', 'track_segment', 'plan_segment', 'comment', 'pack_item')
);
-- Redemption compares against expires_at, and NULL never compares true, so give
-- codes issued before expiry existed a deadline rather than breaking them.
update invites set expires_at = created_at + interval '7 days' where expires_at is null;

-- Redeeming a code both spends it and registers the sender, and neither half is
-- safe on its own: `invites.used_by` references `users`, so stamping the code
-- first violates the foreign key and every redemption fails, while creating the
-- user first would register whoever loses a race for the same code. One
-- function, one transaction — the block's exception handler rolls the new user
-- back if the claim finds nothing to claim.
create or replace function redeem_invite(
  p_code text,
  p_telegram_id bigint,
  p_display_name text
) returns users
language plpgsql
security definer
set search_path = public
as $$
declare
  redeemed users;
begin
  insert into users (telegram_id, display_name, is_owner)
  values (p_telegram_id, p_display_name, false)
  on conflict (telegram_id) do nothing;

  -- The expiry check rides along in the update, so a code cannot be redeemed by
  -- two people racing each other past a separate read.
  update invites
     set used_by = p_telegram_id
   where code = p_code
     and used_by is null
     and expires_at > now();
  if not found then
    raise exception using errcode = 'no_data_found';
  end if;

  select * into redeemed from users where telegram_id = p_telegram_id;
  return redeemed;
exception when no_data_found then
  return null;
end $$;

revoke all on function redeem_invite(text, bigint, text) from public, anon, authenticated;
grant execute on function redeem_invite(text, bigint, text) to service_role;
