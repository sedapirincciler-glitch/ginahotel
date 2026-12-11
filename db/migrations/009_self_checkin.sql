-- 009 · Self check-in (ADR-013): guest link, identity verification, door code, KBS, owner's manual decisions.
-- No document image or selfie is ever stored here (they stay at the identity provider and are deleted after the decision).

create table checkin (
  id uuid primary key default gen_random_uuid(),
  hotel_id uuid not null references hotel(id),
  reservation_id uuid not null,
  status text not null default 'new' check (status in
    ('new', 'link_sent', 'verifying', 'manual_review', 'approved', 'pin_ready', 'in_house', 'checked_out', 'rejected')),
  token_hash text,                               -- the guest's link; only the hash is kept
  token_expires_at timestamptz,
  link_sent_at timestamptz,
  arrival_window text,
  pay_choice text check (pay_choice in ('now', 'later')),
  pin_code_encrypted text,                       -- the door code, encrypted (ENCRYPTION_KEY)
  pin_code_ref text,                             -- lock provider's reference, to revoke
  pin_device_ref text,
  pin_valid_from timestamptz,
  pin_valid_to timestamptz,
  pin_sent_at timestamptz,
  first_entry_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (reservation_id),
  unique (id, hotel_id),
  foreign key (reservation_id, hotel_id) references reservation (id, hotel_id)
);
create unique index checkin_token on checkin (token_hash) where token_hash is not null;

create table checkin_guest (
  id uuid primary key default gen_random_uuid(),
  hotel_id uuid not null references hotel(id),
  checkin_id uuid not null,
  ordinal int not null check (ordinal >= 1),
  status text not null default 'pending' check (status in ('pending', 'verifying', 'verified', 'manual_review', 'approved_manually', 'rejected')),
  privacy_ack_at timestamptz,                    -- read the KBS information notice (aydınlatma)
  biometric_consent_at timestamptz,              -- explicit consent for face matching (açık rıza)
  provider_session_ref text,
  attempts int not null default 0,
  checks jsonb not null default '{}',            -- liveness, face match, document authentic, name match, adult, valid document
  identity_encrypted text,                       -- name, document number, nationality, birth date for KBS (encrypted)
  display_name text,                             -- shown on the panel
  verified_at timestamptz,
  decided_by_user_id uuid references app_user(id),
  decided_reason text,
  kbs_status text not null default 'pending' check (kbs_status in ('pending', 'sent', 'failed', 'not_required')),
  kbs_ref text,
  kbs_sent_at timestamptz,
  kbs_out_at timestamptz,
  unique (checkin_id, ordinal),
  unique (id, hotel_id),
  foreign key (checkin_id, hotel_id) references checkin (id, hotel_id) on delete cascade
);

create table checkin_event (
  id bigserial primary key,
  hotel_id uuid not null references hotel(id),
  checkin_id uuid not null,
  at timestamptz not null default now(),
  kind text not null,
  params jsonb not null default '{}',
  user_id uuid references app_user(id),
  foreign key (checkin_id, hotel_id) references checkin (id, hotel_id) on delete cascade
);

-- Room ↔ door lock (or key box compartment) at the lock provider
create table lock_device (
  hotel_id uuid not null references hotel(id),
  room_id uuid not null,
  connection_id uuid not null,
  device_ref text not null,
  kind text not null default 'lock' check (kind in ('lock', 'keybox_compartment')),
  primary key (room_id),
  unique (connection_id, device_ref),
  foreign key (room_id, hotel_id) references room (id, hotel_id),
  foreign key (connection_id, hotel_id) references integration_connection (id, hotel_id)
);

-- Guest messages (WhatsApp / SMS through the messaging provider); body without secrets is kept for the panel
create table guest_message (
  id bigserial primary key,
  hotel_id uuid not null references hotel(id),
  reservation_id uuid,
  channel text not null check (channel in ('whatsapp', 'sms', 'email')),
  template text not null,
  to_masked text not null,
  status text not null default 'queued' check (status in ('queued', 'sent', 'failed')),
  created_at timestamptz not null default now(),
  foreign key (reservation_id, hotel_id) references reservation (id, hotel_id)
);

do $$
declare t text;
begin
  foreach t in array array['checkin', 'checkin_guest', 'checkin_event', 'lock_device', 'guest_message'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant on %I using (hotel_id = any (app_hotel_ids()))', t);
  end loop;
end $$;
grant select, insert, update, delete on all tables in schema public to gina_app;
grant usage, select on all sequences in schema public to gina_app;
