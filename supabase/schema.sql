-- Can Buddy 2 cloud backup. Paste into Supabase → SQL Editor → Run (once).
-- Only signed-in users (accounts you create under Authentication → Users) can read or write.

create table if not exists houses (
  id text primary key, num text, street text, lat double precision, lon double precision,
  x double precision, y double precision, custom boolean default false,
  zone_id text, sector_id text, text_customer boolean default false,
  reset_at timestamptz, dnr_cleared_at timestamptz, return_date date, return_set_at timestamptz,
  hidden boolean default false, deleted boolean default false, last_text_at timestamptz, text_count integer default 0,
  updated_at timestamptz not null, synced_at timestamptz not null default now()
);

create table if not exists visits (
  id uuid primary key, house_id text not null, address text, at timestamptz not null,
  outcome text not null check (outcome in ('no_answer','gave','come_back','no_thanks','dnr','flyer')),
  answered boolean not null default false, bags numeric, return_date date, flyer boolean default false,
  deleted boolean default false, updated_at timestamptz not null, synced_at timestamptz not null default now()
);

create table if not exists notes (
  id uuid primary key, house_id text not null, text text, level smallint default 0, created_at timestamptz,
  deleted boolean default false, updated_at timestamptz not null, synced_at timestamptz not null default now()
);

create table if not exists areas (
  id uuid primary key, kind text check (kind in ('zone','sector')), name text, color text,
  x1 double precision, y1 double precision, x2 double precision, y2 double precision,
  deleted boolean default false, updated_at timestamptz not null, synced_at timestamptz not null default now()
);

create table if not exists sessions (
  id uuid primary key, started_at timestamptz not null, ended_at timestamptz, paused_ms bigint default 0, paused_at timestamptz,
  steps integer, deleted boolean default false, updated_at timestamptz not null, synced_at timestamptz not null default now()
);

create table if not exists cashins (
  id uuid primary key, day date not null, since date, amount numeric not null default 0, kept numeric, cans integer, note text,
  deleted boolean default false, updated_at timestamptz not null, synced_at timestamptz not null default now()
);
alter table sessions add column if not exists steps integer;
alter table houses add column if not exists last_text_at timestamptz;
alter table houses add column if not exists text_count integer default 0;
alter table houses add column if not exists is_home boolean default false;
alter table cashins add column if not exists kept numeric;

create index if not exists visits_house on visits (house_id);
create index if not exists visits_synced on visits (synced_at);
create index if not exists notes_synced on notes (synced_at);
create index if not exists houses_synced on houses (synced_at);
create index if not exists areas_synced on areas (synced_at);
create index if not exists sessions_synced on sessions (synced_at);
create index if not exists cashins_synced on cashins (synced_at);

-- Newest edit wins: ignore an upload that is older than what the cloud already has.
create or replace function canbuddy_stamp() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and new.updated_at < old.updated_at then return null; end if;
  new.synced_at := clock_timestamp();
  return new;
end $$;

do $$ declare t text; begin
  foreach t in array array['houses','visits','notes','areas','sessions','cashins'] loop
    execute format('drop trigger if exists stamp on %I', t);
    execute format('create trigger stamp before insert or update on %I for each row execute function canbuddy_stamp()', t);
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists signed_in on %I', t);
    execute format('create policy signed_in on %I for all to authenticated using (true) with check (true)', t);
  end loop;
end $$;

-- Handy view for the laptop: every visit with its address.
create or replace view visit_log with (security_invoker = on) as
  select v.at at time zone 'America/Los_Angeles' as local_time, v.address, v.outcome, v.answered, v.bags,
         v.return_date, v.flyer, v.house_id
  from visits v where not v.deleted order by v.at desc;

-- Error reports from the app (uploaded with each sync). Read them in Table Editor -> client_errors.
create table if not exists client_errors (
  id uuid primary key default gen_random_uuid(), at timestamptz, message text, stack text, page text, ua text, version text,
  created_at timestamptz not null default now()
);
alter table client_errors enable row level security;
drop policy if exists signed_in_insert on client_errors;
create policy signed_in_insert on client_errors for insert to authenticated with check (true);
drop policy if exists signed_in_read on client_errors;
create policy signed_in_read on client_errors for select to authenticated using (true);

-- flyer drops are saved as their own dated records (outcome 'flyer'); older databases need the wider check:
alter table visits drop constraint if exists visits_outcome_check;
alter table visits add constraint visits_outcome_check check (outcome in ('no_answer','gave','come_back','no_thanks','dnr','flyer'));
