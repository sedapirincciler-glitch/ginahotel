/**
 * Finance core (ADR-020): actual expenses, monthly and weekly profit and loss, month-end and year-end profit forecast,
 * the 14-day view and pace. Rules:
 *  F-01 Revenue is room revenue from the PMS, tax excluded (KPI-02, P-01..P-06); commission is deducted, not an expense.
 *  F-02 Actual expenses (and other revenue, R03) are entered per month and category, by form or Excel (BUD-04), with the
 *       budget's category codes (G01..G12) or a custom category.
 *  F-03 An amount in another currency than the reporting currency needs its rate (always 1 EUR = ? TRY, as in the budget, PB-03);
 *       without it the line is left out of the totals and the month says so.
 *  F-04 A month is "complete" when the owner or consultant marks it so; until then its profit is labelled estimated.
 *  F-05 Monthly profit = net room revenue + other revenue − expenses. Profit is never shown per day (GOS-03).
 *  F-06 Month forecast (KPI-08; S-10 proposal): room revenue = actual so far + on the books + for the nights still
 *       unsold in the rest of the month, the budget's room nights for those days less what is already on the books,
 *       at the budget ADR. Commission on that gap at the budget's commission rate. Expenses: entered categories actual,
 *       the rest budget. Ended months: actual revenue.
 *  F-07 Year-end forecast = the sum of the month forecasts.
 *  F-08 Weekly P&L (BUD-07, HG-01..HG-04): the week's revenue actual; expenses are the month's expenses (actual if the
 *       month is complete, else budget) × the week's open days in that month ÷ the month's open days; a week crossing
 *       months is split by days. Labelled "estimated (spread from monthly expenses)". Weeks start on Monday (S-14 proposal).
 *  F-09 Last year "at the same point" (KPI-07, S-11 proposal): the same weekday 364 days earlier, counting the bookings that
 *       existed 364 days before now (booked before, not yet cancelled). No history → null, never zero (UYR-K5).
 *  F-10 Budget: the approved version; a draft is used only when there is no approved one, and is marked as draft.
 */
import { Decimal } from 'decimal.js';
import type { Tx } from '../../db.js';
import { monthlyActuals } from '../budget/performance.js';
import { EXPENSE_CATEGORIES } from '../budget/keys.js';

const D0 = new Decimal(0);
const n = (d: Decimal | null | undefined, dp = 2) => (d == null ? null : Number(d.toDecimalPlaces(dp, Decimal.ROUND_HALF_UP)));
const div = (a: Decimal, b: Decimal) => (b.isZero() ? null : a.div(b));
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (d: string, k: number) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + k); return iso(x); };
const EXP_CODES = EXPENSE_CATEGORIES.map((k) => k.key);

export class FinanceError extends Error {
  constructor(public code: 'invalid_request' | 'not_found', message: string, public params: Record<string, unknown> = {}) { super(message); }
}

// ---------------------------------------------------------------- budget (F-10)
export async function budgetLines(c: Tx, hotelId: string, year: number) {
  const v = (await c.query(`select v.status, v.number, v.result from budget b join budget_version v on v.budget_id = b.id
    where b.hotel_id = $1 and b.year = $2 and v.status in ('approved', 'draft') order by (v.status = 'approved') desc limit 1`, [hotelId, year])).rows[0];
  if (!v) return null;
  const L = v.result?.lines ?? {};
  // expenses are kept apart in the result, one row per category (code G01..G12, or G9x for a category candidate)
  const E = new Map<string, (number | null)[]>();
  for (const e of v.result?.expenses ?? []) {
    const prev = E.get(e.code);
    E.set(e.code, (e.amount?.months ?? []).map((x: number | null, i: number) => (x ?? 0) + (prev?.[i] ?? 0)));
  }
  const at = (key: string, i: number) => new Decimal((L[key]?.months?.[i] ?? E.get(key)?.[i]) ?? 0);
  return { status: v.status as 'approved' | 'draft', version: v.number as number, at, has: (key: string) => !!L[key] || E.has(key), expenseCodes: [...E.keys()] };
}

