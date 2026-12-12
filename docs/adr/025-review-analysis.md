# ADR-025 · Review analysis and reply drafts

Status: accepted · 2026-12-12

## Context

Phase 4 of the plan is review analysis. Owners read reviews on several sites, rarely see the pattern, and reply late.
Posting a reply needs each site's partner access (Booking.com, Google Business Profile), which we do not have yet.

## Decision

Module `src/modules/reviews/`, contract `src/integration/contracts/review-ai.ts` served by the same AI provider as the
guest chat (domain `llm`); stand-in `fakeLlm()`. Rules RA-01..RA-07 (file header):

- Reviews come in by hand or CSV (Turkish/English headers, quoted multi-line text); a source adapter comes later.
  The same source + id is stored once. Ratings normalised to 0–10 (5-point × 2; Google, Tripadvisor, Airbnb are 5-point).
- Each review is analysed when it arrives (language, tone, 14 topics with their own tone); without a provider it is
  stored and analysed later.
- A rating of 6/10 or lower, or a tone ≤ −0.3, opens REV-NEGATIVE.
- The reply draft is in the review's language and only a proposal; a person edits it, it is copied to the clipboard,
  and they post it on the site. Who replied and when is kept. Nothing is posted automatically.
- Only first name + initial of the author is kept.
- The summary compares the last 90 days with the 90 before: rating, replies, negatives, and each topic's mentions
  and tone (with an arrow when it clearly moved).
- Module `reviews`; reading and replying for the whole team, importing for owner/consultant.

## Next

Source adapters (Google Business Profile API, Booking.com via the connectivity partner) to fetch reviews and post
replies; a review signal for the pricing engine (HotelRunner does this; K-ideas in Fiyatlama_ve_Cruise.md).

## Tests

`tests/reviews.test.ts`: no provider, negative alert, duplicates, author shortening, analysis, filters, drafts in TR
and EN, marking replied and reopening, the 90-day comparison, permissions, module gate, CSV.
