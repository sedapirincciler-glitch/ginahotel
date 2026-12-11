-- 003 · Shared integration layer (ADR-003): connections, inbox, outgoing job queue, call log.
--
-- Platform-level rows (hotel_id null, e.g. FX rates or a shared provider account) are visible only to the
-- system (worker, owner role), never inside a hotel transaction: they may carry other hotels' data.

create table integration_connection (
  id uuid primary key default gen_random_uuid(),
  hotel_id uuid references hotel(id),
  domain text not null check (domain in ('channel_manager', 'pms', 'payment', 'einvoice', 'kbs', 'tga', 'messaging', 'email',
                                         'fx_rate', 'accounting', 'identity_verification', 'lock', 'llm', 'voice',
                                         'competitor_rates', 'events', 'reviews', 'wifi')),
  provider text not null check (lower(provider) <> 'hotelrunner'),   -- no HotelRunner integration in any domain (decision, 25 Nov 2026)
  name text not null,
  status text not null default 'active' check (status in ('active', 'paused', 'broken')),
  sandbox boolean not null default false,
  settings jsonb not null default '{}',
  credentials_encrypted text,                  -- field-level encryption (NFR-02); never returned by the API
  last_pull_at timestamptz,
  last_cursor text,
  last_success_at timestamptz,
  last_error text,
  consecutive_errors int not null default 0,
  created_at timestamptz not null default now(),
  unique (id, hotel_id)
);

-- Webhook inbox: signature verified, raw event stored with a unique key, processed by the worker
create table integration_inbox (
  id bigserial primary key,
  connection_id uuid not null references integration_connection(id),
  hotel_id uuid references hotel(id),
  external_event_id text not null,
  event_type text not null,
  payload jsonb not null,
  status text not null default 'received' check (status in ('received', 'processed', 'error', 'ignored')),
  error text,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  unique (connection_id, external_event_id),
  foreign key (connection_id, hotel_id) references integration_connection (id, hotel_id)
);

-- Outgoing calls as jobs: idempotency key, retry by error class
create table integration_job (
  id bigserial primary key,
  connection_id uuid references integration_connection(id) on delete cascade,
  hotel_id uuid references hotel(id),
  kind text not null,                          -- e.g. 'channel.push_ari', 'payment.refund', 'kbs.check_in'
  idempotency_key text not null unique,
  payload jsonb not null default '{}',         -- record ids instead of personal data
  status text not null default 'pending' check (status in ('pending', 'running', 'done', 'failed', 'cancelled')),
  attempts int not null default 0,
  max_attempts int not null default 8,
  next_attempt_at timestamptz not null default now(),
  last_error text,
  last_error_class text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (connection_id, hotel_id) references integration_connection (id, hotel_id) on delete cascade
);
create index integration_job_queue on integration_job (next_attempt_at) where status = 'pending';

-- Every external call: no payload, no personal data
create table integration_call_log (
  id bigserial primary key,
  connection_id uuid references integration_connection(id) on delete cascade,
  hotel_id uuid references hotel(id),
  domain text not null,
  operation text not null,
  success boolean not null,
  error_class text,
  duration_ms int not null,
  at timestamptz not null default now(),
  foreign key (connection_id, hotel_id) references integration_connection (id, hotel_id) on delete cascade
);
create index integration_call_log_time on integration_call_log (connection_id, at desc);

do $$
declare t text;
begin
  foreach t in array array['integration_connection', 'integration_inbox', 'integration_job', 'integration_call_log'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant on %I using (hotel_id = any (app_hotel_ids()))', t);
  end loop;
end $$;
