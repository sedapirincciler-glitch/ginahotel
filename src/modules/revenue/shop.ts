/**
 * Competitor price scanning through a licensed provider (ADR-023). Rules:
 *  RV-09 A competitor price older than 72 hours is not used by the recommendations (rates move during the day);
 *        the screens mark it "old". Entered-by-hand prices follow the same rule.
 *  RV-10 A scan (button or schedule) asks the provider for the active competitor set, 60 days ahead. A price that
 *        moved by 10% or more counts as "changed"; if any changed, the pricing engine runs right away.
 *  RV-11 Without an active provider connection the scan is refused with "no_provider"; nothing is collected from OTAs.
 *  RV-12 Scheduled scans run every 3, 6, 12 or 24 hours as the hotel chooses (null = only by button).
 *        A failed scan is logged and raises INT-JOB-FAILED like any integration job; the old prices stay.
 */
import type { Db, Tx } from '../../db.js';
import { tx } from '../../db.js';
import { get as getProvider } from '../../integration/registry.js';
import type { RateShopper } from '../../integration/contracts/rate-shopping.js';
import { RevenueError, hotelToday } from './revenue.js';
import { refresh } from './auto.js';

export const SHOP = { maxAgeHours: 72, horizon: 60, changedPct: 10 };

async function connection(c: Tx, hotelId: string) {
  return (await c.query(`select id, provider, name from integration_connection where hotel_id = $1 and domain = 'competitor_rates' and status = 'active' order by created_at desc limit 1`, [hotelId])).rows[0] as { id: string; provider: string; name: string } | undefined;
}

export async function shopStatus(c: Tx, hotelId: string) {
  const conn = await connection(c, hotelId);
  const last = (await c.query(`select started_at, trigger, rates, changed, error from competitor_shop where hotel_id = $1 order by started_at desc limit 1`, [hotelId])).rows[0] ?? null;
  const every = (await c.query(`select shop_every_hours from revenue_setting where hotel_id = $1`, [hotelId])).rows[0]?.shop_every_hours ?? null;
  return { provider: conn?.provider ?? null, provider_name: conn?.name ?? null, connected: !!conn, last, every_hours: every, max_age_hours: SHOP.maxAgeHours };
}

export async function setShopSchedule(c: Tx, hotelId: string, every: number | null, userId: string) {
  if (every != null && ![3, 6, 12, 24].includes(every)) throw new RevenueError('invalid_request', 'Every 3, 6, 12 or 24 hours');
  const old = (await c.query(`select shop_every_hours from revenue_setting where hotel_id = $1`, [hotelId])).rows[0]?.shop_every_hours ?? null;
  await c.query(`insert into revenue_setting (hotel_id, shop_every_hours, updated_by) values ($1,$2,$3)
    on conflict (hotel_id) do update set shop_every_hours = excluded.shop_every_hours, updated_by = excluded.updated_by, updated_at = now()`, [hotelId, every, userId]);
  if (old !== every) await c.query(`insert into revenue_setting_event (hotel_id, key, old_value, new_value, user_id) values ($1,'shop_every_hours',$2,$3,$4)`, [hotelId, String(old), String(every), userId]);
  return shopStatus(c, hotelId);
}

/** RV-10, RV-11. Returns what changed; runs the engine when prices moved. */
export async function shopNow(c: Tx, hotelId: string, trigger: 'manual' | 'schedule', userId: string | null) {
  const conn = await connection(c, hotelId);
  if (!conn) throw new RevenueError('no_provider', 'No competitor price provider is connected');
  const today = await hotelToday(c, hotelId);
  const comps = (await c.query(`select id, name, external_id from competitor where hotel_id = $1 and active order by name`, [hotelId])).rows;
  if (!comps.length) throw new RevenueError('invalid_request', 'Add competitors first');
  const cur = (await c.query(`select reporting_currency from hotel where id = $1`, [hotelId])).rows[0].reporting_currency;
  const log = (await c.query(`insert into competitor_shop (hotel_id, connection_id, trigger, user_id) values ($1,$2,$3,$4) returning id`, [hotelId, conn.id, trigger, userId])).rows[0].id;
  let result;
  try {
    result = await getProvider<RateShopper>('competitor_rates', conn.provider).shop({ competitors: comps, from: today, days: SHOP.horizon, currency: cur, adults: 2 });
  } catch (e) {
    const msg = String((e as Error)?.message ?? e).slice(0, 300);
    await c.query(`update competitor_shop set error = $2 where id = $1`, [log, msg]);
    await c.query(`insert into alert (hotel_id, rule_code, priority, dedupe_key, message, reason) values ($1,'INT-JOB-FAILED','medium',$2,$3,$4) on conflict (dedupe_key) do nothing`,
      [hotelId, `${hotelId}:shop:${today}`, 'Competitor price scan failed', { connection: conn.id, error: msg }]);
    // not thrown: the log row and the alert must stay, and the schedule must not retry at once (RV-12)
    return { ok: false as const, error: msg, rates: 0, changed: 0, engine_ran: false, engine: null };
  }
  const known = new Set(comps.map((x) => x.id));
  const before = new Map((await c.query(`select competitor_id || '|' || day::text k, price::float8 p from competitor_rate where hotel_id = $1 and day >= $2`, [hotelId, today])).rows.map((r) => [r.k, r.p]));
  let saved = 0, changed = 0;
  for (const r of result.rates) {
    if (!known.has(r.competitor_id) || !/^\d{4}-\d{2}-\d{2}$/.test(r.day)) continue;
    if (r.price == null || !(r.price > 0)) {
      // sold out or no price: the old price would mislead, so it goes
      await c.query(`delete from competitor_rate where competitor_id = $1 and day = $2`, [r.competitor_id, r.day]);
      continue;
    }
    const old = before.get(`${r.competitor_id}|${r.day}`);
    if (old != null && Math.abs(r.price - old) / old * 100 >= SHOP.changedPct) changed++;
    await c.query(`insert into competitor_rate (hotel_id, competitor_id, day, price, currency, source, entered_by) values ($1,$2,$3,$4,$5,'provider',null)
      on conflict (competitor_id, day) do update set price = excluded.price, currency = excluded.currency, source = 'provider', entered_by = null, entered_at = now()`,
      [hotelId, r.competitor_id, r.day, r.price.toFixed(2), r.currency]);
    saved++;
  }
  await c.query(`update competitor_shop set rates = $2, changed = $3 where id = $1`, [log, saved, changed]);
  const engine = changed > 0 ? await refresh(c, hotelId) : null;
  return { ok: true as const, rates: saved, changed, engine_ran: !!engine, engine };
}

/** Worker: hotels whose schedule is due (RV-12). */
export async function runScheduledShops(db: Db) {
  const due = (await db.query(`select s.hotel_id from revenue_setting s join hotel_module m on m.hotel_id = s.hotel_id and m.module = 'revenue'
    where s.shop_every_hours is not null and not exists (select 1 from competitor_shop x where x.hotel_id = s.hotel_id and x.started_at > now() - make_interval(hours => s.shop_every_hours))`)).rows;
  let ok = 0, failed = 0;
  for (const { hotel_id } of due) {
    try { const r = await tx(db, [hotel_id], (c) => shopNow(c, hotel_id, 'schedule', null)); if (r.ok) ok++; else failed++; } catch { failed++; }
  }
  return { ok, failed };
}
