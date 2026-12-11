/**
 * Annual budget calculation. Gives exactly the same result as the ginahotel-butce skill's Excel formulas
 * (tests/budget.calculate.test.ts checks this on the sample file).
 *
 * Rules: is-kurallari.md §1–§6.
 *  - Money is computed with Decimal; no rounding in between. Only sold room nights are rounded to an integer.
 *  - Yearly ratios come from the sums of numerator and denominator, not from the average of monthly ratios.
 *  - A ratio with a zero denominator is null ("–").
 */
import { Decimal } from 'decimal.js';
import { expenseCode } from './keys.js';
import { BudgetInputError, type BudgetInput, type BudgetResult, type Currency, type ExpenseResult, type Series } from './types.js';

const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ALLOWED_CURRENCIES = new Set(['EUR', 'TRY']);
const D0 = new Decimal(0);

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate(); // month: 1..12
}

/** 0.72 or 72 → 0.72 */
function ratio(value: number | null | undefined, field: string): Decimal {
  if (value == null) return D0;
  let d = new Decimal(value);
  if (d.gt(1)) d = d.div(100);
  if (d.lt(0) || d.gt(1)) throw new BudgetInputError(`${field}: must be between 0 and 100 percent (got: ${value})`);
  return d;
}

function currency(value: string | undefined, fallback: Currency, field: string): Currency {
  const c = (value ?? fallback).toUpperCase();
  if (!ALLOWED_CURRENCIES.has(c)) throw new BudgetInputError(`${field}: currency must be EUR or TRY (PB-01); got: ${c}`);
  return c as Currency;
}

/** 1 EUR = rate TRY. EUR→TRY multiply, TRY→EUR divide. */
function convert(amount: Decimal, from: Currency, to: Currency, rate: Decimal | null): Decimal {
  if (from === to) return amount;
  if (!rate) throw new BudgetInputError('FX rate missing');
  return from === 'EUR' ? amount.mul(rate) : amount.div(rate);
}

const sum = (xs: Decimal[]) => xs.reduce((a, b) => a.add(b), D0);
const divide = (num: Decimal, den: Decimal): number | null => (den.isZero() ? null : num.div(den).toNumber());
const toNumber = (x: Decimal) => x.toNumber() || 0; // -0 → 0
const series = (xs: Decimal[]): Series => ({ months: xs.map(toNumber), year: toNumber(sum(xs)) });
function ratioSeries(num: Decimal[], den: Decimal[]): Series {
  return { months: num.map((p, i) => divide(p, den[i])), year: divide(sum(num), sum(den)) };
}

