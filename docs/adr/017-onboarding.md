# ADR-017 · Onboarding wizard

Status: accepted for the pilot · Date: 2026-12-12

## Context
Decisions K-20 (GinaHotel opens pilot accounts, invites the owner), K-21 (consulting as a request form), K-22 (AI reads
room types and prices from the hotel's documents; nothing saved without approval), ADR-014 (the hotel builds its
app from modules).

## Decision
- Steps: start (new / operating) → questions → modules → rooms and prices → My property → consulting → summary.
- State saved per hotel (`onboarding`); an owner or consultant who has not finished starts there after login.
- Module suggestion is a pure function of the answers; applying turns modules on in dependency order and the rest off.
- Document reading goes through a contract (`document-ai`); today a rule-based line reader stands in for the AI
  provider. It proposes; the owner edits and approves rows; only approved rows are created (types, rooms, a flexible
  rate plan with the price for 180 days).
- "Call me" stores a `consulting_request` and opens a CNS-REQUEST alert.

## Rules
O-01 … O-06: head comment of `src/modules/onboarding/onboarding.ts`; tests in `tests/onboarding.test.ts`.

## Open
- K-35: AI provider for document reading (Claude API?), and whether photos/PDFs of price lists are kept after reading
  (proposal: not kept).
- Consulting requests should reach the GinaHotel team by email/Slack, not only as a hotel alert (after K-05 is live).
- External PMS link for hotels that answer "another PMS".
