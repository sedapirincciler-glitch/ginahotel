-- Hotel website and embedded booking engine (ADR-019)
create table website (
  hotel_id uuid primary key references hotel(id) on delete cascade,
  slug text not null unique check (slug ~ '^[a-z0-9]([a-z0-9-]{1,38}[a-z0-9])$'),
  published boolean not null default false,
  theme text not null default 'stone' check (theme in ('stone', 'sea', 'olive')),
  headline jsonb not null default '{}',               -- {tr, en}
  allowed_domains text[] not null default '{}',       -- sites that may embed the booking engine (W-04)
  updated_at timestamptz not null default now(),
  updated_by uuid references app_user(id)
);
alter table website enable row level security;
create policy tenant on website using (hotel_id = any (app_hotel_ids()));
grant select, insert, update, delete on website to gina_app;
-- W-01: slugs are unique across hotels; a hotel cannot read other hotels' rows, so this answers only "taken or not"
create function website_slug_taken(p_slug text) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from website where slug = p_slug)
$$;
grant execute on function website_slug_taken(text) to gina_app;
