-- 004 · Light PMS core, shared channel manager layer, our own booking engine. ADR-002.

create table room_type (
  id uuid primary key default gen_random_uuid(),
  hotel_id uuid not null references hotel(id),
  code text not null,
  name text not null,
  adult_capacity int not null default 2 check (adult_capacity > 0),
  child_capacity int not null default 0 check (child_capacity >= 0),
  active boolean not null default true,
  unique (hotel_id, code),
  unique (id, hotel_id)
);

create table room (
  id uuid primary key default gen_random_uuid(),
  hotel_id uuid not null references hotel(id),
  room_type_id uuid not null,
  number text not null,
  active boolean not null default true,
  unique (hotel_id, number),
  unique (id, hotel_id),
  foreign key (room_type_id, hotel_id) references room_type (id, hotel_id)
);

-- Closed / maintenance period. end_date is exclusive (last closed night = end_date - 1).
create table room_closure (
  id uuid primary key default gen_random_uuid(),
  hotel_id uuid not null references hotel(id),
  room_id uuid not null,
  start_date date not null,
  end_date date not null check (end_date > start_date),
  reason text,
  foreign key (room_id, hotel_id) references room (id, hotel_id)
);

create table rate_plan (
  id uuid primary key default gen_random_uuid(),
  hotel_id uuid not null references hotel(id),
  room_type_id uuid not null,
  code text not null,
  name text not null,
  currency text not null check (currency in ('EUR', 'TRY')),
  refundable boolean not null default true,
  prepayment_ratio numeric(5,4) not null default 0 check (prepayment_ratio between 0 and 1),
  active boolean not null default true,
  unique (hotel_id, code),
  unique (id, hotel_id),
  foreign key (room_type_id, hotel_id) references room_type (id, hotel_id)
);

-- Price and restrictions per day (tax excluded; the adapter converts when sending to a channel)
create table daily_rate (
  hotel_id uuid not null references hotel(id),
  rate_plan_id uuid not null,
  day date not null,
  price numeric(18,2) check (price >= 0),
  min_stay int check (min_stay >= 1),
  max_stay int check (max_stay >= 1),
  closed_to_arrival boolean not null default false,
  closed_to_departure boolean not null default false,
  stop_sell boolean not null default false,
  primary key (rate_plan_id, day),
  foreign key (rate_plan_id, hotel_id) references rate_plan (id, hotel_id)
);

-- Internal room type / rate plan ↔ id at the channel manager
create table channel_mapping (
  connection_id uuid not null,
  hotel_id uuid not null references hotel(id),
  kind text not null check (kind in ('room_type', 'rate_plan')),
  internal_id uuid not null,
  external_id text not null,
  primary key (connection_id, kind, internal_id),
  unique (connection_id, kind, external_id),
  foreign key (connection_id, hotel_id) references integration_connection (id, hotel_id) on delete cascade
);

create table reservation (
  id uuid primary key default gen_random_uuid(),
  hotel_id uuid not null references hotel(id),
  source text not null check (source in ('channel_manager', 'booking_engine', 'manual', 'external_pms')),
  connection_id uuid,
  external_id text,
  external_version bigint,               -- channel manager revision; older events are ignored
  channel text not null,                 -- 'booking.com', 'expedia', 'airbnb', 'direct', ...
  status text not null check (status in ('hold', 'confirmed', 'cancelled', 'no_show', 'expired')),
  hold_expires_at timestamptz,           -- booking engine only, waiting for payment
  check_in date not null,
  check_out date not null check (check_out > check_in),
  currency text not null,
  total numeric(18,2) not null,
  tax_included boolean,                  -- null when the source did not say
  commission numeric(18,2),
  guest_name text,                       -- personal data; field-level encryption arrives with check-in
  guest_email text,
  guest_phone text,
  payment_status text not null default 'unknown' check (payment_status in ('unknown', 'ota_collected', 'hotel_to_collect', 'pre_authorized', 'paid', 'refunded')),
  payment_ref text,                      -- payment provider token; card data is NEVER stored
  unmapped boolean not null default false,
  overbooked boolean not null default false,
  booked_at timestamptz not null default now(),   -- pace, OTB
  cancelled_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (connection_id, external_id),
  unique (id, hotel_id),
  foreign key (connection_id, hotel_id) references integration_connection (id, hotel_id)
);
create index reservation_dates on reservation (hotel_id, check_in, check_out);

