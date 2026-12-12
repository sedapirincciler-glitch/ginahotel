/**
 * Revenue v1 (ADR-021, within ADR-004's MVP scope): pace view, competitor prices, and a rule-based provider that
 * recommends a DIRECTION only. Nothing reaches a channel without an owner's (or consultant's) approval, and the price is
 * always the person's own number. The amount-setting engine is the incubation R&D project; it implements the same
 * `RateRecommender` contract and writes to the same table.
 *
 * Rules:
 *  RV-01 Recommendations are per rate plan and day, from today up to the horizon (default 60 days). Days without a
 *        price, stop-sell days and room types with no sellable room are skipped.
 *  RV-02 Signals, per room type and day ("rooms" = sellable rooms of that type that day):
 *        RB-01 nearly full: sold / rooms ≥ 85% and the day is at least 2 days away → increase
 *        RB-02 ahead of last year at the same point (F-09) by ≥ max(2, 15% of rooms), within 60 days → increase
 *        RB-03 strong pickup: booked in the last 7 days ≥ max(2, 30% of rooms) and sold ≥ 50% → increase
 *        RB-04 slow close-in: within 14 days, sold < 40%, and not ahead of last year → decrease
 *        RB-05 behind last year at the same point by ≥ max(2, 15% of rooms), 3..45 days away → decrease
 *        RB-06 competitors (supporting only, never alone): our price > 115% of the competitors' median → supports a
 *              decrease; < 85% → supports an increase. Only competitor prices in the plan's currency count, and only
 *              for our cheapest room type that day (competitors are entered for their standard room: like with like).
 *  RV-03 Increase and decrease signals on the same day cancel out: no recommendation. "Keep" is never stored.
 *  RV-04 Confidence = 0.5 + 0.15 per extra signal + 0.1 if competitors support, at most 0.9.
 *  RV-05 No increase at or above the plan's ceiling, no decrease at or below its floor.
 *  RV-06 Accepting needs a price that moves in the recommended direction and stays within floor and ceiling; it is
 *        written like any price change (sent to channels, UYR-08 clock reset). Rejecting keeps a note.
 *  RV-07 Re-running replaces a pending recommendation whose direction changed, keeps one that still holds, and
 *        expires the ones whose signals are gone or whose day has passed. Decided ones are never touched.
 *        RV-07b A plan and day decided in the last 3 days gets no new recommendation.
 *  RV-09 Competitor prices older than 72 hours are not used (shop.ts).
 *  RV-08 Without last year's data RB-02 and RB-05 do not run (UYR-K5); the screen says so.
 */
import { Decimal } from 'decimal.js';
import type { Tx } from '../../db.js';
import { setRates } from '../pms/setup.js';
import type { RateRecommendation, RateRecommender, RecommendationContext } from './recommender.js';

export class RevenueError extends Error {
  constructor(public code: 'not_found' | 'invalid_request' | 'wrong_direction' | 'out_of_bounds' | 'not_pending' | 'conflict' | 'price_changed' | 'no_provider' | 'provider_failed', message: string, public params: Record<string, unknown> = {}) { super(message); }
}

export const RULES = { horizon: 60, full: 0.85, fullLead: 2, aheadPct: 0.15, aheadMin: 2, aheadLead: 60, pickupPct: 0.3, pickupMin: 2, pickupOcc: 0.5,
  slowLead: 14, slowOcc: 0.4, behindLeadMin: 3, behindLeadMax: 45, compHigh: 1.15, compLow: 0.85 };

const addDays = (d: string, n: number) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const lead = (from: string, to: string) => Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400000);
const median = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

export async function hotelToday(c: Tx, hotelId: string): Promise<string> {
  return (await c.query(`select (now() at time zone time_zone)::date::text d from hotel where id = $1`, [hotelId])).rows[0].d;
}

// ---------------------------------------------------------------- per room type and day: rooms, sold, pickup, last year, prices
export interface TypeDay {
  room_type_id: string; day: string; rooms: number; sold: number; sold_7d_ago: number; pickup_7d: number; ly_sold: number | null;
  competitor_median: Record<string, number>;   // by currency
  competitors: number;
  plans: Array<{ rate_plan_id: string; code: string; name: string; currency: string; price: number | null; stop_sell: boolean; floor: number | null; ceiling: number | null }>;
}

