-- Rule-based automatic pricing (ADR-022): off by default; the owner sets steps, guards and exclusions.
create table revenue_setting (
  hotel_id uuid primary key references hotel(id) on delete cascade,
  auto_apply boolean not null default false,
  step_up_pct numeric(5, 2) not null default 5 check (step_up_pct > 0 and step_up_pct <= 30),
  step_down_pct numeric(5, 2) not null default 5 check (step_down_pct > 0 and step_down_pct <= 30),
  min_change numeric(18, 2) not null default 2 check (min_change >= 0),          -- smaller moves are not sent
  min_confidence numeric(4, 3) not null default 0.65 check (min_confidence between 0.5 and 0.9),
  skip_days int not null default 1 check (skip_days between 0 and 30),         -- the next N days are never changed automatically
  updated_by uuid references app_user(id),
  updated_at timestamptz not null default now()
);
create table revenue_setting_event (
  id bigserial primary key,
  hotel_id uuid not null references hotel(id) on delete cascade,
  key text not null, old_value text, new_value text,
  user_id uuid references app_user(id), at timestamptz not null default now()
);
create table auto_exclusion (                                               -- dates the automatic mode never touches
  id uuid primary key default gen_random_uuid(),
  hotel_id uuid not null references hotel(id) on delete cascade,
  start_date date not null, end_date date not null check (end_date >= start_date),
  note text check (length(note) <= 120),
  created_by uuid references app_user(id), created_at timestamptz not null default now()
);
create table rate_lock (                                                    -- a price the automatic mode must not change
  hotel_id uuid not null,
  rate_plan_id uuid not null,
  day date not null,
  locked_by uuid references app_user(id), locked_at timestamptz not null default now(),
  primary key (rate_plan_id, day),
  foreign key (rate_plan_id, hotel_id) references rate_plan (id, hotel_id) on delete cascade
);
alter table rate_recommendation add column auto boolean not null default false;   -- applied by the automatic mode
alter table rate_recommendation add column undone_at timestamptz;
alter table rate_recommendation add column undone_by uuid references app_user(id);

do $$ declare t text; begin
  foreach t in array array['revenue_setting', 'revenue_setting_event', 'auto_exclusion', 'rate_lock'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant on %I using (hotel_id = any (app_hotel_ids()))', t);
  end loop;
end $$;
grant select, insert, update, delete on revenue_setting, revenue_setting_event, auto_exclusion, rate_lock to gina_app;
grant usage, select on all sequences in schema public to gina_app;
