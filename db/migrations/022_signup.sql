-- Self sign-up (ADR-026): app.ginahotel.com/#signup → email code → 2FA → setup wizard.
-- A sign-up waits here until its email code is entered; the user, hotel and owner membership are created only then.

create table signup_request (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,            -- sha256 of the token the browser holds
  code_hash text not null,                    -- sha256 of token + 6-digit code (the code travels by email)
  email text not null,
  name text not null,
  password_hash text not null,                -- scrypt, as app_user
  hotel_name text not null,
  room_count int not null check (room_count between 1 and 500),
  reporting_currency text not null check (reporting_currency in ('EUR', 'TRY')),
  locale text not null default 'tr' check (locale in ('tr', 'en')),
  attempts int not null default 0,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  ip text,
  created_at timestamptz not null default now()
);
create index signup_request_email on signup_request (lower(email), created_at);

-- Trial end for hotels that signed up themselves (null: opened by the GinaHotel team, K-20)
alter table hotel add column trial_ends_at timestamptz;
