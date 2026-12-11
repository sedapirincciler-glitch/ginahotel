-- Calendar moves (ADR-018): lock a stay to its room, remember upgrades
alter table reservation_room add column locked boolean not null default false;
alter table reservation_room add column upgraded_from_room_type_id uuid;
create table stay_change (
  id bigserial primary key,
  hotel_id uuid not null references hotel(id),
  reservation_id uuid not null,
  kind text not null check (kind in ('move', 'dates', 'upgrade', 'lock', 'unlock')),
  before jsonb not null default '{}',
  after jsonb not null default '{}',
  user_id uuid references app_user(id),
  at timestamptz not null default now()
);
create index on stay_change (reservation_id, at);
alter table stay_change enable row level security;
create policy tenant on stay_change using (hotel_id = any (app_hotel_ids()));
grant select, insert, update, delete on stay_change to gina_app;
grant usage, select on all sequences in schema public to gina_app;
