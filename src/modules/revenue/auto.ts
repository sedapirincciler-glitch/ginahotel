/**
 * Rule-based automatic pricing (ADR-022). The shown name is the hotel's choice (K-48); in code it is "auto_apply".
 * Off by default. When the owner turns it on, a pending recommendation is applied without approval only if every
 * guard holds; otherwise it stays pending for a person. Rules:
 *  AA-01 The move is the owner's own step: price × (1 + step_up%) or × (1 − step_down%), rounded to whole units,
 *        and clamped to the plan's floor and ceiling. A plan without BOTH floor and ceiling is never changed.
 *  AA-02 Never within the next `skip_days` days, never on an excluded date, never on a locked price.
 *  AA-03 Only recommendations with confidence ≥ `min_confidence`; a move smaller than `min_change` is not sent.
 *  AA-04 It goes through the same path as a person's decision (channels, UYR-08 clock), marked auto, so the same
 *        3-day rest applies (RV-07b) and the history shows it.
 *  AA-05 Any applied price can be undone while the price is still the applied one; undo puts back the replaced price.
 *  AA-06 Every settings change is logged; exclusions and locks record who made them.
 */
import { Decimal } from 'decimal.js';
import { tx, type Db, type Tx } from '../../db.js';
import { setRates } from '../pms/setup.js';
import { RevenueError, generate, hotelToday } from './revenue.js';

export const AUTO_DEFAULTS = { auto_apply: false, step_up_pct: 5, step_down_pct: 5, min_change: 2, min_confidence: 0.65, skip_days: 1 };
type Settings = typeof AUTO_DEFAULTS;
const KEYS = Object.keys(AUTO_DEFAULTS) as (keyof Settings)[];
const LIMITS: Record<string, [number, number]> = { step_up_pct: [0.5, 30], step_down_pct: [0.5, 30], min_change: [0, 10000], min_confidence: [0.5, 0.9], skip_days: [0, 30] };
const addDays = (d: string, n: number) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

export async function settings(c: Tx, hotelId: string): Promise<Settings> {
  const r = (await c.query(`select auto_apply, step_up_pct::float8 step_up_pct, step_down_pct::float8 step_down_pct, min_change::float8 min_change,
    min_confidence::float8 min_confidence, skip_days from revenue_setting where hotel_id = $1`, [hotelId])).rows[0];
  return { ...AUTO_DEFAULTS, ...(r ?? {}) };
}

export async function overview(c: Tx, hotelId: string) {
  const today = await hotelToday(c, hotelId);
  const s = await settings(c, hotelId);
  const exclusions = (await c.query(`select id, start_date::text start_date, end_date::text end_date, note from auto_exclusion where hotel_id = $1 and end_date >= $2 order by start_date`, [hotelId, today])).rows;
  const unbounded = (await c.query(`select rp.id, rp.code, rp.name, rt.name room_type from rate_plan rp join room_type rt on rt.id = rp.room_type_id
    where rp.hotel_id = $1 and rp.active and (rp.price_floor is null or rp.price_ceiling is null) order by rt.name, rp.code`, [hotelId])).rows;
  // readiness: how often the owner agreed with the recommendations (decided by a person, last 90 days)
  const r = (await c.query(`select count(*) filter (where status = 'accepted')::int accepted, count(*) filter (where status = 'rejected')::int rejected
    from rate_recommendation where hotel_id = $1 and not auto and status in ('accepted', 'rejected') and decided_at > now() - interval '90 days'`, [hotelId])).rows[0];
  const auto = (await c.query(`select count(*) filter (where undone_at is null)::int applied, count(*) filter (where undone_at is not null)::int undone
    from rate_recommendation where hotel_id = $1 and auto and decided_at > now() - interval '30 days'`, [hotelId])).rows[0];
  const decided = r.accepted + r.rejected;
  return { settings: s, defaults: AUTO_DEFAULTS, exclusions, plans_without_bounds: unbounded,
    readiness: { decided, accepted: r.accepted, rejected: r.rejected, agreement: decided ? Math.round((r.accepted / decided) * 1000) / 1000 : null },
    last_30_days: auto };
}