export async function typeDays(c: Tx, hotelId: string, from: string, days: number, roomTypeId?: string) {
  const to = addDays(from, days);
  const types = (await c.query(`select id, code, name from room_type where hotel_id = $1 and active and ($2::uuid is null or id = $2) order by code`, [hotelId, roomTypeId ?? null])).rows;
  const rooms = (await c.query(`select rt.id room_type_id, d::date::text as day,
      (select count(*)::int from room r where r.room_type_id = rt.id and r.active) -
      (select count(*)::int from room_closure rc join room r on r.id = rc.room_id and r.active where r.room_type_id = rt.id and rc.start_date <= d and rc.end_date > d) rooms
    from room_type rt cross join generate_series($2::date, $3::date - 1, interval '1 day') d where rt.hotel_id = $1 and rt.active`, [hotelId, from, to])).rows;
  const nightsSql = (when: string) => `select rr.room_type_id, n.night::text as day, count(*)::int sold
    from night_revenue n join reservation_room rr on rr.id = n.reservation_room_id join reservation r on r.id = rr.reservation_id
    where n.hotel_id = $1 and n.counts and n.night >= $2 and n.night < $3 and ${when} group by 1, 2`;
  const now = (await c.query(nightsSql(`r.status = 'confirmed'`), [hotelId, from, to])).rows;
  const before = (await c.query(nightsSql(`r.status in ('confirmed', 'cancelled', 'no_show') and r.booked_at <= now() - interval '7 days'
    and (r.cancelled_at is null or r.cancelled_at > now() - interval '7 days')`), [hotelId, from, to])).rows;
  const history = !!(await c.query(`select 1 from reservation where hotel_id = $1 and booked_at <= now() - interval '364 days' limit 1`, [hotelId])).rowCount;
  const ly = history ? (await c.query(`select rr.room_type_id, (n.night + 364)::text as day, count(*)::int sold
    from night_revenue n join reservation_room rr on rr.id = n.reservation_room_id join reservation r on r.id = rr.reservation_id
    where n.hotel_id = $1 and n.counts and r.status in ('confirmed', 'cancelled', 'no_show') and r.booked_at <= now() - interval '364 days'
      and (r.cancelled_at is null or r.cancelled_at > now() - interval '364 days') and n.night >= $2::date - 364 and n.night < $3::date - 364 group by 1, 2`, [hotelId, from, to])).rows : [];
  const plans = (await c.query(`select rp.id, rp.room_type_id, rp.code, rp.name, rp.currency, rp.price_floor::float8 floor, rp.price_ceiling::float8 ceiling,
      dr.day::text as day, dr.price::float8 price, coalesce(dr.stop_sell, false) stop_sell
    from rate_plan rp left join daily_rate dr on dr.rate_plan_id = rp.id and dr.day >= $2 and dr.day < $3
    where rp.hotel_id = $1 and rp.active order by rp.code`, [hotelId, from, to])).rows;
  const comp = (await c.query(`select cr.day::text as day, cr.price::float8 price, cr.currency from competitor_rate cr join competitor k on k.id = cr.competitor_id and k.active
    where cr.hotel_id = $1 and cr.day >= $2 and cr.day < $3
      and cr.entered_at > now() - interval '72 hours'`, [hotelId, from, to])).rows;   // RV-09: older prices are not used

  const key = (t: string, d: string) => `${t}|${d}`;
  const nowBy = new Map(now.map((r) => [key(r.room_type_id, r.day), r.sold as number]));
  const beforeBy = new Map(before.map((r) => [key(r.room_type_id, r.day), r.sold as number]));
  const lyBy = new Map(ly.map((r) => [key(r.room_type_id, r.day), r.sold as number]));
  const roomsBy = new Map(rooms.map((r) => [key(r.room_type_id, r.day), Math.max(0, r.rooms as number)]));
  const compBy = new Map<string, Map<string, number[]>>();
  for (const r of comp) { const m = compBy.get(r.day) ?? new Map(); m.set(r.currency, [...(m.get(r.currency) ?? []), r.price]); compBy.set(r.day, m); }
  const planList = new Map<string, Array<{ id: string; code: string; name: string; currency: string; floor: number | null; ceiling: number | null }>>();
  const priceBy = new Map<string, { price: number | null; stop_sell: boolean }>();
  for (const p of plans) {
    const l = planList.get(p.room_type_id) ?? [];
    if (!l.some((x) => x.id === p.id)) l.push({ id: p.id, code: p.code, name: p.name, currency: p.currency, floor: p.floor, ceiling: p.ceiling });
    planList.set(p.room_type_id, l);
    if (p.day) priceBy.set(key(p.id, p.day), { price: p.price, stop_sell: p.stop_sell });
  }

  const out: TypeDay[] = [];
  for (const t of types) for (let i = 0; i < days; i++) {
    const d = addDays(from, i), k = key(t.id, d);
    const sold = nowBy.get(k) ?? 0, ago = beforeBy.get(k) ?? 0;
    const cm = compBy.get(d) ?? new Map<string, number[]>();
    out.push({
      room_type_id: t.id, day: d, rooms: roomsBy.get(k) ?? 0, sold, sold_7d_ago: ago, pickup_7d: Math.max(0, sold - ago),
      ly_sold: history ? lyBy.get(k) ?? 0 : null,
      competitor_median: Object.fromEntries([...cm].map(([cur, xs]) => [cur, median(xs)!])),
      competitors: [...cm.values()].reduce((s, xs) => s + xs.length, 0),
      plans: (planList.get(t.id) ?? []).map((p) => { const x = priceBy.get(key(p.id, d)); return { rate_plan_id: p.id, code: p.code, name: p.name, currency: p.currency, price: x?.price ?? null, stop_sell: !!x?.stop_sell, floor: p.floor, ceiling: p.ceiling }; }),
    });
  }
  return { history, types: types.map((t) => ({ id: t.id, code: t.code, name: t.name })), days: out };
}

