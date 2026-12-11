-- Tasks and housekeeping (ADR-015)
alter table room add column hk_status text not null default 'clean' check (hk_status in ('dirty', 'cleaning', 'clean', 'inspected'));
alter table room add column hk_updated_at timestamptz;
alter table room add column dnd boolean not null default false;

alter table hotel add column hk_stayover_days int check (hk_stayover_days between 1 and 14);       -- null = no stay-over cleaning
alter table hotel add column hk_request_minutes int not null default 60 check (hk_request_minutes between 5 and 1440);
alter table hotel add column pin_requires_clean boolean not null default true;                      -- K-26 (proposal)

create table task (
  id uuid primary key default gen_random_uuid(),
  hotel_id uuid not null references hotel(id),
  room_id uuid,
  reservation_id uuid references reservation(id),
  kind text not null check (kind in ('checkout_clean', 'stayover_clean', 'touch_up', 'inspection', 'maintenance', 'guest_request', 'other')),
  title text not null check (length(title) between 1 and 200),
  note text check (length(note) <= 2000),
  priority text not null default 'normal' check (priority in ('normal', 'high', 'urgent')),
  status text not null default 'open' check (status in ('open', 'in_progress', 'done', 'cancelled')),
  source text not null default 'staff' check (source in ('auto', 'staff', 'guest')),
  assigned_to uuid references app_user(id),
  for_date date,
  due_at timestamptz,
  created_by uuid references app_user(id),
  created_at timestamptz not null default now(),
  started_at timestamptz,
  done_at timestamptz,
  done_by uuid references app_user(id),
  foreign key (room_id, hotel_id) references room (id, hotel_id)
);
-- automatic tasks are made once per room, kind and day
create unique index task_auto_once on task (hotel_id, room_id, kind, for_date) where source = 'auto' and status <> 'cancelled';
create index on task (hotel_id, status, due_at);
create index on task (hotel_id, room_id, created_at);

create table task_event (
  id bigserial primary key,
  hotel_id uuid not null references hotel(id),
  task_id uuid not null references task(id),
  kind text not null,
  user_id uuid references app_user(id),
  data jsonb not null default '{}',
  at timestamptz not null default now()
);
create index on task_event (task_id, at);

-- rooms set by hand (T-04)
create table room_status_event (
  id bigserial primary key,
  hotel_id uuid not null references hotel(id),
  room_id uuid not null,
  from_status text,
  to_status text,
  dnd boolean,
  user_id uuid references app_user(id),
  at timestamptz not null default now()
);

do $$ declare t text; begin
  foreach t in array array['task', 'task_event', 'room_status_event'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant on %I using (hotel_id = any (app_hotel_ids()))', t);
  end loop;
end $$;
grant select, insert, update, delete on task, task_event, room_status_event to gina_app;
grant usage, select on all sequences in schema public to gina_app;

-- the tasks module is available now: new hotels start with it (K-32), existing hotels get it
create or replace function hotel_default_modules() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into hotel_module (hotel_id, module) select new.id, m from unnest(array['budget','pms','distribution','self_checkin','tasks']) m;
  return new;
end $$;
insert into hotel_module (hotel_id, module) select id, 'tasks' from hotel on conflict do nothing;
