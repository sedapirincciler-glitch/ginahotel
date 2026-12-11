# ADR-019 · Hotel website and embedded booking engine

Status: accepted for the pilot · Date: 2026-12-12

## Context
Small hotels either have no site, or a site made by a local agency with a "call us" button. Both need direct bookings
without commission. Decision K-23 put the website builder and the embedded engine in the pilot.

## Decision
- `website` per hotel: unique address (slug), published flag, theme (3 palettes), headline (TR/EN), domains allowed to
  embed the engine.
- Public data `GET /v1/public/sites/:slug`: only public "Tesisim" fields, room types with features and "from" prices.
- Pages of the app (no login): `/s/:slug` the hotel site, `/book/:slug` the booking engine alone. The same React
  components render the panel preview.
- `GET /embed.js`: the hotel pastes one line; it shows a "Book now" button that opens `/book/:slug` in a frame.
  The browser lets only the listed domains frame it (`frame-ancestors`); the rest of the app can never be framed.
- Payments: the guest goes to the hotel's payment provider; inside a frame the provider page opens in a new tab.
- The booking guest token travels in a header, never in a URL.

## Rules
W-01 … W-05: head comment of `src/modules/website/website.ts`; tests in `tests/website.test.ts`.

## Later / open
- K-38: the hotel's own domain for the site (e.g. www.taskonak.com → our site): DNS + certificate per hotel.
- Photos (file storage, K-04); SEO (server-rendered HTML for search engines); analytics; a confirmation email to the
  guest (Resend, K-05).