// ---------------------------------------------------------------- the rule-based provider (RV-02..RV-05)
export function signals(x: TypeDay, today: string) {
  const L = lead(today, x.day), occ = x.rooms ? x.sold / x.rooms : 0;
  const margin = Math.max(RULES.aheadMin, Math.ceil(x.rooms * RULES.aheadPct));
  const diff = x.ly_sold == null ? null : x.sold - x.ly_sold;
  const up: string[] = [], down: string[] = [];
  if (occ >= RULES.full && L >= RULES.fullLead) up.push('RB-01');
  if (diff != null && diff >= margin && L <= RULES.aheadLead) up.push('RB-02');
  if (x.pickup_7d >= Math.max(RULES.pickupMin, Math.ceil(x.rooms * RULES.pickupPct)) && occ >= RULES.pickupOcc) up.push('RB-03');
  if (L <= RULES.slowLead && occ < RULES.slowOcc && !(diff != null && diff > 0)) down.push('RB-04');
  if (diff != null && -diff >= margin && L >= RULES.behindLeadMin && L <= RULES.behindLeadMax) down.push('RB-05');
  return { lead: L, occupancy: Math.round(occ * 1000) / 1000, vs_ly: diff, up, down };
}

export function ruleBasedRecommender(c: Tx): RateRecommender {
  return {
    name: 'rule_based', version: '1.0',
    async recommend(ctx: RecommendationContext) {
      const today = await hotelToday(c, ctx.hotelId);
      const from = ctx.from < today ? today : ctx.from;
      const n = lead(from, ctx.to) + 1;
      if (n <= 0) return [];
      const { days } = await typeDays(c, ctx.hotelId, from, Math.min(n, 400));
      const out: RateRecommendation[] = [];
      // RB-06 compares like with like: competitor prices are for their standard room, so only our cheapest room type that day is compared
      const baseType = new Map<string, string>();
      const cheapest = new Map<string, number>();
      for (const x of days) for (const p of x.plans) if (p.price != null && !p.stop_sell && p.price < (cheapest.get(x.day) ?? Infinity)) { cheapest.set(x.day, p.price); baseType.set(x.day, x.room_type_id); }
      for (const x of days) {
        if (!x.rooms) continue;
        const s = signals(x, today);
        if (!!s.up.length === !!s.down.length) continue;   // none, or conflicting (RV-03)
        const direction = s.up.length ? 'increase' : 'decrease';
        const own = s.up.length ? s.up : s.down;
        for (const p of x.plans) {
          if (p.price == null || p.stop_sell) continue;
          if (direction === 'increase' && p.ceiling != null && p.price >= p.ceiling) continue;
          if (direction === 'decrease' && p.floor != null && p.price <= p.floor) continue;
          const med = baseType.get(x.day) === x.room_type_id ? x.competitor_median[p.currency] ?? null : null;
          const compSupports = med != null && (direction === 'decrease' ? p.price > med * RULES.compHigh : p.price < med * RULES.compLow);
          const reasons = compSupports ? [...own, 'RB-06'] : own;
          out.push({
            ratePlanId: p.rate_plan_id, day: x.day, currentPrice: p.price.toFixed(2), direction,
            confidence: Math.min(0.9, 0.5 + 0.15 * (own.length - 1) + (compSupports ? 0.1 : 0)),
            reason: reasons.join(','),
            inputs: { room_type_id: x.room_type_id, rooms: x.rooms, sold: x.sold, occupancy: s.occupancy, lead_days: s.lead, ly_sold: x.ly_sold, vs_ly: s.vs_ly,
              pickup_7d: x.pickup_7d, competitor_median: med, competitors: x.competitors, price: p.price, floor: p.floor, ceiling: p.ceiling, reasons },
            autopilotEligible: false,
          });
        }
      }
      return out;
    },
  };
}

