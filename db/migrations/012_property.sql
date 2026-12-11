-- Property profile "Tesisim" (ADR-016): entered once, used by the website, booking engine, guest messages, AI chat
create table property_profile (
  hotel_id uuid primary key references hotel(id) on delete cascade,
  description jsonb not null default '{}',          -- {tr, en}
  address text, city text, latitude numeric(9,6), longitude numeric(9,6),
  phone text, email text, website text,
  directions jsonb not null default '{}',           -- {tr, en}
  check_in_from time not null default '14:00',
  check_out_until time not null default '11:00',
  breakfast_from time, breakfast_until time,
  quiet_from time, quiet_until time,
  children_allowed boolean not null default true, child_min_age int check (child_min_age between 0 and 17),
  pets_allowed boolean not null default false,
  smoking_allowed boolean not null default false,
  events_allowed boolean not null default false,
  extra_rules jsonb not null default '{}',          -- {tr, en}
  amenities text[] not null default '{}',
  wifi_name text,
  wifi_password_encrypted text,                     -- shown to guests only after the door code (P-04)
  house_manual jsonb not null default '{}',         -- {tr, en}
  cancellation_policy jsonb not null default '{}',  -- {tr, en}; the rules themselves are K-08
  updated_at timestamptz not null default now(),
  updated_by uuid references app_user(id)
);
alter table room_type add column size_m2 int check (size_m2 between 5 and 1000);
alter table room_type add column beds text check (length(beds) <= 100);
alter table room_type add column view text check (length(view) <= 100);
alter table room_type add column amenities text[] not null default '{}';
alter table room_type add column description jsonb not null default '{}';

alter table property_profile enable row level security;
create policy tenant on property_profile using (hotel_id = any (app_hotel_ids()));
grant select, insert, update, delete on property_profile to gina_app;