// ---------------------------------------------------------------- actuals (F-02..F-04)
export interface ActualInput { code: string; name?: string; amount: string | number; currency: 'EUR' | 'TRY'; fx_rate?: string | number | null }

export async function getActuals(c: Tx, hotelId: string, year: number, month: number) {
  const rows = (await c.query(`select code, name, amount::text, currency, fx_rate::text, source, entered_at from actual_line where hotel_id = $1 and year = $2 and month = $3 order by code`, [hotelId, year, month])).rows;
  const st = (await c.query(`select complete, completed_at from actual_month where hotel_id = $1 and year = $2 and month = $3`, [hotelId, year, month])).rows[0];
  const cur = (await c.query('select reporting_currency from hotel where id = $1', [hotelId])).rows[0].reporting_currency;
  const b = await budgetLines(c, hotelId, year);
  const categories = [...EXPENSE_CATEGORIES.map((k) => ({ code: k.key, name: k.nameTr })), { code: 'R03', name: 'Diğer gelir' }];
  return { year, month, currency: cur, complete: !!st?.complete, completed_at: st?.completed_at ?? null, lines: rows,
    budget: b ? Object.fromEntries([...new Set([...EXP_CODES, ...b.expenseCodes, 'R03'])].map((k) => [k, n(b.at(k, month - 1))])) : null, budget_status: b?.status ?? null, categories };
}

export async function saveActuals(c: Tx, hotelId: string, year: number, month: number, lines: ActualInput[], source: 'form' | 'excel', userId: string) {
  const cur = (await c.query('select reporting_currency from hotel where id = $1', [hotelId])).rows[0].reporting_currency;
  const names = new Map(EXPENSE_CATEGORIES.map((k) => [k.key, k.nameTr]));
  for (const l of lines) {
    const code = l.code.startsWith('X:') ? l.code : l.code.toUpperCase();
    if (!(EXP_CODES.includes(code) || code === 'R03' || /^X:.{1,60}$/.test(code))) throw new FinanceError('invalid_request', `Unknown category ${l.code}`, { code: l.code });
    const amount = new Decimal(l.amount);
    if (!amount.isFinite() || amount.isNeg() || amount.decimalPlaces() > 2) throw new FinanceError('invalid_request', 'Amounts are positive with at most 2 decimals', { code });
    if (l.currency !== cur && (l.fx_rate == null || !(Number(l.fx_rate) > 0))) throw new FinanceError('invalid_request', 'Give the rate for an amount in another currency', { code, currency: l.currency });
    if (amount.isZero()) { await c.query('delete from actual_line where hotel_id = $1 and year = $2 and month = $3 and code = $4', [hotelId, year, month, code]); continue; }
    const name = code === 'R03' ? 'Diğer gelir' : names.get(code) ?? l.name ?? code.slice(2);
    await c.query(`insert into actual_line (hotel_id, year, month, code, name, amount, currency, fx_rate, source, entered_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
      on conflict (hotel_id, year, month, code) do update set name = excluded.name, amount = excluded.amount, currency = excluded.currency, fx_rate = excluded.fx_rate,
        source = excluded.source, entered_by = excluded.entered_by, entered_at = now()`,
      [hotelId, year, month, code, name, amount.toFixed(2), l.currency, l.currency === cur ? null : String(l.fx_rate), source, userId]);
  }
  return getActuals(c, hotelId, year, month);
}

export async function setComplete(c: Tx, hotelId: string, year: number, month: number, complete: boolean, userId: string) {
  await c.query(`insert into actual_month (hotel_id, year, month, complete, completed_at, completed_by) values ($1,$2,$3,$4, case when $4 then now() end, $5)
    on conflict (hotel_id, year, month) do update set complete = excluded.complete, completed_at = excluded.completed_at, completed_by = excluded.completed_by`, [hotelId, year, month, complete, userId]);
  await c.query(`update alert set status = 'closed' where hotel_id = $1 and dedupe_key = $2 and $3`, [hotelId, `${hotelId}:uyr05:${year}-${month}`, complete]);
  return getActuals(c, hotelId, year, month);
}

