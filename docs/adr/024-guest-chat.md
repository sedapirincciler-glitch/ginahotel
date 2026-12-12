# ADR-024 · Guest chat with an assistant that answers from the hotel's facts

Status: accepted · 2026-12-12

## Context

Small hotels without a reception get the same questions over and over (breakfast, Wi-Fi, parking, check-out) and
small requests (towels, a broken air conditioner). Tesisim (ADR-016) already holds the answers and the task module
(ADR-015) already turns guest requests into tasks. The AI provider is not chosen yet (K-22/K-35; proposal: Claude API).

## Decision

Module `src/modules/guestchat/chat.ts`, contract `src/integration/contracts/guest-assistant.ts` (domain `llm`),
stand-in `fake-guest-assistant.ts`. Rules GC-01..GC-07 (file header):

- The guest writes from the check-in link (until the day after check-out); the assistant answers only from the facts
  built from Tesisim; an "info" answer without a fact behind it is turned into a handover.
- Requests and problems become tasks at once (T-05); the guest is told.
- Wi-Fi password and house manual only after the door code (P-04).
- A handover or a staff reply makes the conversation the team's (alert CHT-HANDOFF); staff can hand it back.
- Without a provider, or with the hotel's switch off, every message goes to the team with an automatic acknowledgement.
- 30 guest messages an hour; only the last 10 turns go to the provider; conversations are deleted 90 days after check-out.
- Module `guest_chat` (needs self check-in); staff see "Guest messages"; only owner/consultant switch the assistant.

## Open

Provider choice (K-35) and its data processing terms (KVKK cross-border transfer inventory); WhatsApp as a second
channel through the messaging adapter; languages beyond TR/EN.

## Tests

`tests/guest-chat.test.ts`: no provider → team, staff takeover and hand back, answers from facts only, Wi-Fi rule,
requests/problems → tasks, hotel switch, permissions, invalid link, rate limit, module gate, deletion after 90 days.