export function calculate(input: BudgetInput): BudgetResult {
  const warnings: string[] = [];
  const h = input.hotel ?? ({} as BudgetInput['hotel']);
  for (const field of ['name', 'room_count', 'year', 'reporting_currency'] as const) {
    if (h[field] == null || h[field] === '') throw new BudgetInputError(`hotel.${field} is missing`);
  }
  const rooms = Math.trunc(Number(h.room_count));
  if (rooms <= 0) throw new BudgetInputError('hotel.room_count must be greater than 0');
  const reporting = currency(h.reporting_currency, 'EUR', 'reporting_currency');
  const adrCurrency = currency(h.adr_currency, reporting, 'adr_currency');
  const year = Math.trunc(Number(h.year));

  if (!Array.isArray(input.months) || input.months.length !== 12)
    throw new BudgetInputError(`months must have 12 items (got: ${input.months?.length ?? 0})`);

  // ---- months: validation
  const months = input.months.map((m, i) => {
    const name = MONTH[i];
    const days = daysInMonth(year, i + 1);
    const open = Math.trunc(Number(m.open_days ?? 0));
    if (open < 0 || open > days) throw new BudgetInputError(`${name}: open days must be between 0 and ${days} (got: ${open})`);
    const closed = new Decimal(m.closed_room_nights ?? 0);
    if (closed.lt(0) || closed.gt(rooms * open))
      throw new BudgetInputError(`${name}: closed/maintenance room nights must be between 0 and ${rooms * open}`);
    const occupancy = ratio(m.occupancy, `${name} occupancy`);
    const adr = new Decimal(m.adr ?? 0);
    if (adr.lt(0)) throw new BudgetInputError(`${name}: ADR cannot be negative (AK-BUD01-4)`);
    if (open === 0 && (occupancy.gt(0) || adr.gt(0)))
      warnings.push(`${name}: hotel closed (0 open days); occupancy and ADR are ignored (AK-BUD01-3).`);
    if (open > 0 && occupancy.gt(0) && adr.isZero()) warnings.push(`${name}: occupancy set but ADR is 0.`);
    const fx = m.fx_rate ? new Decimal(m.fx_rate) : null;
    return { open, closed, occupancy, adr, other: new Decimal(m.other_revenue ?? 0), fx };
  });

  // ---- channels → weighted commission rate
  const channels = input.channels ?? [];
  let commissionRate = D0;
  if (channels.length === 0) {
    warnings.push('No channel mix given; OTA commission will be 0 (S-24).');
  } else {
    let shareTotal = D0;
    for (const c of channels) {
      const share = ratio(c.share, `channel ${c.name} share`);
      const commission = ratio(c.commission, `channel ${c.name} commission`);
      shareTotal = shareTotal.add(share);
      commissionRate = commissionRate.add(share.mul(commission));
    }
    if (shareTotal.sub(1).abs().gt(0.001))
      warnings.push(`Channel shares add up to ${shareTotal.mul(100).toFixed(1)}%; they should add up to 100%.`);
  }

  // ---- expenses: validation
  const expenseInputs = (input.expenses ?? []).map((e) => {
    if (!e.category) throw new BudgetInputError('Every expense line needs a category');
    const behavior = e.behavior ?? 'fixed';
    if (behavior !== 'fixed' && behavior !== 'variable') throw new BudgetInputError(`${e.category}: behavior must be 'fixed' or 'variable'`);
    const cur = currency(e.currency, reporting, e.category);
    if (e.monthly == null) throw new BudgetInputError(`${e.category}: 'monthly' (12 values) is missing`);
    const values = Array.isArray(e.monthly) ? e.monthly : Array(12).fill(e.monthly);
    if (values.length !== 12) throw new BudgetInputError(`${e.category}: 'monthly' must have 12 values`);
    const amounts = values.map((v) => new Decimal(v ?? 0));
    if (amounts.some((t) => t.lt(0))) warnings.push(`${e.category}: negative amount; treated as a refund or correction.`);
    const standard = expenseCode(e.category);
    const categoryCandidate = !standard && !e.code;
    if (categoryCandidate)
      warnings.push(`'${e.category}' is not in the standard category list; marked as a category candidate (S-07).`);
    return { code: e.code ?? standard ?? 'G9x', category: e.category, behavior, currency: cur, amounts, categoryCandidate };
  });

  const fxNeeded = adrCurrency !== reporting || expenseInputs.some((e) => e.currency !== reporting);
  if (fxNeeded) {
    const missing = months.flatMap((m, i) => (m.fx ? [] : [MONTH[i]]));
    if (missing.length)
      throw new BudgetInputError(`Mixed currencies: a budget FX rate (1 EUR = ? TRY) is required for these months (PB-03): ${missing.join(', ')}`);
  }

  // ---- calculation
  const availableRn = months.map((m) => new Decimal(rooms * m.open).sub(m.closed));
  // Excel ROUND = half away from zero; Decimal.ROUND_HALF_UP does the same.
  const soldRn = months.map((m, i) => availableRn[i].mul(m.occupancy).toDecimalPlaces(0, Decimal.ROUND_HALF_UP));
  const roomRevenue = months.map((m, i) => convert(m.adr.mul(soldRn[i]), adrCurrency, reporting, m.fx));
  const commission = roomRevenue.map((r) => r.mul(commissionRate).neg());
  const netRoom = roomRevenue.map((r, i) => r.add(commission[i]));
  const other = months.map((m) => m.other);
  const revenue = netRoom.map((n, i) => n.add(other[i]));

  const expenses: ExpenseResult[] = [];
  const expenseRows = expenseInputs.map((e) => {
    const t = e.amounts.map((v, i) => {
      const local = e.behavior === 'variable' ? v.mul(soldRn[i]) : v;
      return convert(local, e.currency, reporting, months[i].fx);
    });
    expenses.push({ code: e.code, category: e.category, behavior: e.behavior, categoryCandidate: e.categoryCandidate, amount: series(t) });
    return t;
  });
  const totalExpenses = months.map((_, i) => sum(expenseRows.map((s) => s[i])));
  const profit = revenue.map((x, i) => x.sub(totalExpenses[i]));

  const lines: Record<string, Series> = {
    CAP_OPEN_DAYS: series(months.map((m) => new Decimal(m.open))),
    CAP_CLOSED_RN: series(months.map((m) => m.closed)),
    CAP_AVAILABLE_RN: series(availableRn),
    CAP_SOLD_RN: series(soldRn),
    KPI_OCCUPANCY: ratioSeries(soldRn, availableRn),
    KPI_ADR: ratioSeries(roomRevenue, soldRn),
    KPI_REVPAR: ratioSeries(roomRevenue, availableRn),
    R01: series(roomRevenue),
    R02: series(commission),
    R03: series(other),
    RES_NET_ROOM_REVENUE: series(netRoom),
    RES_TOTAL_REVENUE: series(revenue),
    RES_TOTAL_EXPENSES: series(totalExpenses),
    RES_GROSS_PROFIT: series(profit),
    RES_PROFIT_MARGIN: ratioSeries(profit, revenue),
  };
  return { currency: reporting, lines, expenses, warnings };
}
