# ADR-023 · Competitor price scanning through a licensed provider

Status: accepted · 2026-12-12

## Context

Competitor prices change several times a day. Prices typed in by hand go stale within a day or two, and a stale price
gives the engine a wrong signal. OTAs (Booking.com, Hotels.com) forbid automated collection without written permission,
so we do not collect from them ourselves (K-49).

## Decision

- Contract `src/integration/contracts/rate-shopping.ts` (domain `competitor_rates`); the hotel connects a licensed
  provider like any integration. A stand-in provider (`fake-rate-shopper.ts`) runs in tests and the demo.
- `src/modules/revenue/shop.ts`, rules RV-09..RV-12:
  - RV-09 prices older than 72 hours are not used by the recommendations and show faded;
  - RV-10 a scan covers the active competitor set 60 days ahead; if any price moved ≥ 10%, the engine runs at once;
  - RV-11 without an active provider the scan is refused ("no_provider");
  - RV-12 scheduled scans every 3/6/12/24 hours or only by button; a failed scan is logged, raises INT-JOB-FAILED
    and keeps the old prices.
- "Run pricing engine" button with a result summary (new, kept, expired, applied automatically, why the rest wait).

## Open

Provider choice and cost per scan decide the default interval (quotes: Aggregate Intelligence, Lighthouse, Expedia
Rapid). Matching the competitor's room to ours (board, cancellation, room type) is proposed as an R&D work package with İYTE.

## Tests

`tests/rate-shop.test.ts`: no provider, scan and change detection running the engine, 72-hour rule, failure handling,
schedule.