// ---------------------------------------------------------------- storing them (RV-07)
export async function generate(c: Tx, hotelId: string, opts: { provider?: RateRecommender; days?: number } = {}) {
  const today = await hotelToday(c, hotelId);
  const provider = opts.provider ?? ruleBasedRecommender(c);
  const recs = await provider.recommend({ hotelId, from: today, to: addDays(today, (opts.days ?? RULES.horizon) - 1) });
  const types = new Map((await c.query(`select id, room_type_id from rate_plan where hotel_id = $1`, [hotelId])).rows.map((r) => [r.id, r.room_type_id]));
  let created = 0, kept = 0, replaced = 0;
  const live: string[] = [];
  // RV-07b: a plan and day decided in the last 3 days is left alone (no nagging after an accept or a reject)
  const recent = new Set((await c.query(`select rate_plan_id || '|' || day::text k from rate_recommendation where hotel_id = $1 and status in ('accepted', 'rejected') and decided_at > now() - interval '3 days'`, [hotelId])).rows.map((r) => r.k));
  for (const r of recs) {
    if (recent.has(`${r.ratePlanId}|${r.day}`)) continue;
    const reasons = r.reason.split(',').filter(Boolean);
    const cur = (await c.query(`select id, direction from rate_recommendation where rate_plan_id = $1 and day = $2 and status = 'pending'`, [r.ratePlanId, r.day])).rows[0];
    if (cur && cur.direction === r.direction) {
      await c.query(`update rate_recommendation set current_price = $2, confidence = $3, reasons = $4, inputs = $5, recommended_price = $6, updated_at = now() where id = $1`,
        [cur.id, r.currentPrice, r.confidence, reasons, r.inputs, r.recommendedPrice ?? null]);
      live.push(cur.id); kept++; continue;
    }
    if (cur) { await c.query(`update rate_recommendation set status = 'expired', updated_at = now() where id = $1`, [cur.id]); replaced++; }
    const id = (await c.query(`insert into rate_recommendation (hotel_id, rate_plan_id, room_type_id, day, current_price, direction, recommended_price, confidence, reasons, inputs, provider, provider_version)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`,
      [hotelId, r.ratePlanId, types.get(r.ratePlanId), r.day, r.currentPrice, r.direction, r.recommendedPrice ?? null, r.confidence, reasons, r.inputs, provider.name, provider.version])).rows[0].id;
    live.push(id); created++;
  }
  const expired = (await c.query(`update rate_recommendation set status = 'expired', updated_at = now()
    where hotel_id = $1 and status = 'pending' and provider = $3 and (day < $2 or not (id = any($4::uuid[])))`, [hotelId, today, provider.name, live])).rowCount ?? 0;
  return { created, kept, replaced, expired, pending: live.length, provider: provider.name, version: provider.version };
}

