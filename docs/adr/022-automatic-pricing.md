# ADR-022 · Cruise: rule-based automatic pricing (working name chosen 12 Dec, K-48)

Status: accepted · 2026-12-12 · changes ADR-004 for the pilot (owner's decision pending, K-47)

## Context

ADR-004 left automatic price changes to the incubation engine. A review of five products (RoomPriceGenie, Atomize/Mews,
Cloudbeds, Lighthouse, HotelRunner) showed that rule-based automatic pricing within owner-set limits is common and
accepted by small hotels. The founders asked for it, under a name of our own (not "autopilot").

## Decision

`src/modules/revenue/auto.ts`, rules AA-01..AA-06 (file header). In short: off by default; a recommendation is applied
without approval only with the owner's own step (+x% / −y%), within the plan's floor AND ceiling (a plan without both is
never touched), outside the next N days, excluded dates and locked prices, at or above the confidence threshold, and only
when the change is at least the smallest change. It goes through the same path as a person's decision, so channels,
the 3-day rest and the history are the same. Every applied price can be undone while it is unchanged. Settings changes
are logged. The screen shows how often the owner agreed with recommendations before they turn it on.

The amount-setting engine (incubation) will replace the fixed step with its own amount through the same contract.

## Alternatives

- *Apply every recommendation.* Rejected: without confidence and minimum-change guards the rule set (RB-04 especially)
  would move many prices in the off-season.
- *Engine-only automation (ADR-004 as written).* Kept for amounts; rules are enough for the pilot's direction.

## Open questions

K-47 pilot scope; K-48 shown name (proposals: Dümen, Seyir, Rüzgâr, Pusula; trademark check); K-44 thresholds per hotel
(the demo shows ~65 pending recommendations in the off-season — rules may be too eager).

## Tests

`tests/auto-pricing.test.ts`: off by default, settings limits and log, no bounds → no change, step and floor clamp,
confidence/near/excluded/locked/too-small guards, rest after a decision, undo and its conflict, staff refused.
