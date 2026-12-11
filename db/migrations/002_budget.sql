-- 002 · Budget core. Spec §A4.7 (VER-01..04), architecture §4.2.

create table budget (
  id uuid primary key default gen_random_uuid(),
  hotel_id uuid not null references hotel(id),
  year int not null check (year between 2000 and 2100),
  created_at timestamptz not null default now(),
  unique (hotel_id, year),                     -- VER-01: one budget per hotel and year
  unique (id, hotel_id)
);

create table budget_version (
  id uuid primary key default gen_random_uuid(),
  budget_id uuid not null,
  hotel_id uuid not null references hotel(id),
  number int not null check (number >= 1),
  status text not null check (status in ('draft', 'approved', 'archived')),   -- VER-02
  key_version int not null,
  reporting_currency text not null check (reporting_currency in ('EUR', 'TRY')),
  input jsonb not null,                        -- API request body
  result jsonb not null,                       -- calculation result (explainability)
  warnings jsonb not null default '[]',
  created_by_name text,
  created_by_user_id uuid references app_user(id),
  revision_reason text,                        -- VER-03
  revision_requested_by text,
  approved_by_name text,
  approved_by_user_id uuid references app_user(id),
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (budget_id, number),
  unique (id, hotel_id),
  foreign key (budget_id, hotel_id) references budget (id, hotel_id),
  check ((status = 'approved') = (approved_at is not null) or status = 'archived')
);
-- At most one active (draft or approved) version per budget
create unique index budget_version_single_active on budget_version (budget_id) where status in ('draft', 'approved');

-- Long format, same as the budget Excel "Aktarım" sheet; keys in src/modules/budget/keys.ts
create table budget_line (
  version_id uuid not null,
  hotel_id uuid not null references hotel(id),
  month int not null check (month between 1 and 12),
  line_code text not null,
  line_name text not null,
  line_type text not null,
  amount numeric(18, 4),
  currency text,
  target_occupancy numeric(9, 6),              -- R01 only
  target_adr numeric(18, 4),                   -- R01 only
  primary key (version_id, line_code, month),
  foreign key (version_id, hotel_id) references budget_version (id, hotel_id) on delete cascade
);

do $$
declare t text;
begin
  foreach t in array array['budget', 'budget_version', 'budget_line'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant on %I using (hotel_id = any (app_hotel_ids()))', t);
  end loop;
end $$;