export async function listRecommendations(c: Tx, hotelId: string, status: 'pending' | 'decided' = 'pending') {
  const rows = (await c.query(`select x.id, x.day::text as day, x.direction, x.confidence::float8 confidence, x.reasons, x.inputs, x.current_price::float8 current_price,
      x.recommended_price::float8 recommended_price, x.status, x.applied_price::float8 applied_price, x.decided_at, x.auto, x.undone_at, x.decision_note, x.provider, x.provider_version, x.created_at,
      rp.id rate_plan_id, rp.code rate_plan_code, rp.name rate_plan_name, rp.currency, rp.price_floor::float8 floor, rp.price_ceiling::float8 ceiling,
      rt.id room_type_id, rt.name room_type_name, u.name decided_by_name,
      (select dr.price::float8 from daily_rate dr where dr.rate_plan_id = x.rate_plan_id and dr.day = x.day) price_now
    from rate_recommendation x join rate_plan rp on rp.id = x.rate_plan_id join room_type rt on rt.id = x.room_type_id left join app_user u on u.id = x.decided_by
    where x.hotel_id = $1 and ${status === 'pending' ? `x.status = 'pending' order by x.day, rt.name, rp.code` : `x.status in ('accepted', 'rejected') order by x.decided_at desc limit 100`}`, [hotelId])).rows;
  const stats = (await c.query(`select count(*) filter (where status = 'accepted')::int accepted, count(*) filter (where status = 'rejected')::int rejected,
      count(*) filter (where status = 'pending')::int pending from rate_recommendation where hotel_id = $1 and created_at > now() - interval '90 days'`, [hotelId])).rows[0];
  return { recommendations: rows, stats };
}

