# ADR-013 · Self check-in (receptionless)

Status: accepted for the pilot · Date: 2026-12-12

## Context
Target hotels (8–50 rooms) often have no reception. Guests must verify their ID before arrival, get a door code on the
arrival day, and be reported to KBS (the legal guest registration) without staff. Providers are not chosen yet
(identity: Sumsub-like; locks: Seam-like; KBS: a KBS service; messaging: WhatsApp/SMS), so every provider sits behind a
contract in the integration layer (ADR-003) and the demo and tests use fakes.

## Decision
- Module `src/modules/checkin`, tables `checkin`, `checkin_guest`, `checkin_event`, `lock_device`, `guest_message`
  (migration 009), all with `hotel_id` and RLS.
- Contracts: `identity_verification`, `lock` (access), `kbs`, `messaging`. Webhooks: `/v1/identity-connections/:id/webhook`,
  `/v1/lock-connections/:id/webhook`, signed, deduplicated through `integration_inbox`.
- Guest pages run on the app's own address: `#checkin=<token>` (no login; the token is the credential).
- Staff screen "Check-in": today's arrivals, decisions, door code; demo page "Guest phone" plays the guest side.

## Rules
C-01 … C-09 are in `src/modules/checkin/checkin.ts` (head comment) and tested in `tests/checkin.test.ts`.
Summary: hashed link token · consent per adult · result only from a signed webhook, re-read from the provider ·
verified = authentic document + liveness + high face match + 18+ + valid document + family name matches · low face match:
3 tries, then manual review (a fake document, a minor or an expired document go to manual review straight away) · media deleted at the
provider right after the decision; only the result and the KBS fields kept, encrypted · door code from 14:00 on the
arrival day to 11:00 on departure, only when everyone is approved · first unlock = check-in + KBS · check-out revokes the
code + KBS check-out · manual decisions record who, when and why.

## Alternatives
- A key box / static codes: no audit, no automatic KBS. Not chosen.
- Verification by staff over video for everyone: kept only as the fallback (manual review, no consent).

## Open questions (user and Cenk)
- Door code only if the room is clean (depends on housekeeping, next module). **Proposal:** yes; otherwise an alert.
- Retention of KBS identity fields after check-out. *To be confirmed against KVKK advice.*
- Provider choices (identity, lock, KBS, messaging): decision for the user and Cenk.
