# ADR-021 · Revenue v1: direction-only recommendations, pace, competitor prices

Status: accepted · 2026-12-12 · implements the MVP part of ADR-004

## Context

ADR-004 splits revenue management: the MVP gets the screens, the pace and comparison data, competitor prices entered by
hand and a rule-based provider that recommends a direction only, behind the `RateRecommender` contract. The amount-setting
demand-forecast engine is the incubation R&D project and plugs into the same contract later.

## Decision

`src/modules/revenue/` with the rules RV-01..RV-08 and signals RB-01..RB-06 (written in the file header). In short:

- Signals per room type and day, 60 days ahead. Increase: ≥ 85% sold (RB-01), ahead of last year at the same point
  (RB-02), strong 7-day pickup (RB-03). Decrease: < 40% with ≤ 14 days to go (RB-04), behind last year (RB-05).
  Competitor median (RB-06) only supports, never recommends alone. Competitors count only against our cheapest room type
  that day, and only in the same currency (like with like).
- Opposite signals cancel out. "Keep" is not stored. Confidence 0.5 + 0.15 per extra signal + 0.1 competitor support, max 0.9.
- The person writes the price (or a % change). The server refuses a price that does not move in the recommended
  direction or is outside the plan's floor and ceiling. An accepted price is written like any other price change
  (channels, UYR-08 clock). A rejection keeps its note. A decided plan/day is not recommended again for 3 days.
- The worker refreshes once a day; "Refresh now" runs it on demand. A recommendation whose signals are gone, or whose
  day has passed, expires. Every row keeps its inputs, provider and version (NFR-07).
- Competitor prices: manual grid or CSV (`csv.ts`: Turkish or English headers, `;`/`,`/tab, DD.MM.YYYY or ISO dates,
  "1.250,00" prices). Unknown names in a CSV are created. Names are unique without case.
- Module `revenue` (needs `budget` and `pms`), permission `pms.setup` (owner, consultant). Staff do not see it.

## Alternatives

- *Suggest amounts now (e.g. ±10%).* Rejected by ADR-004: that is the engine's job and the R&D project's subject.
- *Compare competitors with every room type.* Rejected: a suite next to a competitor's standard room always looks
  "too expensive" and floods decreases.

## The engine (incubation)

It implements `RateRecommender`, fills `recommended_price` and may set `autopilotEligible` once the owner allows
autopilot. Candidate R&D direction (12 Dec, from the incubation adviser): demand forecasting for small hotels with little
own history, enriched with public and climate data (Ministry of Culture and Tourism statistics, Copernicus seasonal
forecasts, e.g. wind for surf hotels). Hypothesis and success measure go into the incubation application.

## Open questions (Kararlar.md K-44..K-46)

Thresholds per hotel; which competitor room is entered; when the rate-shopping provider replaces manual entry (K-18).

## Tests

`tests/revenue.test.ts`: each signal by hand, module gate and permissions, recommendations end to end, direction and
bounds checks, cooldown, expiry, floor stops a decrease, pace sums, competitors (manual, CSV, removal, tenant isolation),
like-with-like.
