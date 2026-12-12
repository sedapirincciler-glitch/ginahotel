-- Competitor prices from a licensed provider (ADR-023, K-49): source 'provider', when each price was seen, a shop log,
-- and how often to shop. A competitor price older than 72 hours is not used by the recommendations (RV-09).
alter table competitor_rate drop constraint competitor_rate_source_check;
alter table competitor_rate add constraint competitor_rate_source_check check (source in ('manual', 'csv', 'provider'));
alter table competitor add column external_id text check (length(external_id) <= 120);
alter table revenue_setting add column shop_every_hours int check (shop_every_hours in (3, 6, 12, 24));   -- null: no scheduled shop
create table competitor_shop (
  id bigserial primary key,
  hotel_id uuid not null references hotel(id) on delete cascade,
  connection_id uuid,
  trigger text not null check (trigger in ('manual', 'schedule')),
  started_at timestamptz not null default now(),
  rates int not null default 0,
  changed int not null default 0,          -- prices that moved by RV-10's threshold or more
  error text,
  user_id uuid references app_user(id)
);
create index competitor_shop_hotel on competitor_shop (hotel_id, started_at desc);
alter table competitor_shop enable row level security;
create policy tenant on competitor_shop using (hotel_id = any (app_hotel_ids()));
grant select, insert, update, delete on competitor_shop to gina_app;
grant usage, select on all sequences in schema public to gina_app;
