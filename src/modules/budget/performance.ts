/**
 * Actuals from the PMS, budget vs actual, and a budget suggestion from last year (ADR-011).
 *
 * Rules (numbered in ADR-011):
 *  P-01 Sold room night = a confirmed reservation's night (night_revenue.counts = true). Cancelled, no-show, hold, expired do not count.
 *  P-02 Room revenue is tax excluded (KPI-02): net_amount; when the tax treatment is unknown the gross amount is used and the
 *       month says how many nights were counted that way.
 *  P-03 Available room nights = rooms × days − closed room nights (KPI-01). Rooms: the hotel's active rooms in the PMS,
 *       or hotel.room_count when the hotel has none (external PMS).
 *  P-04 Revenue in another currency than the hotel's reporting currency is not converted; it is shown apart (K-17 open).
 *  P-05 Commission: the reservation's commission spread over its nights in proportion to night revenue.
 *  P-06 A night before the hotel's today is actual; today and later is "on the books" (OTB).
 *  P-07 Variance only for months that have ended. Rate effect = (actual ADR − budget ADR) × actual RN,
 *       volume effect = (actual RN − budget RN) × budget ADR; the two add up to the room revenue variance.
 *  P-08 Year-end forecast: ended months actual, the rest budget (K-16 open). OTB for the remaining months is shown next to it.
 *  P-09 Budget suggestion: last year's actuals as the starting point, every value tagged with its source ('pms').
 *       Nothing is invented: a month without data has no suggestion.
 */
import { Decimal } from 'decimal.js';
import { tx, type Db, type Tx } from '../../db.js';
import { budgetHotel, BudgetError } from './repository.js';

const D0 = new Decimal(0);
const daysIn = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();
const div = (a: Decimal, b: Decimal) => (b.isZero() ? null : a.div(b));
const n = (d: Decimal | null, dp = 2) => (d == null ? null : Number(d.toDecimalPlaces(dp, Decimal.ROUND_HALF_UP)));

export interface Part { sold_rn: number; room_revenue: number; commission: number }
export interface MonthActual {
  month: number;
  status: 'ended' | 'current' | 'future';
  days: number;
  rooms: number;
  closed_rn: number;
  available_rn: number;
  actual: Part & { occupancy: number | null; adr: number | null; revpar: number | null };
  on_the_books: Part;
  nights_tax_unknown: number;
  other_currency: Array<{ currency: string; sold_rn: number; amount: number }>;
  channels: Array<{ channel: string; sold_rn: number; room_revenue: number; commission: number }>;
}

interface Hotel { id: string; currency: string; room_count: number; today: string; active_rooms: number }

async function hotelInfo(c: Tx, hotelId: string, asOf?: string): Promise<Hotel> {
  const r = await c.query(
    `select h.id, h.reporting_currency currency, h.room_count, coalesce($2::date, (now() at time zone h.time_zone)::date)::text today,
            (select count(*)::int from room where hotel_id = h.id and active) active_rooms
     from hotel h where h.id = $1`, [hotelId, asOf ?? null]);
  if (!r.rowCount) throw new BudgetError('not_found', 'Hotel not found');
  return r.rows[0];
}

