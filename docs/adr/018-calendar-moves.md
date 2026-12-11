# ADR-018 · Calendar: moves, stretching, upgrades, locks, occupancy

Status: accepted · Date: 2026-12-12

## Context
Desk work in a small hotel happens on the calendar. Mews and HotelRunner let staff drag a stay to another room or day,
stretch it, upgrade by dragging to a better room type, lock a guest to a room, and see occupancy per day.

## Decision
- One endpoint `POST …/reservations/:id/move` for room change, type change (upgrade), date move and stretch;
  `dry_run` returns what would change, the calendar shows it for confirmation when dates or the type change.
- `POST …/reservations/:id/rooms/:lineId/lock` locks a stay to its room.
- Calendar: occupancy row (whole hotel), filters (arrivals, departures, in house, no room), 14/30 days, compact view,
  drag to move, drag the right edge to stretch, drag an unassigned stay onto a room, legend for upgraded/locked.

## Rules
M-01 … M-06: head comment of `src/modules/pms/move.ts`; tests in `tests/moves.test.ts`.

## Open
- K-37: who may upgrade (staff too, or owner only)? Today: everyone who can write reservations.
- Shortening a stay that is paid (refund rules, K-12) — today the total and folio change; refunds stay manual.
