-- Onboarding (ADR-017) and consulting requests (K-21)
create table onboarding (
  hotel_id uuid primary key references hotel(id) on delete cascade,
  stage text check (stage in ('new', 'operating')),
  answers jsonb not null default '{}',
  step text not null default 'start',
  completed_at timestamptz,
  updated_at timestamptz not null default now(),
  updated_by uuid references app_user(id)
);
create table consulting_request (
  id uuid primary key default gen_random_uuid(),
  hotel_id uuid not null references hotel(id) on delete cascade,
  topic text not null check (topic in ('feasibility', 'opening', 'budget', 'revenue', 'operations', 'other')),
  message text check (length(message) <= 2000),
  phone text check (length(phone) <= 40),
  preferred_time text check (length(preferred_time) <= 100),
  status text not null default 'new' check (status in ('new', 'contacted', 'closed')),
  created_by uuid references app_user(id),
  created_at timestamptz not null default now()
);
do $$ declare t text; begin
  foreach t in array array['onboarding', 'consulting_request'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant on %I using (hotel_id = any (app_hotel_ids()))', t);
  end loop;
end $$;
grant select, insert, update, delete on onboarding, consulting_request to gina_app;
