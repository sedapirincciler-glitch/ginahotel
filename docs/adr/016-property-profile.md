# ADR-016 · Property profile ("Tesisim")

Status: accepted · Date: 2026-12-12

## Context
The website, booking engine, guest messages, AI guest chat and channels all need the same hotel information. Today
parts of it were scattered (room types in setup, nothing else). Channels (Booking.com property settings) and
competitors keep rules, amenities, times and a house manual per property.

## Decision
- Core feature (every hotel): table `property_profile` (one row per hotel) and feature columns on `room_type`.
- Texts guests read are `{tr, en}`; amenities are fixed keys; the Wi-Fi password is encrypted.
- The guest check-in page shows hotel information; Wi-Fi and the house manual only after the door code.
- Completeness score and the list of missing items lead the screen (and will drive onboarding).

## Rules
P-01 … P-05: head comment of `src/modules/property/property.ts`; tests in `tests/property.test.ts`.

## Later / open
Photos (file storage, after K-04); door code window from these times (K-34); sending content to channels.
