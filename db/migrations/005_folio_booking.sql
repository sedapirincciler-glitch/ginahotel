-- 005 · Folio (guest account), payments, own booking engine. ADR-002 (self booking, payment layer), ADR-008.

-- Booking engine: the guest's request key (a retried request never creates a second hold),
-- and the guest's access token (hash only) to see and pay for their own reservation.
alter table reservation
  add column idempotency_key text,
  add column guest_token_hash text,
  add constraint reservation_idempotency unique (hotel_id, idempotency_key);
alter table reservation drop constraint reservation_payment_status_check;
alter table reservation add constraint reservation_payment_status_check
  check (payment_status in ('unknown', 'ota_collected', 'hotel_to_collect', 'deposit_paid', 'pre_authorized', 'paid', 'refunded'));

-- One folio per reservation. Lines are never deleted or changed: a correction is a reversing line.
create table folio (
  id uuid primary key default gen_random_uuid(),
  hotel_id uuid not null references hotel(id),
  reservation_id uuid not null,
  status text not null default 'open' check (status in ('open', 'closed')),
  currency text not null,
  created_at timestamptz not null default now(),
  closed_at timestamptz,
  closed_by_user_id uuid references app_user(id),
  unique (reservation_id),
  unique (id, hotel_id),
  foreign key (reservation_id, hotel_id) references reservation (id, hotel_id)
);

create table payment (
  id uuid primary key default gen_random_uuid(),
  hotel_id uuid not null references hotel(id),
  reservation_id uuid not null,
  connection_id uuid not null,
  reference text not null,                      -- our idempotency key, e.g. res:<id>:prepayment:1
  provider_payment_id text,
  purpose text not null check (purpose in ('prepayment', 'full', 'balance')),
  mode text not null check (mode in ('capture', 'authorize')),
  amount numeric(18,2) not null check (amount > 0),
  currency text not null,
  status text not null default 'pending' check (status in ('pending', 'authorized', 'captured', 'partially_refunded', 'refunded', 'failed', 'expired', 'voided')),
  checkout_url text,
  expires_at timestamptz,
  failure_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (hotel_id, reference),
  unique (connection_id, provider_payment_id),
  unique (id, hotel_id),
  foreign key (reservation_id, hotel_id) references reservation (id, hotel_id),
  foreign key (connection_id, hotel_id) references integration_connection (id, hotel_id)
);

-- amount is signed by its effect on the balance: charges and refunds +, payments −. Balance = sum(amount).
create table folio_line (
  id bigserial primary key,
  hotel_id uuid not null references hotel(id),
  folio_id uuid not null,
  kind text not null check (kind in ('charge', 'payment', 'refund')),
  description text not null,
  amount numeric(18,2) not null,
  currency text not null,
  net_amount numeric(18,2),                     -- charges: amount excluding tax (for the invoice)
  vat_rate numeric(6,4),
  accommodation_tax_rate numeric(6,4),
  service_date date,                            -- night or day of the charge
  method text check (method in ('online', 'pos', 'cash', 'bank_transfer', 'ota_collected', 'ota_virtual_card')),
  payment_id uuid,
  reverses_line_id bigint references folio_line(id),
  idempotency_key text,
  posted_by_user_id uuid references app_user(id),
  posted_at timestamptz not null default now(),
  unique (hotel_id, idempotency_key),
  foreign key (folio_id, hotel_id) references folio (id, hotel_id),
  foreign key (payment_id, hotel_id) references payment (id, hotel_id),
  check ((kind = 'payment') = (method is not null) or reverses_line_id is not null)
);
create index folio_line_folio on folio_line (folio_id);
-- A line can be reversed only once
create unique index folio_line_single_reversal on folio_line (reverses_line_id) where reverses_line_id is not null;

do $$
declare t text;
begin
  foreach t in array array['folio', 'payment', 'folio_line'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant on %I using (hotel_id = any (app_hotel_ids()))', t);
  end loop;
end $$;
