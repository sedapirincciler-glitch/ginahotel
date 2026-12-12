-- Guest chat (ADR-024): one conversation per check-in link; the assistant answers from the hotel's facts, staff can take over.
create table conversation (
  id uuid primary key default gen_random_uuid(),
  hotel_id uuid not null references hotel(id) on delete cascade,
  checkin_id uuid not null unique,
  reservation_id uuid not null,
  status text not null default 'assistant' check (status in ('assistant', 'staff')),   -- who answers now
  locale text not null default 'tr' check (locale in ('tr', 'en')),
  unread int not null default 0,                                                    -- guest messages staff have not seen
  last_message_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index conversation_hotel on conversation (hotel_id, last_message_at desc);
create table chat_message (
  id bigserial primary key,
  hotel_id uuid not null references hotel(id) on delete cascade,
  conversation_id uuid not null references conversation(id) on delete cascade,
  sender text not null check (sender in ('guest', 'assistant', 'staff')),
  text text not null check (length(text) between 1 and 2000),
  intent text check (intent in ('info', 'request', 'issue', 'handoff', 'smalltalk')),
  used text[] not null default '{}',
  task_id uuid,
  user_id uuid references app_user(id),
  created_at timestamptz not null default now()
);
create index chat_message_conv on chat_message (conversation_id, id);
alter table hotel add column chat_assistant boolean not null default true;   -- the hotel can turn the assistant off: then every message goes to staff
do $$ declare t text; begin
  foreach t in array array['conversation', 'chat_message'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant on %I using (hotel_id = any (app_hotel_ids()))', t);
  end loop;
end $$;
grant select, insert, update, delete on conversation, chat_message to gina_app;
grant usage, select on all sequences in schema public to gina_app;