/** Converted to the reporting currency (F-03) */
async function actualsByMonth(c: Tx, hotelId: string, year: number, cur: string) {
  const rows = (await c.query(`select month, code, amount, currency, fx_rate from actual_line where hotel_id = $1 and year = $2`, [hotelId, year])).rows;
  const done = new Set((await c.query(`select month from actual_month where hotel_id = $1 and year = $2 and complete`, [hotelId, year])).rows.map((r) => r.month as number));
  const by = new Map<number, { exp: Map<string, Decimal>; other: Decimal; missingFx: number; entered: boolean }>();
  for (let m = 1; m <= 12; m++) by.set(m, { exp: new Map(), other: D0, missingFx: 0, entered: false });
  for (const r of rows) {
    const x = by.get(r.month)!;
    x.entered = true;
    // the rate is always 1 EUR = ? TRY (PB-03, as in the budget)
    const amt = r.currency === cur ? new Decimal(r.amount) : !r.fx_rate ? null : r.currency === 'TRY' ? new Decimal(r.amount).div(r.fx_rate) : new Decimal(r.amount).mul(r.fx_rate);
    if (!amt) { x.missingFx++; continue; }
    if (r.code === 'R03') x.other = x.other.add(amt); else x.exp.set(r.code, (x.exp.get(r.code) ?? D0).add(amt));
  }
  return { by, done };
}

// ---------------------------------------------------------------- monthly P&L and forecast (F-05..F-07)
export async function monthlyPnl(c: Tx, hotelId: string, year: number, asOf?: string) {
  const act = await monthlyActuals(c, hotelId, year, asOf);
  const b = await budgetLines(c, hotelId, year);
  const { by, done } = await actualsByMonth(c, hotelId, year, act.currency);
  const today = act.today;
  const months = act.months.map((a, i) => {
    const m = a.month, x = by.get(m)!;
    const bRev = b ? b.at('R01', i) : null, bCom = b ? b.at('R02', i).abs() : null, bOther = b ? b.at('R03', i) : null;
    const bCodes = b ? [...new Set([...EXP_CODES, ...b.expenseCodes])] : [];
    const bExp = b ? bCodes.reduce((s, k) => s.add(b.at(k, i)), D0) : null;
    const bRn = b ? b.at('CAP_SOLD_RN', i) : null;
    const budget = b ? { room_revenue: n(bRev), commission: n(bCom), other_revenue: n(bOther), expenses: n(bExp),
      profit: n(bRev!.sub(bCom!).add(bOther!).sub(bExp!)), sold_rn: bRn!.toNumber() } : null;

    const actExp = [...x.exp.values()].reduce((s, v) => s.add(v), D0);
    const room = new Decimal(a.actual.room_revenue), com = new Decimal(a.actual.commission);
    const actual = {
      room_revenue: n(room), commission: n(com), other_revenue: n(x.other), expenses: x.entered ? n(actExp) : null,
      profit: x.entered ? n(room.sub(com).add(x.other).sub(actExp)) : null, complete: done.has(m), missing_fx: x.missingFx,
      expenses_by_code: Object.fromEntries([...x.exp].map(([k, v]) => [k, n(v)])),
    };

    // F-06
    let fRoom = room, fCom = com, gapRn = 0;
    if (a.status !== 'ended') {
      fRoom = fRoom.add(a.on_the_books.room_revenue); fCom = fCom.add(a.on_the_books.commission);
      if (b && bRn!.gt(0)) {
        const remainingDays = a.status === 'future' ? a.days : a.days - (Number(today.slice(8, 10)) - 1);
        const budgetRnRest = bRn!.mul(remainingDays).div(a.days);
        const gap = Decimal.max(0, budgetRnRest.sub(a.on_the_books.sold_rn));
        gapRn = n(gap, 1)!;
        const adr = bRev!.div(bRn!), comRate = bRev!.isZero() ? D0 : bCom!.div(bRev!);
        fRoom = fRoom.add(gap.mul(adr)); fCom = fCom.add(gap.mul(adr).mul(comRate));
      }
    }
    const fOther = x.other.gt(0) || done.has(m) ? x.other : (bOther ?? D0);
    // entered categories count as actual, the others as budget; custom categories are actual only
    const fExp = done.has(m) ? actExp : [...new Set([...EXP_CODES, ...bCodes])].reduce((s, k) => s.add(x.exp.get(k) ?? (b ? b.at(k, i) : D0)), D0)
      .add([...x.exp].filter(([k]) => !EXP_CODES.includes(k) && !bCodes.includes(k)).reduce((s, [, v]) => s.add(v), D0));
    const forecast = { room_revenue: n(fRoom), commission: n(fCom), other_revenue: n(fOther), expenses: n(fExp),
      profit: n(fRoom.sub(fCom).add(fOther).sub(fExp)), unsold_gap_rn: gapRn,
      basis: a.status === 'ended' ? (done.has(m) ? 'actual' : 'actual_revenue_estimated_expenses') : 'forecast' };
    return { month: m, status: a.status, actual, budget, forecast,
      vs_budget: budget ? { profit: n(new Decimal(forecast.profit!).sub(budget.profit!)), profit_pct: n(div(new Decimal(forecast.profit!).sub(budget.profit!), new Decimal(budget.profit!).abs()), 4) } : null };
  });
  const sum = (f: (m: typeof months[number]) => number | null | undefined) => n(months.reduce((s, m) => s.add(f(m) ?? 0), D0));
  return {
    hotel_id: hotelId, year, currency: act.currency, today, budget_status: b?.status ?? null, budget_version: b?.version ?? null, months,
    year_total: {
      budget: b ? { profit: sum((m) => m.budget?.profit), room_revenue: sum((m) => m.budget?.room_revenue), expenses: sum((m) => m.budget?.expenses) } : null,
      forecast: { profit: sum((m) => m.forecast.profit), room_revenue: sum((m) => m.forecast.room_revenue), expenses: sum((m) => m.forecast.expenses) },
      actual_to_date: { profit: sum((m) => (m.status === 'ended' ? m.actual.profit : null)), room_revenue: sum((m) => m.actual.room_revenue), months_complete: months.filter((m) => m.actual.complete).map((m) => m.month) },
    },
  };
}

