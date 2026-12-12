/**
 * Rule-based alerts (spec A2.3, UYR-01..05 and UYR-08; ADR-020). Rules:
 *  UYR-K1 Thresholds have defaults and can be changed per hotel by owners and consultants; every change is logged.
 *  UYR-K4 A rule's alert closes by itself when its trigger is gone at the next run.
 *  UYR-K5 UYR-02 and UYR-04 do not fire without last year's data (F-09).
 *  The worker runs the rules every hour for hotels with the Budget module (UYR-01..05) or Light PMS (UYR-02, UYR-04, UYR-08).
 */
import { Decimal } from 'decimal.js';
import type { Db, Tx } from '../../db.js';
import { tx } from '../../db.js';
import { monthlyPnl, otbByDay } from './finance.js';

export const DEFAULTS: Record<string, Record<string, number>> = {
  'UYR-01': { hours: 6 },
  'UYR-02': { days: 3, rooms: 3 },
  'UYR-03': { pct: 5 },
  'UYR-04': { days: 30, pct: 10 },
  'UYR-05': { day_of_month: 10 },
  'UYR-08': { days_unchanged: 14, horizon_days: 30 },
};

export async function thresholds(c: Tx, hotelId: string) {
  const rows = (await c.query('select rule, key, value::float8 v from alert_threshold where hotel_id = $1', [hotelId])).rows;
  const out = structuredClone(DEFAULTS);
  for (const r of rows) if (out[r.rule] && r.key in out[r.rule]) out[r.rule][r.key] = r.v;
  return out;
}

export async function setThreshold(c: Tx, hotelId: string, rule: string, key: string, value: number, userId: string) {
  if (!DEFAULTS[rule] || !(key in DEFAULTS[rule])) throw new Error('unknown threshold');
  const old = (await thresholds(c, hotelId))[rule][key];
  await c.query(`insert into alert_threshold (hotel_id, rule, key, value, updated_by) values ($1,$2,$3,$4,$5)
    on conflict (hotel_id, rule, key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now()`, [hotelId, rule, key, value, userId]);
  await c.query('insert into alert_threshold_event (hotel_id, rule, key, old_value, new_value, user_id) values ($1,$2,$3,$4,$5,$6)', [hotelId, rule, key, old, value, userId]);
  return thresholds(c, hotelId);
}

type Fired = { rule: string; key: string; priority: 'high' | 'medium'; message: string; reason: Record<string, unknown> };

