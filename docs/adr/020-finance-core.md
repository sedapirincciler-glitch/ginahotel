# ADR-020 · Finance core: actual expenses, profit and loss, the day's summary, rule-based alerts

Status: accepted · 2026-12-12

## Context

Phase 1 (MVP) is "budget and reporting" (spec BUD-04..07, DSH-01/02, UYR-01..05). The budget, performance and variance
screens existed (ADR-011); what was missing was the part an owner reads every week: actual expenses, profit and loss
against the budget, the month-end and year-end profit forecast, a one-screen summary of the day and the alerts that
tell the owner what to look at. This had to come before the revenue recommender (ADR-004), which needs the same
"last year at the same point" and pace numbers.

## Decision

A `finance` module in the monolith, no new moving parts. Revenue always comes from the PMS (night_revenue); expenses
are entered by the hotel. Rules (numbers as in `src/modules/finance/*.ts`):

| Rule | What |
|---|---|
| F-01 | Revenue = room revenue from the PMS, tax excluded; commission is taken off revenue, never entered as an expense |
| F-02 | Actual expenses and other revenue (R03) per month and category, by form or Excel; codes G01..G12, R03, or a custom `X:<name>` |
| F-03 | An amount in another currency needs its rate, always written **1 EUR = ? TRY** as in the budget (PB-03); without it the line is left out and the month says so |
| F-04 | A month is complete when an owner or consultant closes it; until then expenses are "estimated" |
| F-05 | Monthly profit = room revenue − commission + other revenue − expenses; never per day (GOS-03) |
| F-06 | Month forecast: actual + on the books + the budget's room nights still missing for the rest of the month, at the budget ADR and commission rate. Expenses: entered categories actual, the rest budget |
| F-07 | Year forecast = sum of month forecasts |
| F-08 | Weekly P&L: revenue actual; expenses = month expenses × week's open days ÷ month's open days; Monday start |
| F-09 | Last year at the same point = same weekday 364 days earlier, bookings that existed 364 days ago; no history → null, not zero |
| F-10 | Budget = approved version; a draft only when no approved one exists, and labelled draft |

Alerts (UYR, `alerts.ts`): UYR-01 no PMS data, UYR-02 empty rooms soon vs last year, UYR-03 month profit forecast below
budget, UYR-04 pace slower than last year, UYR-05 last month's expenses not entered, UYR-08 a price unchanged for long
while sales differ from last year. Thresholds have defaults, are set per hotel by owners and consultants, and every change
is logged (`alert_threshold_event`). An alert closes itself when its trigger is gone. The worker runs the rules hourly and
sends the weekly P&L email on Monday from 08:00 hotel time, once per week, to owners.

Screens: **Özet** (first page: arrivals, departures, occupancy, 14 days vs last year, top 5 alerts; money only for roles
with `reports.financial`), **Giderler** (form + Excel template/upload, close/reopen month), **Kâr-zarar** (monthly
actual/forecast/budget + weekly), threshold editor on **Uyarılar**. Expenses and P&L belong to the Budget module.

## Alternatives

- *Expenses from the accounting software.* Turkish SME accounting exports differ per vendor and per accountant; for
  pilot hotels a monthly sheet is what they already have. An accounting adapter can come through the integration layer later.
- *Spread weekly expenses evenly by calendar days.* Rejected: a seasonal hotel closed for part of a month would show
  costs on closed days (HG-02).
- *Last year by calendar date.* Rejected: weekday mix drives boutique-hotel demand; 364 days keeps the weekday.

## Open questions (Kararlar.md)

- S-09: are expenses entered with VAT or without? The screen says "as on the invoice"; to confirm with Cenk.
- S-10, S-11, S-14, S-23 proposals implemented as above; to confirm.
- UYR-06/07 (competitor price, review score) wait for the revenue and review modules.

## Tests

`tests/finance.test.ts`: entry, currency rate, closing, forecast by hand, weekly split across months, last-year logic,
UYR-02/04/05/08 firing and closing, threshold log, permissions, Excel round trip.