// ---------------------------------------------------------------- weekly P&L (F-08)
async function openDays(c: Tx, hotelId: string, from: string, to: string) {
  // a day is open when at least one active room is not closed; a hotel without rooms in the PMS is open every day
  const rows = (await c.query(`select d::date::text as day,
      (select count(*) from room r where r.hotel_id = $1 and r.active) rooms,
      (select count(*) from room_closure rc join room r on r.id = rc.room_id and r.active where rc.hotel_id = $1 and rc.start_date <= d and rc.end_date > d) closed
    from generate_series($2::date, $3::date - 1, interval '1 day') d`, [hotelId, from, to])).rows;
  return new Set(rows.filter((r) => Number(r.rooms) === 0 || Number(r.closed) < Number(r.rooms)).map((r) => r.day as string));
}

export function weekStart(date: string) { const d = new Date(date + 'T00:00:00Z'); return addDays(date, -((d.getUTCDay() + 6) % 7)); }

export async function weeklyPnl(c: Tx, hotelId: string, anyDay: string) {
  const start = weekStart(anyDay), end = addDays(start, 7);
  const h = (await c.query(`select reporting_currency cur, (now() at time zone time_zone)::date::text today from hotel where id = $1`, [hotelId])).rows[0];
  const rev = (await c.query(`select count(*)::int rn, coalesce(sum(coalesce(nr.net_amount, nr.gross_amount)), 0) revenue,
      coalesce(sum(case when r.total > 0 then nr.gross_amount / r.total * coalesce(r.commission, 0) else 0 end), 0) commission
    from night_revenue nr join reservation_room rr on rr.id = nr.reservation_room_id join reservation r on r.id = rr.reservation_id
    where nr.hotel_id = $1 and nr.counts and r.status = 'confirmed' and nr.night >= $2 and nr.night < $3 and nr.night < $4 and nr.currency = $5`, [hotelId, start, end, h.today, h.cur])).rows[0];
  // expenses spread per day (HG-01, HG-02, HG-04)
  const months = new Map<string, { year: number; month: number; days: string[] }>();
  for (let i = 0; i < 7; i++) { const d = addDays(start, i); const k = d.slice(0, 7); if (!months.has(k)) months.set(k, { year: +d.slice(0, 4), month: +d.slice(5, 7), days: [] }); months.get(k)!.days.push(d); }
  let exp = D0, other = D0;
  const parts: Array<{ year: number; month: number; days: number; open_days: number; basis: 'actual' | 'budget'; expenses: number | null }> = [];
  for (const mm of months.values()) {
    const mStart = `${mm.year}-${String(mm.month).padStart(2, '0')}-01`, mEnd = addDays(mStart, daysIn(mm.year, mm.month));
    const open = await openDays(c, hotelId, mStart, mEnd);
    const weekOpen = mm.days.filter((d) => open.has(d)).length;
    const { by, done } = await actualsByMonth(c, hotelId, mm.year, h.cur);
    const b = await budgetLines(c, hotelId, mm.year);
    const x = by.get(mm.month)!;
    const complete = done.has(mm.month);
    const monthExp = complete ? [...x.exp.values()].reduce((s, v) => s.add(v), D0) : b ? [...new Set([...EXP_CODES, ...b.expenseCodes])].reduce((s, k) => s.add(b.at(k, mm.month - 1)), D0) : null;
    const monthOther = complete ? x.other : b ? b.at('R03', mm.month - 1) : D0;
    const share = open.size ? new Decimal(weekOpen).div(open.size) : D0;
    if (monthExp) exp = exp.add(monthExp.mul(share));
    other = other.add(monthOther.mul(share));
    parts.push({ year: mm.year, month: mm.month, days: mm.days.length, open_days: weekOpen, basis: complete ? 'actual' : 'budget', expenses: monthExp ? n(monthExp.mul(share)) : null });
  }
  const room = new Decimal(rev.revenue), com = new Decimal(rev.commission);
  return { week_start: start, week_end: addDays(end, -1), currency: h.cur, complete_days: Math.max(0, Math.min(7, Math.round((Date.parse(h.today) - Date.parse(start)) / 86400000))),
    sold_rn: rev.rn, room_revenue: n(room), commission: n(com), other_revenue: n(other), expenses: n(exp), profit: n(room.sub(com).add(other).sub(exp)),
    expenses_label: 'estimated_spread', parts };
}

