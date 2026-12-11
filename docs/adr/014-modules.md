# ADR-014 · Modules: the hotel builds its own app

Status: accepted · Date: 2026-12-12

## Context
GinaHotel is sold as modules the hotel picks (like a commercial platform of separate products, but the hotel chooses).
A hotel with its own PMS may take only Budget; a receptionless hotel takes Light PMS + Self check-in. Until now every
hotel saw every screen.

## Decision
- One catalog in code (`src/modules/platform/modules.ts`): key, status (available / soon), the modules it needs.
- `hotel_module` rows say what a hotel has on; `module_event` records every change (who, when).
- One gate for the API and the browser demo: each route pattern belongs to a module or to the core.
- The app builds its menu from the modules that are on; the "My modules" screen switches them.

## Rules
M-01 … M-06 are in the head comment of `modules.ts`, tested in `tests/modules.test.ts`.

## Open questions
- K-32: a new hotel starts with every available module on; onboarding turns off what it does not take. Alternative: start empty.
- K-33: pricing per module and what happens to data when a module is turned off (kept, hidden; deleted after N days?).
- Dependencies today: Distribution, Self check-in and Tasks need Light PMS. With an external PMS (later), Self check-in
  and Tasks may work through the external PMS's API instead (capability check per PMS).
