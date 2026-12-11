-- 001 · Foundation: application role, tenancy helper, account, hotel, users and access.
-- Decisions: docs/adr/006 (auth, roles, tenancy).
--
-- Tenancy (two layers):
--   1. The API checks membership on every request (not a member → 404, role too weak → 403).
--   2. The database: every transaction runs as `gina_app` with `app.hotel_ids` set (see src/db.ts).
--      Table owners and superusers bypass RLS; gina_app cannot.
--   Hotel data tables carry hotel_id and a policy `hotel_id = any (app_hotel_ids())`.
--   Child tables reference their parent with (parent_id, hotel_id) so a row can never point at another hotel's row.

create extension if not exists pgcrypto;

do $$ begin create role gina_app nologin; exception when duplicate_object then null; end $$;
grant usage on schema public to gina_app;
alter default privileges in schema public grant select, insert, update, delete on tables to gina_app;
alter default privileges in schema public grant usage, select on sequences to gina_app;
do $$ begin execute format('grant gina_app to %I', current_user); exception when others then null; end $$;

-- Hotels the current transaction may see. Empty when not set: nothing is visible.
create function app_hotel_ids() returns uuid[] language sql stable as $$
  select coalesce(nullif(current_setting('app.hotel_ids', true), ''), '{}')::uuid[]
$$;

create table account (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now()
);

create table hotel (
  id uuid primary key default gen_random_uuid(),
  account_id uuid references account(id),
  name text not null check (length(name) > 0),
  room_count int not null check (room_count > 0),
  reporting_currency text not null check (reporting_currency in ('EUR', 'TRY')),   -- PB-01
  time_zone text not null default 'Europe/Istanbul',
  vat_rate numeric(6,4),                       -- tax base to be confirmed with the accountant (architecture K3)
  accommodation_tax_rate numeric(6,4),
  -- Where reservations live: our PMS, or an external PMS (mirror, read-only). With an external PMS we never push to channels.
  booking_source text not null default 'gina_pms' check (booking_source in ('gina_pms', 'external_pms')),
  created_at timestamptz not null default now()
);
alter table hotel enable row level security;
create policy tenant on hotel using (id = any (app_hotel_ids()));

-- People. Not hotel data: access to hotels comes through membership. Read only by the auth module, outside tenant transactions.
create table app_user (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  name text not null,
  password_hash text,                          -- scrypt; null until the invitation is accepted
  is_platform_admin boolean not null default false,   -- GinaHotel team: creates hotels, adds members, resets 2FA
  status text not null default 'active' check (status in ('active', 'disabled')),
  totp_secret_encrypted text,                  -- AES-256-GCM (src/integration/encryption.ts)
  totp_enabled boolean not null default false,
  totp_last_step bigint,                       -- the same code cannot be used twice
  failed_attempts int not null default 0,
  locked_until timestamptz,
  last_login_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index app_user_email on app_user (lower(email));

create table membership (
  user_id uuid not null references app_user(id) on delete cascade,
  hotel_id uuid not null references hotel(id) on delete cascade,
  role text not null check (role in ('owner', 'staff', 'consultant')),
  added_by uuid references app_user(id),
  created_at timestamptz not null default now(),
  primary key (user_id, hotel_id)
);
alter table membership enable row level security;
create policy tenant on membership using (hotel_id = any (app_hotel_ids()));

-- Only the SHA-256 hash of a token is stored. Deleted on logout, password change and 2FA reset.
create table user_session (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references app_user(id) on delete cascade,
  token_hash text not null unique,
  stage text not null check (stage in ('mfa_pending', 'mfa_setup', 'full')),
  expires_at timestamptz not null,
  ip text,
  created_at timestamptz not null default now(),
  last_used_at timestamptz not null default now()
);
create index user_session_user on user_session (user_id);

create table recovery_code (
  user_id uuid not null references app_user(id) on delete cascade,
  code_hash text not null,
  used_at timestamptz,
  primary key (user_id, code_hash)
);

create table invitation (
  token_hash text primary key,
  user_id uuid not null references app_user(id) on delete cascade,
  expires_at timestamptz not null,
  used_at timestamptz
);