// ---------------------------------------------------------------- on the books, last year at the same point (F-09)
export async function otbByDay(c: Tx, hotelId: string, from: string, days: number) {
  const to = addDays(from, days);
  const now = (await c.query(`select n.night::text as day, count(*)::int sold, sum(coalesce(n.net_amount, n.gross_amount)) revenue
    from night_revenue n join reservation_room rr on rr.id = n.reservation_room_id join reservation r on r.id = rr.reservation_id
    where n.hotel_id = $1 and r.status = 'confirmed' and n.counts and n.night >= $2 and n.night < $3 group by 1`, [hotelId, from, to])).rows;
  const ly = (await c.query(`select (n.night + 364)::text as day, count(*)::int sold, sum(coalesce(n.net_amount, n.gross_amount)) revenue
    from night_revenue n join reservation_room rr on rr.id = n.reservation_room_id join reservation r on r.id = rr.reservation_id
    where n.hotel_id = $1 and r.status in ('confirmed', 'cancelled', 'no_show') and r.booked_at <= now() - interval '364 days'
      and (r.cancelled_at is null or r.cancelled_at > now() - interval '364 days') and n.night >= $2::date - 364 and n.night < $3::date - 364 group by 1`, [hotelId, from, to])).rows;
  const history = !!(await c.query(`select 1 from reservation where hotel_id = $1 and booked_at <= now() - interval '364 days' limit 1`, [hotelId])).rowCount;
  const rooms = (await c.query(`select d::date::text as day, (select count(*)::int from room r where r.hotel_id = $1 and r.active) -
      (select count(*)::int from room_closure rc join room r on r.id = rc.room_id and r.active where rc.hotel_id = $1 and rc.start_date <= d and rc.end_date > d) available
    from generate_series($2::date, $3::date - 1, interval '1 day') d`, [hotelId, from, to])).rows;
  const nowBy = new Map(now.map((r) => [r.day, r])), lyBy = new Map(ly.map((r) => [r.day, r]));
  return { has_history: history, days: rooms.map((r) => {
    const a = nowBy.get(r.day), l = lyBy.get(r.day);
    return { day: r.day, available: r.available, sold: a?.sold ?? 0, revenue: n(new Decimal(a?.revenue ?? 0)), occupancy: r.available ? n(new Decimal(a?.sold ?? 0).div(r.available), 4) : null,
      ly_sold: history ? l?.sold ?? 0 : null, ly_revenue: history ? n(new Decimal(l?.revenue ?? 0)) : null };
  }) };
}

