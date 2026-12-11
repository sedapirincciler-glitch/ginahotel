-- 006 · PMS operations (check-in/out, cancellation, manual reservations) and the user's interface language (ADR-007, ADR-009).

alter table app_user add column locale text not null default 'tr' check (locale in ('tr', 'en'));

alter table reservation
  add column checked_in_at timestamptz,
  add column checked_out_at timestamptz,
  add column cancel_reason text,
  add column created_by_user_id uuid references app_user(id),
  add constraint reservation_checkout_after_checkin check (checked_out_at is null or checked_in_at is not null);

create index reservation_room_room on reservation_room (room_id) where room_id is not null;
create index room_closure_room on room_closure (room_id, start_date);