/** Monthly actuals and on-the-books for a year (P-01..P-06). */
export async function monthlyActuals(c: Tx, hotelId: string, year: number, asOf?: string) {
  const h = await hotelInfo(c, hotelId, asOf);
  const from = `${year}-01-01`, to = `${year + 1}-01-01`;
  const useRooms = h.active_rooms > 0;
  const rooms = useRooms ? h.active_rooms : h.room_count;

  // P-03: closed room nights of active rooms, per month (closures are [start, end))
  const closed = useRooms ? (await c.query(
    `select extract(month from d)::int m, count(*)::int n
     from room_closure rc join room ro on ro.id = rc.room_id and ro.active
     cross join generate_series(greatest(rc.start_date, $2::date), least(rc.end_date, $3::date) - 1, interval '1 day') d
     where rc.hotel_id = $1 and rc.start_date < $3 and rc.end_date > $2
     group by 1`, [hotelId, from, to])).rows : [];

  // P-01, P-02, P-05, P-06
  const nights = (await c.query(
    `select extract(month from nr.night)::int m, nr.night < $4::date actual, r.channel, nr.currency,
            count(*)::int rn,
            sum(coalesce(nr.net_amount, nr.gross_amount)) revenue,
            count(*) filter (where nr.net_amount is null)::int tax_unknown,
            sum(case when r.total > 0 then nr.gross_amount / r.total * coalesce(r.commission, 0) else 0 end) commission
     from night_revenue nr
     join reservation_room rr on rr.id = nr.reservation_room_id
     join reservation r on r.id = rr.reservation_id
     where nr.hotel_id = $1 and nr.counts and r.status = 'confirmed' and nr.night >= $2 and nr.night < $3
     group by 1, 2, 3, 4`, [hotelId, from, to, h.today])).rows;

  const today = new Date(h.today + 'T00:00:00Z');
  const months: MonthActual[] = [];
  for (let m = 1; m <= 12; m++) {
    const start = new Date(Date.UTC(year, m - 1, 1)), end = new Date(Date.UTC(year, m, 1));
    const status = end <= today ? 'ended' : start > today ? 'future' : 'current';
    const days = daysIn(year, m);
    const closedRn = closed.find((x) => x.m === m)?.n ?? 0;
    const available = Math.max(0, rooms * days - closedRn);
    const acc = { a: { rn: 0, rev: D0, com: D0 }, o: { rn: 0, rev: D0, com: D0 } };
    const other = new Map<string, { rn: number; amt: Decimal }>();
    const channels = new Map<string, { rn: number; rev: Decimal; com: Decimal }>();
    let taxUnknown = 0;
    for (const x of nights.filter((y) => y.m === m)) {
      if (x.currency !== h.currency) { // P-04
        const o = other.get(x.currency) ?? { rn: 0, amt: D0 };
        other.set(x.currency, { rn: o.rn + x.rn, amt: o.amt.add(x.revenue) });
        continue;
      }
      const t = x.actual ? acc.a : acc.o;
      t.rn += x.rn; t.rev = t.rev.add(x.revenue); t.com = t.com.add(x.commission);
      taxUnknown += x.tax_unknown;
      const ch = channels.get(x.channel) ?? { rn: 0, rev: D0, com: D0 };
      channels.set(x.channel, { rn: ch.rn + x.rn, rev: ch.rev.add(x.revenue), com: ch.com.add(x.commission) });
    }
    const avail = new Decimal(available);
    months.push({
      month: m, status, days, rooms, closed_rn: closedRn, available_rn: available,
      actual: {
        sold_rn: acc.a.rn, room_revenue: n(acc.a.rev)!, commission: n(acc.a.com)!,
        occupancy: n(div(new Decimal(acc.a.rn), avail), 4), adr: n(div(acc.a.rev, new Decimal(acc.a.rn))), revpar: n(div(acc.a.rev, avail)),
      },
      on_the_books: { sold_rn: acc.o.rn, room_revenue: n(acc.o.rev)!, commission: n(acc.o.com)! },
      nights_tax_unknown: taxUnknown,
      other_currency: [...other].map(([currency, v]) => ({ currency, sold_rn: v.rn, amount: n(v.amt)! })),
      channels: [...channels].sort((a, b) => b[1].rn - a[1].rn)
        .map(([channel, v]) => ({ channel, sold_rn: v.rn, room_revenue: n(v.rev)!, commission: n(v.com)! })),
    });
  }
  return { hotel_id: hotelId, year, currency: h.currency, today: h.today, rooms, rooms_from: useRooms ? 'pms_rooms' : 'hotel_room_count', months };
}

export async function performance(db: Db, hotelId: string, year: number, asOf?: string) {
  return tx(db, [hotelId], (c) => monthlyActuals(c, hotelId, year, asOf));
}

type Lines = Record<string, { months: (number | null)[]; year: number | null }>;

