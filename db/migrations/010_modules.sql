-- Modules (ADR-014): which modules a hotel uses, and who turned them on or off
create table hotel_module (
  hotel_id uuid not null references hotel(id) on delete cascade,
  module text not null check (module ~ '^[a-z_]{2,40}$'),
  enabled_at timestamptz not null default now(),
  enabled_by uuid references app_user(id),
  primary key (hotel_id, module)
);
create table module_event (
  id bigserial primary key,
  hotel_id uuid not null references hotel(id) on delete cascade,
  module text not null,
  enabled boolean not null,
  user_id uuid references app_user(id),
  at timestamptz not null default now()
);
create index on module_event (hotel_id, at);

-- M-02: a new hotel starts with the modules available today; onboarding turns off what it does not take
create function hotel_default_modules() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into hotel_module (hotel_id, module) select new.id, m from unnest(array['budget','pms','distribution','self_checkin']) m;
  return new;
end $$;
create trigger hotel_default_modules after insert on hotel for each row execute function hotel_default_modules();
insert into hotel_module (hotel_id, module) select h.id, m from hotel h, unnest(array['budget','pms','distribution','self_checkin']) m on conflict do nothing;

do $$ declare t text; begin
  foreach t in array array['hotel_module','module_event'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant on %I using (hotel_id = any (app_hotel_ids()))', t);
  end loop;
end $$;
grant select, insert, update, delete on hotel_module, module_event to gina_app;
grant usage, select on all sequences in schema public to gina_app;
