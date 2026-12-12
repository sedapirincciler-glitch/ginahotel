-- Finance core (ADR-020): actual expenses and other revenue (BUD-04), alert thresholds (UYR-K1)
create table actual_line (
  hotel_id uuid not null references hotel(id) on delete cascade,
  year int not null check (year between 2000 and 2100),
  month int not null check (month between 1 and 12),
  code text not null check (code ~ '^(G(0[1-9]|1[0-2])|R03|X:.{1,60})$'),   -- standard expense codes, other revenue, or a custom category
  name text not null check (length(name) between 1 and 80),
  amount numeric(18, 2) not null check (amount >= 0),
  currency text not null check (currency in ('EUR', 'TRY')),
  fx_rate numeric(18, 6) check (fx_rate > 0),                              -- 1 EUR = ? TRY, as in the budget (PB-03, F-03)
  source text not null default 'form' check (source in ('form', 'excel')),
  entered_by uuid references app_user(id),
  entered_at timestamptz not null default now(),
  primary key (hotel_id, year, month, code)
);
create table actual_month (
  hotel_id uuid not null references hotel(id) on delete cascade,
  year int not null, month int not null check (month between 1 and 12),
  complete boolean not null default false,                                 -- F-04: "all of this month's expenses are in"
  completed_at timestamptz, completed_by uuid references app_user(id),
  primary key (hotel_id, year, month)
);
create table alert_threshold (
  hotel_id uuid not null references hotel(id) on delete cascade,
  rule text not null check (rule ~ '^UYR-0[1-8]$'),
  key text not null check (key ~ '^[a-z_]{2,30}$'),
  value numeric not null,
  updated_by uuid references app_user(id),
  updated_at timestamptz not null default now(),
  primary key (hotel_id, rule, key)
);
create table alert_threshold_event (
  id bigserial primary key,
  hotel_id uuid not null references hotel(id) on delete cascade,
  rule text not null, key text not null, old_value numeric, new_value numeric not null,
  user_id uuid references app_user(id), at timestamptz not null default now()
);
create table weekly_report (
  hotel_id uuid not null references hotel(id) on delete cascade,
  week_start date not null,
  sent_at timestamptz not null default now(),
  primary key (hotel_id, week_start)
);
do $$ declare t text; begin
  foreach t in array array['actual_line', 'actual_month', 'alert_threshold', 'alert_threshold_event', 'weekly_report'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant on %I using (hotel_id = any (app_hotel_ids()))', t);
  end loop;
end $$;
grant select, insert, update, delete on actual_line, actual_month, alert_threshold, alert_threshold_event, weekly_report to gina_app;
grant usage, select on all sequences in schema public to gina_app;
-- UYR-08: when a day's price last changed
alter table daily_rate add column price_changed_at timestamptz not null default now();