/** Evaluates the rules for one hotel; opens new alerts, closes the ones whose trigger is gone (UYR-K4). */
export async function evaluate(c: Tx, hotelId: string) {
  const th = await thresholds(c, hotelId);
  const mods = new Set((await c.query('select module from hotel_module where hotel_id = $1', [hotelId])).rows.map((r) => r.module));
  const h = (await c.query(`select booking_source, (now() at time zone time_zone)::date::text today from hotel where id = $1`, [hotelId])).rows[0];
  const today: string = h.today;
  const fired: Fired[] = [];

  // UYR-01: data from an external PMS stopped (only hotels that keep reservations in another PMS)
  if (h.booking_source === 'external_pms') {
    const c1 = (await c.query(`select id, last_success_at from integration_connection where hotel_id = $1 and domain = 'pms' and status <> 'paused'
      and (last_success_at is null or last_success_at < now() - make_interval(hours => $2::int))`, [hotelId, th['UYR-01'].hours])).rows;
    for (const x of c1) fired.push({ rule: 'UYR-01', key: `uyr01:${x.id}`, priority: 'high', message: 'No data from the PMS for a while.', reason: { hours: th['UYR-01'].hours, last: x.last_success_at } });
  }

  // UYR-02 and UYR-04 need last year (UYR-K5)
  if (mods.has('pms') || mods.has('budget')) {
    const near = await otbByDay(c, hotelId, today, Math.max(th['UYR-02'].days, th['UYR-04'].days));
    if (near.has_history) {
      for (const d of near.days.slice(0, th['UYR-02'].days)) {
        const behind = (d.ly_sold ?? 0) - d.sold;
        if (behind >= th['UYR-02'].rooms) fired.push({ rule: 'UYR-02', key: `uyr02:${d.day}`, priority: 'high', message: 'Empty rooms soon: behind last year.', reason: { day: d.day, sold: d.sold, ly_sold: d.ly_sold, behind } });
      }
      const span = near.days.slice(0, th['UYR-04'].days);
      const rev = span.reduce((s, d) => s.add(d.revenue ?? 0), new Decimal(0)), ly = span.reduce((s, d) => s.add(d.ly_revenue ?? 0), new Decimal(0));
      if (ly.gt(0) && rev.sub(ly).div(ly).mul(100).lt(-th['UYR-04'].pct))
        fired.push({ rule: 'UYR-04', key: 'uyr04', priority: 'medium', message: 'Bookings are slower than last year.', reason: { days: th['UYR-04'].days, revenue: rev.toFixed(2), ly_revenue: ly.toFixed(2), pct: rev.sub(ly).div(ly).mul(100).toFixed(1) } });
    }
  }

  if (mods.has('budget')) {
    const year = +today.slice(0, 4), month = +today.slice(5, 7);
    // UYR-03: month-end profit forecast below budget
    const pnl = await monthlyPnl(c, hotelId, year);
    const m = pnl.months[month - 1];
    if (m.budget && m.forecast.profit != null && m.budget.profit != null) {
      const b = new Decimal(m.budget.profit), f = new Decimal(m.forecast.profit);
      if (b.gt(0) && f.lt(b.mul(1 - th['UYR-03'].pct / 100)))
        fired.push({ rule: 'UYR-03', key: `uyr03:${year}-${month}`, priority: 'high', message: 'Month-end profit forecast below budget.', reason: { year, month, forecast: f.toFixed(2), budget: b.toFixed(2), pct: f.sub(b).div(b).mul(100).toFixed(1) } });
    }
    // UYR-05: last month's expenses not in by the given day
    if (+today.slice(8, 10) > th['UYR-05'].day_of_month) {
      const pm = month === 1 ? 12 : month - 1, py = month === 1 ? year - 1 : year;
      const hadBudget = !!(await c.query(`select 1 from budget where hotel_id = $1 and year = $2`, [hotelId, py])).rowCount;
      const complete = !!(await c.query(`select 1 from actual_month where hotel_id = $1 and year = $2 and month = $3 and complete`, [hotelId, py, pm])).rowCount;
      if (hadBudget && !complete) fired.push({ rule: 'UYR-05', key: `uyr05:${py}-${pm}`, priority: 'medium', message: "Last month's expenses are not entered yet.", reason: { year: py, month: pm } });
    }
  }

  // UYR-08: a price unchanged for a long time while bookings differ from last year
  if (mods.has('pms')) {
    const t8 = th['UYR-08'];
    const stale = (await c.query(`select rp.id, rp.code, rt.name room_type, min(dr.day)::text first_day, count(*)::int days
      from daily_rate dr join rate_plan rp on rp.id = dr.rate_plan_id and rp.active join room_type rt on rt.id = rp.room_type_id
      where dr.hotel_id = $1 and dr.day >= $2::date and dr.day < $2::date + $3::int and dr.price is not null and dr.price_changed_at < now() - make_interval(days => $4::int)
      group by rp.id, rp.code, rt.name`, [hotelId, today, t8.horizon_days, t8.days_unchanged])).rows;
    if (stale.length) {
      const otb = await otbByDay(c, hotelId, today, t8.horizon_days);
      const diff = otb.has_history ? otb.days.reduce((s, d) => s + Math.abs(d.sold - (d.ly_sold ?? 0)), 0) : 0;
      if (otb.has_history && diff > 0)
        for (const s of stale) fired.push({ rule: 'UYR-08', key: `uyr08:${s.id}`, priority: 'medium', message: 'A price has not changed for a long time.', reason: { rate_plan: s.code, room_type: s.room_type, days: t8.days_unchanged } });
    }
  }

  for (const f of fired) await c.query(
    `insert into alert (hotel_id, rule_code, priority, dedupe_key, message, reason) values ($1,$2,$3,$4,$5,$6)
     on conflict (dedupe_key) do update set status = 'open', reason = excluded.reason, message = excluded.message`,
    [hotelId, f.rule, f.priority, `${hotelId}:${f.key}`, f.message, JSON.stringify(f.reason)]);
  // UYR-K4
  const keys = fired.map((f) => `${hotelId}:${f.key}`);
  const closed = (await c.query(`update alert set status = 'closed' where hotel_id = $1 and status = 'open' and rule_code like 'UYR-%' and not (dedupe_key = any($2::text[])) returning id`, [hotelId, keys])).rowCount;
  return { fired: fired.map((f) => f.rule), closed };
}

/** Worker: every hotel with Budget or Light PMS */
export async function runAlertRules(db: Db) {
  const hotels = (await db.query(`select distinct hotel_id from hotel_module where module in ('budget', 'pms')`)).rows.map((r) => r.hotel_id as string);
  let fired = 0;
  for (const h of hotels) fired += (await tx(db, [h], (c) => evaluate(c, h))).fired.length;
  return fired;
}