/** Budget vs actual for the budget's active version (P-07, P-08). */
export async function budgetVariance(db: Db, budgetId: string, asOf?: string) {
  const hotelId = await budgetHotel(db, budgetId);
  return tx(db, [hotelId], async (c) => {
    const v = (await c.query(
      `select b.year, v.number, v.status, v.reporting_currency, v.result from budget b join budget_version v on v.budget_id = b.id
       where b.id = $1 and v.status in ('draft','approved')`, [budgetId])).rows[0];
    if (!v) throw new BudgetError('not_found', 'Budget not found');
    const act = await monthlyActuals(c, hotelId, v.year, asOf);
    const L: Lines = v.result.lines;
    const val = (key: string, i: number) => new Decimal(L[key]?.months[i] ?? 0);

    let fRn = 0, fRev = D0, bRnY = 0, bRevY = D0, otbRn = 0, otbRev = D0;
    const months = act.months.map((a, i) => {
      const bRn = val('CAP_SOLD_RN', i).toNumber(), bRev = val('R01', i), bAvail = val('CAP_AVAILABLE_RN', i);
      const bAdr = div(bRev, new Decimal(bRn));
      bRnY += bRn; bRevY = bRevY.add(bRev);
      const budget = { sold_rn: bRn, room_revenue: n(bRev), available_rn: bAvail.toNumber(), occupancy: n(div(new Decimal(bRn), bAvail), 4), adr: n(bAdr) };
      let variance = null;
      if (a.status === 'ended') {
        const aRn = new Decimal(a.actual.sold_rn), aRev = new Decimal(a.actual.room_revenue), aAdr = div(aRev, aRn);
        const rate = aAdr && bAdr ? aAdr.sub(bAdr).mul(aRn) : D0;
        const volume = bAdr ? aRn.sub(bRn).mul(bAdr) : aRev; // no budgeted sales: all of it is volume
        variance = {
          room_revenue: n(aRev.sub(bRev)), room_revenue_pct: n(div(aRev.sub(bRev), bRev), 4),
          sold_rn: aRn.toNumber() - bRn, occupancy_pts: a.actual.occupancy != null && budget.occupancy != null ? n(new Decimal(a.actual.occupancy).sub(budget.occupancy).mul(100), 1) : null,
          adr: aAdr && bAdr ? n(aAdr.sub(bAdr)) : null,
          rate_effect: n(rate), volume_effect: n(volume),
        };
        fRn += a.actual.sold_rn; fRev = fRev.add(a.actual.room_revenue);
      } else {
        fRn += bRn; fRev = fRev.add(bRev);
        otbRn += a.actual.sold_rn + a.on_the_books.sold_rn;
        otbRev = otbRev.add(a.actual.room_revenue).add(a.on_the_books.room_revenue);
      }
      const pace = a.status === 'ended' ? null : {
        sold_rn: a.actual.sold_rn + a.on_the_books.sold_rn,
        room_revenue: n(new Decimal(a.actual.room_revenue).add(a.on_the_books.room_revenue)),
        of_budget_pct: n(div(new Decimal(a.actual.room_revenue).add(a.on_the_books.room_revenue), bRev), 4),
      };
      return { month: a.month, status: a.status, budget, actual: a.actual, pace, variance, nights_tax_unknown: a.nights_tax_unknown, other_currency: a.other_currency };
    });
    const ended = months.filter((m) => m.variance);
    const sum = (k: 'room_revenue' | 'rate_effect' | 'volume_effect') => n(ended.reduce((s, m) => s.add(m.variance![k] ?? 0), D0));
    return {
      budget_id: budgetId, year: v.year, version: v.number, version_status: v.status, currency: v.reporting_currency, today: act.today,
      months,
      year_to_date: ended.length ? {
        months: ended.map((m) => m.month),
        budget_room_revenue: n(ended.reduce((s, m) => s.add(m.budget.room_revenue ?? 0), D0)),
        actual_room_revenue: n(ended.reduce((s, m) => s.add(m.actual.room_revenue), D0)),
        variance: sum('room_revenue'), rate_effect: sum('rate_effect'), volume_effect: sum('volume_effect'),
      } : null,
      forecast: {
        rule: 'P-08', // ended months actual, the rest budget; K-16 open
        sold_rn: fRn, room_revenue: n(fRev), budget_sold_rn: bRnY, budget_room_revenue: n(bRevY),
        vs_budget: n(fRev.sub(bRevY)), vs_budget_pct: n(div(fRev.sub(bRevY), bRevY), 4),
        remaining_on_the_books: { sold_rn: otbRn, room_revenue: n(otbRev) },
      },
      warnings: [
        ...(months.some((m) => m.nights_tax_unknown) ? ['tax_unknown'] : []),
        ...(months.some((m) => m.other_currency.length) ? ['other_currency_not_converted'] : []),
      ],
    };
  });
}

/** Budget suggestion for `year` from the PMS's previous year (P-09). Same shape as the budget body, plus sources. */
export async function budgetSuggestion(db: Db, hotelId: string, year: number, asOf?: string) {
  return tx(db, [hotelId], async (c) => {
    const prev = await monthlyActuals(c, hotelId, year - 1, asOf);
    const totalRn = prev.months.reduce((s, m) => s + m.actual.sold_rn, 0);
    const months = prev.months.map((m) => {
      const known = m.status === 'ended' && m.actual.sold_rn > 0;
      const days = daysIn(year, m.month);
      return {
        month: m.month,
        open_days: known ? days : null,
        closed_room_nights: known ? Math.round(m.closed_rn * days / m.days) : null,
        occupancy: known ? m.actual.occupancy : null,
        adr: known ? m.actual.adr : null,
        source: known ? 'pms' : null,
        note: m.status !== 'ended' ? 'month_not_ended' : known ? null : 'no_sales_last_year',
      };
    });
    const ch = new Map<string, { rn: number; rev: Decimal; com: Decimal }>();
    for (const m of prev.months) {
      if (m.status !== 'ended') continue;
      for (const x of m.channels) {
        const o = ch.get(x.channel) ?? { rn: 0, rev: D0, com: D0 };
        ch.set(x.channel, { rn: o.rn + x.sold_rn, rev: o.rev.add(x.room_revenue), com: o.com.add(x.commission) });
      }
    }
    const revY = [...ch.values()].reduce((s, x) => s.add(x.rev), D0);
    const channels = [...ch].sort((a, b) => b[1].rev.cmp(a[1].rev)).map(([name, x]) => ({
      name, share: n(div(x.rev, revY), 4), commission: n(div(x.com, x.rev), 4), source: 'pms',
    }));
    const hotel = (await c.query('select name, room_count, reporting_currency from hotel where id = $1', [hotelId])).rows[0];
    return {
      hotel_id: hotelId, year, based_on_year: year - 1, currency: prev.currency, has_history: totalRn > 0,
      rooms: prev.rooms, months, channels,
      // what the budget calculation uses (the hotel record), for a live preview that matches the saved result
      hotel: { name: hotel.name, room_count: hotel.room_count, reporting_currency: hotel.reporting_currency },
      // Expenses, the owner's target and next year's assumptions are not in the PMS: entered by Cenk (K-01, K-02)
      not_from_pms: ['expenses', 'profit_target', 'adr_change', 'inflation', 'budget_fx_rate', 'other_revenue'],
    };
  });
}