/** RV-06. price: the person's own price; or pct: their own percentage change applied to each current price (rounded to whole units). */
export async function decide(c: Tx, hotelId: string, ids: string[], d: { action: 'accept' | 'reject'; price?: number; pct?: number; note?: string }, userId: string) {
  if (!ids.length || ids.length > 200) throw new RevenueError('invalid_request', 'Choose 1 to 200 recommendations');
  if (d.action === 'accept' && (d.price == null) === (d.pct == null)) throw new RevenueError('invalid_request', 'Give either a price or a percentage');
  const rows = (await c.query(`select x.id, x.rate_plan_id, x.day::text as day, x.direction, x.status, rp.price_floor::float8 floor, rp.price_ceiling::float8 ceiling,
      (select dr.price::float8 from daily_rate dr where dr.rate_plan_id = x.rate_plan_id and dr.day = x.day) price
    from rate_recommendation x join rate_plan rp on rp.id = x.rate_plan_id where x.hotel_id = $1 and x.id = any($2::uuid[]) for update of x`, [hotelId, ids])).rows;
  if (rows.length !== new Set(ids).size) throw new RevenueError('not_found', 'Recommendation not found');
  const notPending = rows.find((r) => r.status !== 'pending');
  if (notPending) throw new RevenueError('not_pending', 'Already decided', { day: notPending.day });
  const plan = rows.map((r) => {
    if (d.action === 'reject') return { r, price: null as number | null };
    const price = d.price != null ? new Decimal(d.price) : new Decimal(r.price ?? 0).mul(1 + d.pct! / 100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
    const p = price.toNumber();
    if (!(p > 0)) throw new RevenueError('invalid_request', 'The price must be above zero', { day: r.day });
    if (r.price != null && (r.direction === 'increase' ? p <= r.price : p >= r.price))
      throw new RevenueError('wrong_direction', 'The new price does not move in the recommended direction', { day: r.day, direction: r.direction, current: r.price, price: p });
    if ((r.floor != null && p < r.floor) || (r.ceiling != null && p > r.ceiling))
      throw new RevenueError('out_of_bounds', 'The price is outside the plan’s floor and ceiling', { day: r.day, floor: r.floor, ceiling: r.ceiling, price: p });
    return { r, price: p };
  });
  for (const { r, price } of plan) {
    if (price != null) await setRates(c, hotelId, r.rate_plan_id, { from: r.day, to: r.day, price: price.toFixed(2) });
    // current_price becomes the price that was replaced, so an undo puts back exactly that (ADR-022)
    await c.query(`update rate_recommendation set status = $2, applied_price = $3, decided_by = $4, decided_at = now(), decision_note = $5, updated_at = now(),
        current_price = coalesce($6, current_price) where id = $1`,
      [r.id, d.action === 'accept' ? 'accepted' : 'rejected', price, userId, d.note?.slice(0, 300) ?? null, r.price]);
  }
  return { decided: plan.length, action: d.action };
}

// ---------------------------------------------------------------- pace view
export async function pace(c: Tx, hotelId: string, from: string, days: number, roomTypeId?: string) {
  const t = await typeDays(c, hotelId, from, days, roomTypeId);
  const today = await hotelToday(c, hotelId);
  const byDay = new Map<string, { day: string; rooms: number; sold: number; pickup_7d: number; ly_sold: number | null; competitor_median: Record<string, number[]>; prices: Record<string, number | null>; currencies: Record<string, string> }>();
  for (const x of t.days) {
    const a = byDay.get(x.day) ?? { day: x.day, rooms: 0, sold: 0, pickup_7d: 0, ly_sold: t.history ? 0 : null, competitor_median: {}, prices: {}, currencies: {} };
    a.rooms += x.rooms; a.sold += x.sold; a.pickup_7d += x.pickup_7d;
    if (a.ly_sold != null && x.ly_sold != null) a.ly_sold += x.ly_sold;
    for (const [cur, m] of Object.entries(x.competitor_median)) a.competitor_median[cur] = [m];
    for (const p of x.plans) { a.prices[p.code] = p.stop_sell ? null : p.price; a.currencies[p.code] = p.currency; }
    byDay.set(x.day, a);
  }
  const pending = (await c.query(`select day::text as day, direction, count(*)::int n from rate_recommendation where hotel_id = $1 and status = 'pending' and day >= $2 and day < $3 group by 1, 2`,
    [hotelId, from, addDays(from, days)])).rows;
  const recBy = new Map<string, Record<string, number>>();
  for (const r of pending) recBy.set(r.day, { ...(recBy.get(r.day) ?? {}), [r.direction]: r.n });
  return {
    today, has_history: t.history, types: t.types, rules: RULES,
    days: [...byDay.values()].map((a) => ({ ...a, competitor_median: Object.fromEntries(Object.entries(a.competitor_median).map(([k, v]) => [k, v[0]])),
      occupancy: a.rooms ? Math.round((a.sold / a.rooms) * 1000) / 1000 : null, vs_ly: a.ly_sold == null ? null : a.sold - a.ly_sold, recommendations: recBy.get(a.day) ?? {} })),
  };
}

// ---------------------------------------------------------------- competitors (manual / CSV; ADR-004 P10)
export async function competitors(c: Tx, hotelId: string, from: string, days: number) {
  const list = (await c.query(`select id, name, note, active from competitor where hotel_id = $1 order by active desc, name`, [hotelId])).rows;
  const rates = (await c.query(`select competitor_id, day::text as day, price::float8 price, currency, source, entered_at,
      entered_at < now() - interval '72 hours' as old from competitor_rate where hotel_id = $1 and day >= $2 and day < $3 order by day`,
    [hotelId, from, addDays(from, days)])).rows;
  // our own price per night, for the comparison chart: the cheapest open rate that day (same rule as RB-06)
  const ours = (await c.query(`select distinct on (dr.day) dr.day::text as day, dr.price::float8 price, rp.currency
      from daily_rate dr join rate_plan rp on rp.id = dr.rate_plan_id and rp.active
      where rp.hotel_id = $1 and dr.day >= $2 and dr.day < $3 and dr.price is not null and not coalesce(dr.stop_sell, false)
      order by dr.day, dr.price`, [hotelId, from, addDays(from, days)])).rows;
  return { competitors: list, rates, ours };
}
export async function saveCompetitor(c: Tx, hotelId: string, x: { id?: string; name: string; note?: string | null; active?: boolean }) {
  const name = x.name?.trim();
  if (!name || name.length > 80) throw new RevenueError('invalid_request', 'Name is required (at most 80 characters)');
  try {
    if (x.id) {
      const r = await c.query(`update competitor set name = $3, note = $4, active = coalesce($5, active) where id = $1 and hotel_id = $2 returning id`, [x.id, hotelId, name, x.note ?? null, x.active ?? null]);
      if (!r.rowCount) throw new RevenueError('not_found', 'Competitor not found');
      return { id: x.id };
    }
    return (await c.query(`insert into competitor (hotel_id, name, note) values ($1,$2,$3) returning id`, [hotelId, name, x.note ?? null])).rows[0];
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new RevenueError('conflict', 'A competitor with this name exists', { name });
    throw e;
  }
}
export async function deleteCompetitor(c: Tx, hotelId: string, id: string) {
  if (!(await c.query(`delete from competitor where id = $1 and hotel_id = $2`, [id, hotelId])).rowCount) throw new RevenueError('not_found', 'Competitor not found');
}
/** Rows by competitor name (CSV) or id (form); unknown names are created. A price of 0 or null removes that day. */
export async function saveCompetitorRates(c: Tx, hotelId: string, rows: Array<{ competitor_id?: string; competitor?: string; day: string; price: number | null; currency: 'EUR' | 'TRY' }>, source: 'manual' | 'csv', userId: string) {
  if (rows.length > 5000) throw new RevenueError('invalid_request', 'At most 5000 rows at a time');
  const ids = new Map((await c.query(`select id, lower(name) n from competitor where hotel_id = $1`, [hotelId])).rows.map((r) => [r.n, r.id]));
  const known = new Set(ids.values());
  let saved = 0, removed = 0, created = 0;
  for (const r of rows) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.day) || Number.isNaN(Date.parse(r.day))) throw new RevenueError('invalid_request', 'Bad date', { day: r.day });
    if (r.currency !== 'EUR' && r.currency !== 'TRY') throw new RevenueError('invalid_request', 'Currency must be EUR or TRY', { currency: r.currency });
    let id = r.competitor_id;
    if (id && !known.has(id)) throw new RevenueError('not_found', 'Competitor not found');
    if (!id) {
      const name = r.competitor?.trim();
      if (!name) throw new RevenueError('invalid_request', 'Competitor name is required');
      id = ids.get(name.toLowerCase());
      if (!id) { id = (await saveCompetitor(c, hotelId, { name })).id as string; ids.set(name.toLowerCase(), id); known.add(id); created++; }
    }
    if (r.price == null || r.price === 0) { removed += (await c.query(`delete from competitor_rate where competitor_id = $1 and day = $2`, [id, r.day])).rowCount ?? 0; continue; }
    if (!(r.price > 0) || r.price > 1_000_000) throw new RevenueError('invalid_request', 'Bad price', { day: r.day, price: r.price });
    await c.query(`insert into competitor_rate (hotel_id, competitor_id, day, price, currency, source, entered_by) values ($1,$2,$3,$4,$5,$6,$7)
      on conflict (competitor_id, day) do update set price = excluded.price, currency = excluded.currency, source = excluded.source, entered_by = excluded.entered_by, entered_at = now()`,
      [hotelId, id, r.day, r.price.toFixed(2), r.currency, source, userId]);
    saved++;
  }
  return { saved, removed, created };
}

export async function bounds(c: Tx, hotelId: string) {
  return { plans: (await c.query(`select rp.id, rp.code, rp.name, rp.currency, rp.price_floor::float8 floor, rp.price_ceiling::float8 ceiling, rt.name room_type
    from rate_plan rp join room_type rt on rt.id = rp.room_type_id where rp.hotel_id = $1 and rp.active order by rt.name, rp.code`, [hotelId])).rows };
}
export async function setBounds(c: Tx, hotelId: string, ratePlanId: string, floor: number | null, ceiling: number | null) {
  if ((floor != null && !(floor >= 0)) || (ceiling != null && !(ceiling >= 0)) || (floor != null && ceiling != null && floor > ceiling))
    throw new RevenueError('invalid_request', 'Floor must be at most the ceiling');
  const r = await c.query(`update rate_plan set price_floor = $3, price_ceiling = $4 where id = $1 and hotel_id = $2 returning id`, [ratePlanId, hotelId, floor, ceiling]);
  if (!r.rowCount) throw new RevenueError('not_found', 'Rate plan not found');
  return { rate_plan_id: ratePlanId, floor, ceiling };
}