// ---------------------------------------------------------------- the day's summary (DSH-01, DSH-02)
export async function dashboard(c: Tx, hotelId: string, financial: boolean) {
  const h = (await c.query(`select name, reporting_currency cur, (now() at time zone time_zone)::date::text today from hotel where id = $1`, [hotelId])).rows[0];
  const t = h.today;
  const ops = (await c.query(`select
      count(*) filter (where r.check_in = $2 and r.status = 'confirmed')::int arrivals,
      count(*) filter (where r.check_in = $2 and r.status = 'confirmed' and r.checked_in_at is not null)::int arrived,
      count(*) filter (where r.check_out = $2 and r.status = 'confirmed')::int departures,
      count(*) filter (where r.check_out = $2 and r.status = 'confirmed' and r.checked_out_at is not null)::int departed,
      count(*) filter (where r.check_in <= $2 and r.check_out > $2 and r.status = 'confirmed')::int staying
    from reservation r where r.hotel_id = $1 and r.check_in <= $2 and r.check_out >= $2`, [hotelId, t])).rows[0];
  const days14 = await otbByDay(c, hotelId, t, 14);
  const todayRow = days14.days[0];
  const alerts = (await c.query(`select id, rule_code, priority, reason, created_at from alert where hotel_id = $1 and status = 'open'
    order by case priority when 'high' then 0 when 'medium' then 1 else 2 end, rule_code, created_at desc limit 5`, [hotelId])).rows;
  const openAlerts = (await c.query(`select count(*)::int n from alert where hotel_id = $1 and status = 'open'`, [hotelId])).rows[0].n;
  let money = null;
  if (financial) {
    const year = +t.slice(0, 4), month = +t.slice(5, 7);
    const pnl = await monthlyPnl(c, hotelId, year);
    const m = pnl.months[month - 1];
    money = {
      currency: pnl.currency, budget_status: pnl.budget_status,
      today_room_revenue: todayRow?.revenue ?? 0,
      month: { month, room_revenue_to_date: m.actual.room_revenue, on_the_books: n(new Decimal(m.forecast.room_revenue ?? 0).sub(m.actual.room_revenue ?? 0)),
        forecast_profit: m.forecast.profit, budget_profit: m.budget?.profit ?? null, vs_budget_pct: m.vs_budget?.profit_pct ?? null },
      year: { year, actual_profit_to_date: pnl.year_total.actual_to_date.profit, forecast_profit: pnl.year_total.forecast.profit, budget_profit: pnl.year_total.budget?.profit ?? null },
    };
  }
  return { hotel: h.name, today: t, updated_at: new Date().toISOString(), ops: { ...ops, occupancy: todayRow?.occupancy ?? null, free: todayRow ? todayRow.available - todayRow.sold : null },
    days14, alerts, open_alerts: openAlerts, money };
}