create table reservation_room (
  id uuid primary key default gen_random_uuid(),
  reservation_id uuid not null,
  hotel_id uuid not null references hotel(id),
  room_type_id uuid,                     -- null = unmapped
  rate_plan_id uuid,
  room_id uuid,                          -- room assignment (calendar)
  external_room_type text,
  external_rate_plan text,
  adults int not null default 1,
  children int not null default 0,
  unique (id, hotel_id),
  foreign key (reservation_id, hotel_id) references reservation (id, hotel_id) on delete cascade,
  foreign key (room_type_id, hotel_id) references room_type (id, hotel_id),
  foreign key (rate_plan_id, hotel_id) references rate_plan (id, hotel_id),
  foreign key (room_id, hotel_id) references room (id, hotel_id)
);

-- Architecture §4.4: one row per stay night; deleted and rebuilt on change
create table night_revenue (
  id bigserial primary key,
  hotel_id uuid not null references hotel(id),
  reservation_room_id uuid not null,
  night date not null,
  gross_amount numeric(18,2) not null,
  currency text not null,
  net_amount numeric(18,2),              -- tax excluded; null when no tax rule
  split_method text not null check (split_method in ('source_nightly', 'equal_split')),
  counts boolean not null default true,  -- false for cancelled / no-show (never deleted)
  foreign key (reservation_room_id, hotel_id) references reservation_room (id, hotel_id) on delete cascade
);
create index night_revenue_night on night_revenue (hotel_id, night);

-- "Dirty" days. Values are computed at send time so several changes collapse into one push.
create table channel_outbox (
  connection_id uuid not null,
  hotel_id uuid not null references hotel(id),
  room_type_id uuid not null,
  rate_plan_id uuid not null default '00000000-0000-0000-0000-000000000000',  -- zero = availability only
  day date not null,
  marked_at timestamptz not null default now(),
  attempts int not null default 0,
  last_error text,
  primary key (connection_id, room_type_id, rate_plan_id, day),
  foreign key (connection_id, hotel_id) references integration_connection (id, hotel_id) on delete cascade,
  foreign key (room_type_id, hotel_id) references room_type (id, hotel_id)
);

create table alert (
  id bigserial primary key,
  hotel_id uuid not null references hotel(id),
  rule_code text not null,
  priority text not null check (priority in ('high', 'medium', 'low')),
  dedupe_key text not null unique,
  status text not null default 'open' check (status in ('open', 'closed')),
  message text not null,
  reason jsonb not null default '{}',
  created_at timestamptz not null default now()
);

-- Room type × day: sellable rooms − closed rooms − occupied rooms (confirmed + unexpired holds)
create function available_rooms(p_room_type uuid, p_day date) returns int language sql stable as $$
  select
    (select count(*) from room r where r.room_type_id = p_room_type and r.active
       and not exists (select 1 from room_closure c where c.room_id = r.id and p_day >= c.start_date and p_day < c.end_date))::int
  - (select count(*) from reservation_room rr join reservation res on res.id = rr.reservation_id
       where rr.room_type_id = p_room_type and p_day >= res.check_in and p_day < res.check_out
         and (res.status = 'confirmed' or (res.status = 'hold' and res.hold_expires_at > now())))::int
$$;

do $$
declare t text;
begin
  foreach t in array array['room_type', 'room', 'room_closure', 'rate_plan', 'daily_rate', 'channel_mapping',
                           'reservation', 'reservation_room', 'night_revenue', 'channel_outbox', 'alert'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant on %I using (hotel_id = any (app_hotel_ids()))', t);
  end loop;
end $$;

-- Tables created before the default privileges above existed in this database
grant select, insert, update, delete on all tables in schema public to gina_app;
grant usage, select on all sequences in schema public to gina_app;
