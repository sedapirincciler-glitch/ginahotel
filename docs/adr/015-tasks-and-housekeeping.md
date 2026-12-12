# ADR-015 · Tasks and housekeeping

Status: accepted · 2026-12-12 (written down during the 12 Dec gap audit; the code shipped earlier the same day)

## Context

A hotel without a reception still needs rooms cleaned between guests, small requests answered and faults fixed, and
the owner needs to see whether that happens on time. Elektraweb, Mews and OPERA each have a housekeeping board and
task lists; we compared their functions only (no integration, no design copying, K-31).

## Decision

Module `src/modules/tasks/` (module key `tasks`), rules T-01..T-07 in the file header:

- Check-out makes the room dirty and opens a cleaning task, due at the check-in time when someone arrives that day.
- Optional stay-over cleaning every N nights (not on arrival/departure days, not while do-not-disturb).
- Automatic tasks are made once per room, kind and day.
- Starting/finishing cleaning moves the room dirty → cleaning → clean; finishing an inspection makes it inspected;
  every change is logged (`room_status_event`, `task_event`).
- A guest request or problem (check-in link, and since ADR-024 the guest chat) opens a high-priority task due within
  the hotel's request time; overdue requests and maintenance raise TSK-OVERDUE.
- With "code needs a clean room" on (K-26), the door code waits until the room is clean (CHK-ROOM-NOT-READY).
- Measures: rooms ready by check-in, cleaning minutes, tasks per person, maintenance and request closing times,
  repeated issues.
- Screens: room board (desktop and phone) and the task list. Staff use them on the phone; the store app with push
  notifications is K-28.

## Open

Photos on tasks need file storage (K-04); push notifications come with the store app (K-28).

## Tests

`tests/tasks.test.ts`.