export async function saveSettings(c: Tx, hotelId: string, patch: Partial<Settings>, userId: string) {
  const cur = await settings(c, hotelId);
  const next = { ...cur };
  for (const k of KEYS) {
    if (patch[k] === undefined) continue;
    if (k === 'auto_apply') { if (typeof patch.auto_apply !== 'boolean') throw new RevenueError('invalid_request', 'auto_apply must be true or false'); next.auto_apply = patch.auto_apply; continue; }
    const v = Number(patch[k]);
    const [lo, hi] = LIMITS[k];
    if (!Number.isFinite(v) || v < lo || v > hi || (k === 'skip_days' && !Number.isInteger(v))) throw new RevenueError('invalid_request', `${k} must be between ${lo} and ${hi}`, { key: k, min: lo, max: hi });
    (next as any)[k] = v;
  }
  await c.query(`insert into revenue_setting (hotel_id, auto_apply, step_up_pct, step_down_pct, min_change, min_confidence, skip_days, updated_by) values ($1,$2,$3,$4,$5,$6,$7,$8)
    on conflict (hotel_id) do update set auto_apply = excluded.auto_apply, step_up_pct = excluded.step_up_pct, step_down_pct = excluded.step_down_pct,
      min_change = excluded.min_change, min_confidence = excluded.min_confidence, skip_days = excluded.skip_days, updated_by = excluded.updated_by, updated_at = now()`,
    [hotelId, next.auto_apply, next.step_up_pct, next.step_down_pct, next.min_change, next.min_confidence, next.skip_days, userId]);
  for (const k of KEYS) if (String(cur[k]) !== String(next[k]))
    await c.query(`insert into revenue_setting_event (hotel_id, key, old_value, new_value, user_id) values ($1,$2,$3,$4,$5)`, [hotelId, k, String(cur[k]), String(next[k]), userId]);
  return overview(c, hotelId);
}

export async function addExclusion(c: Tx, hotelId: string, x: { start_date: string; end_date: string; note?: string }, userId: string) {
  if (!(x.end_date >= x.start_date)) throw new RevenueError('invalid_request', 'The end must not be before the start');
  if ((Date.parse(x.end_date) - Date.parse(x.start_date)) / 86400000 > 400) throw new RevenueError('invalid_request', 'At most 400 days');
  return (await c.query(`insert into auto_exclusion (hotel_id, start_date, end_date, note, created_by) values ($1,$2,$3,$4,$5) returning id`,
    [hotelId, x.start_date, x.end_date, x.note?.slice(0, 120) ?? null, userId])).rows[0];
}
export async function deleteExclusion(c: Tx, hotelId: string, id: string) {
  if (!(await c.query(`delete from auto_exclusion where id = $1 and hotel_id = $2`, [id, hotelId])).rowCount) throw new RevenueError('not_found', 'Not found');
}
export async function setLock(c: Tx, hotelId: string, ratePlanId: string, days: string[], locked: boolean, userId: string) {
  if (!days.length || days.length > 400) throw new RevenueError('invalid_request', 'Give 1 to 400 days');
  if (!(await c.query(`select 1 from rate_plan where id = $1 and hotel_id = $2`, [ratePlanId, hotelId])).rowCount) throw new RevenueError('not_found', 'Rate plan not found');
  if (locked) await c.query(`insert into rate_lock (hotel_id, rate_plan_id, day, locked_by) select $1, $2, d::date, $4 from unnest($3::date[]) d on conflict do nothing`, [hotelId, ratePlanId, days, userId]);
  else await c.query(`delete from rate_lock where rate_plan_id = $1 and day = any($2::date[])`, [ratePlanId, days]);
  return { rate_plan_id: ratePlanId, days: days.length, locked };
}
export async function locks(c: Tx, hotelId: string, from: string, days: number) {
  return { locks: (await c.query(`select rate_plan_id, day::text as day from rate_lock where hotel_id = $1 and day >= $2 and day < $3 order by day`, [hotelId, from, addDays(from, days)])).rows };
}

