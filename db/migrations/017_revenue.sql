-- Revenue v1 (ADR-021, ADR-004 MVP scope): direction-only recommendations with owner approval, competitor prices (manual/CSV),
-- price floor and ceiling per rate plan.
create table rate_recommendation (
  id uuid primary key default gen_random_uuid(),
  hotel_id uuid not null references hotel(id) on delete cascade,
  rate_plan_id uuid not null,
  room_type_id uuid not null,
  day date not null,
  current_price numeric(18, 2),
  direction text not null check (direction in ('increase', 'decrease')),     -- 'keep' is never stored (RV-03)
  recommended_price numeric(18, 2),                                         -- null for the rule-based provider (ADR-004)
  confidence numeric(4, 3) not null check (confidence between 0 and 1),
  reasons text[] not null,                                                  -- reason codes, RB-01..RB-05
  inputs jsonb not null,                                                    -- what the rule saw (NFR-07)
  provider text not null, provider_version text not null,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'rejected', 'expired')),
  applied_price numeric(18, 2),
  decided_by uuid references app_user(id), decided_at timestamptz, decision_note text check (length(decision_note) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (rate_plan_id, hotel_id) references rate_plan (id, hotel_id) on delete cascade
);
create unique index rate_recommendation_pending on rate_recommendation (rate_plan_id, day) where status = 'pending';
create index rate_recommendation_hotel on rate_recommendation (hotel_id, status, day);

create table competitor (
  id uuid primary key default gen_random_uuid(),
  hotel_id uuid not null references hotel(id) on delete cascade,
  name text not null check (length(name) between 1 and 80),
  note text check (length(note) <= 200),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (id, hotel_id)
);
create unique index competitor_name on competitor (hotel_id, lower(name));   -- "Taş Ev" and "taş ev" are the same hotel
create table competitor_rate (
  hotel_id uuid not null,
  competitor_id uuid not null,
  day date not null,
  price numeric(18, 2) not null check (price > 0),                         -- what the competitor shows for one night, tax included as on the OTA
  currency text not null check (currency in ('EUR', 'TRY')),
  source text not null check (source in ('manual', 'csv')),
  entered_by uuid references app_user(id),
  entered_at timestamptz not null default now(),
  primary key (competitor_id, day),
  foreign key (competitor_id, hotel_id) references competitor (id, hotel_id) on delete cascade
);
alter table rate_plan add column price_floor numeric(18, 2) check (price_floor >= 0);
alter table rate_plan add column price_ceiling numeric(18, 2) check (price_ceiling >= 0);
alter table rate_plan add constraint rate_plan_floor_ceiling check (price_floor is null or price_ceiling is null or price_floor <= price_ceiling);

do $$ declare t text; begin
  foreach t in array array['rate_recommendation', 'competitor', 'competitor_rate'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant on %I using (hotel_id = any (app_hotel_ids()))', t);
  end loop;
end $$;
grant select, insert, update, delete on rate_recommendation, competitor, competitor_rate to gina_app;
