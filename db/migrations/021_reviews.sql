-- Review analysis (ADR-025): reviews from any source, topics and sentiment, reply drafts that a person sends.
create table review (
  id uuid primary key default gen_random_uuid(),
  hotel_id uuid not null references hotel(id) on delete cascade,
  source text not null check (source in ('booking', 'google', 'tripadvisor', 'airbnb', 'expedia', 'direct', 'other')),
  external_id text check (length(external_id) <= 120),
  author text check (length(author) <= 60),                       -- first name and initial only (KVKK: as little as needed)
  rating numeric(4, 2) check (rating between 0 and 10),           -- normalised to 0–10
  rating_raw numeric(5, 2), scale int check (scale in (5, 10)),
  title text check (length(title) <= 200),
  text text not null check (length(text) between 1 and 5000),
  language text not null default 'tr' check (language ~ '^[a-z]{2}$'),
  posted_on date not null,
  sentiment numeric(4, 3) check (sentiment between -1 and 1),
  topics jsonb not null default '[]',                             -- [{ topic, sentiment }]
  status text not null default 'new' check (status in ('new', 'replied', 'ignored')),
  reply_draft text check (length(reply_draft) <= 3000),
  reply text check (length(reply) <= 3000),
  replied_at timestamptz, replied_by uuid references app_user(id),
  created_by uuid references app_user(id),
  created_at timestamptz not null default now()
);
create unique index review_external on review (hotel_id, source, external_id) where external_id is not null;
create index review_hotel on review (hotel_id, posted_on desc);
alter table review enable row level security;
create policy tenant on review using (hotel_id = any (app_hotel_ids()));
grant select, insert, update, delete on review to gina_app;