/** AA-01..AA-04. Runs after the recommendations are refreshed; returns what it changed and why the rest waited. */
export async function autoApply(c: Tx, hotelId: string) {
  const s = await settings(c, hotelId);
  if (!s.auto_apply) return { applied: 0, waiting: 0, reasons: {} as Record<string, number> };
  const today = await hotelToday(c, hotelId);
  const recs = (await c.query(`select x.id, x.rate_plan_id, x.day::text as day, x.direction, x.confidence::float8 confidence,
      rp.price_floor::float8 floor, rp.price_ceiling::float8 ceiling,
      (select dr.price::float8 from daily_rate dr where dr.rate_plan_id = x.rate_plan_id and dr.day = x.day) price,
      exists (select 1 from rate_lock l where l.rate_plan_id = x.rate_plan_id and l.day = x.day) locked,
      exists (select 1 from auto_exclusion e where e.hotel_id = x.hotel_id and x.day between e.start_date and e.end_date) excluded
    from rate_recommendation x join rate_plan rp on rp.id = x.rate_plan_id
    where x.hotel_id = $1 and x.status = 'pending' order by x.day for update of x`, [hotelId])).rows;
  const reasons: Record<string, number> = {};
  const wait = (k: string) => { reasons[k] = (reasons[k] ?? 0) + 1; };
  let applied = 0;
  const firstDay = addDays(today, s.skip_days);
  for (const r of recs) {
    if (r.day < firstDay) { wait('too_soon'); continue; }
    if (r.excluded) { wait('excluded'); continue; }
    if (r.locked) { wait('locked'); continue; }
    if (r.floor == null || r.ceiling == null) { wait('no_bounds'); continue; }
    if (r.confidence < s.min_confidence) { wait('low_confidence'); continue; }
    if (r.price == null) { wait('no_price'); continue; }
    const f = r.direction === 'increase' ? 1 + s.step_up_pct / 100 : 1 - s.step_down_pct / 100;
    let p = new Decimal(r.price).mul(f).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
    p = Math.min(r.ceiling, Math.max(r.floor, p));
    if (Math.abs(p - r.price) < Math.max(s.min_change, 0.01)) { wait('too_small'); continue; }
    if (r.direction === 'increase' ? p <= r.price : p >= r.price) { wait('at_bound'); continue; }
    await setRates(c, hotelId, r.rate_plan_id, { from: r.day, to: r.day, price: p.toFixed(2) });
    await c.query(`update rate_recommendation set status = 'accepted', auto = true, applied_price = $2, current_price = $3, decided_at = now(), decision_note = 'auto', updated_at = now() where id = $1`,
      [r.id, p, r.price]);
    applied++;
  }
  return { applied, waiting: recs.length - applied, reasons };
}

/** AA-05 */
export async function undo(c: Tx, hotelId: string, id: string, userId: string) {
  const r = (await c.query(`select x.rate_plan_id, x.day::text as day, x.status, x.undone_at, x.applied_price::float8 applied, x.current_price::float8 previous,
      (select dr.price::float8 from daily_rate dr where dr.rate_plan_id = x.rate_plan_id and dr.day = x.day) price
    from rate_recommendation x where x.id = $1 and x.hotel_id = $2 for update of x`, [id, hotelId])).rows[0];
  if (!r) throw new RevenueError('not_found', 'Not found');
  if (r.status !== 'accepted' || r.undone_at || r.previous == null) throw new RevenueError('not_pending', 'Nothing to undo');
  if (r.price !== r.applied) throw new RevenueError('price_changed', 'The price has changed since; set it by hand', { price: r.price, applied: r.applied });
  await setRates(c, hotelId, r.rate_plan_id, { from: r.day, to: r.day, price: r.previous.toFixed(2) });
  await c.query(`update rate_recommendation set undone_at = now(), undone_by = $2, updated_at = now() where id = $1`, [id, userId]);
  return { id, price: r.previous };
}

/** Refresh the recommendations, then let the automatic mode act on them if it is on. */
export async function refresh(c: Tx, hotelId: string) {
  const g = await generate(c, hotelId);
  return { ...g, auto: await autoApply(c, hotelId) };
}

/** Worker: once a day per hotel with the Revenue module (RV-07). */
export async function runRecommendations(db: Db) {
  const hotels = (await db.query(`select hotel_id from hotel_module where module = 'revenue'`)).rows.map((r) => r.hotel_id as string);
  let created = 0, applied = 0;
  for (const h of hotels) { const r = await tx(db, [h], (c) => refresh(c, h)); created += r.created; applied += r.auto.applied; }
  return { hotels: hotels.length, created, applied };
}
