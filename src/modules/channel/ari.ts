/**
 * Pushing availability, rates and restrictions (ADR-002 rules 4, 5, 8, 9).
 * The outbox only holds "dirty" keys; values are computed at send time.
 */
import { Decimal } from 'decimal.js';
import { tx, type Db } from '../../db.js';
import { openAlert } from '../pms/reservations.js';
import { adapterContext, type Connection } from './ingest.js';
import { AdapterError, type AriUpdate, type ChannelManagerAdapter } from './types.js';

const ZERO = '00000000-0000-0000-0000-000000000000';

type Row = Omit<AriUpdate, 'dateFrom' | 'dateTo'> & { day: string };

function nextDay(d: string) { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + 1); return x.toISOString().slice(0, 10); }

/** Merges consecutive days with the same values into one range and splits by the provider's day limit. */
export function mergeIntoRanges(rows: Row[], maxDays: number): AriUpdate[] {
  const key = ({ day: _d, ...rest }: Row) => JSON.stringify(rest);
  const sorted = [...rows].sort((a, b) => (key(a) + a.day).localeCompare(key(b) + b.day) || a.day.localeCompare(b.day));
  const out: AriUpdate[] = [];
  let open: (AriUpdate & { n: number; k: string }) | undefined;
  for (const r of sorted) {
    const { day, ...value } = r;
    const k = key(r);
    if (open && open.k === k && nextDay(open.dateTo) === day && open.n < maxDays) { open.dateTo = day; open.n++; continue; }
    if (open) { const { n: _n, k: _k, ...u } = open; out.push(u); }
    open = { ...value, dateFrom: day, dateTo: day, n: 1, k };
  }
  if (open) { const { n: _n, k: _k, ...u } = open; out.push(u); }
  // Deterministic order: room type, rate plan, start day
  return out.sort((a, b) => a.remoteRoomTypeId.localeCompare(b.remoteRoomTypeId)
    || (a.remoteRatePlanId ?? '').localeCompare(b.remoteRatePlanId ?? '') || a.dateFrom.localeCompare(b.dateFrom));
}

export async function pushAri(db: Db, adapter: ChannelManagerAdapter, conn: Connection): Promise<{ sent: number; calls: number }> {
  const cap = adapter.capabilities;
  // Snapshot: anything marked after this moment goes in the next round (never lost)
  const { rows, snapshot, hotel } = await tx(db, [conn.hotel_id], async (c) => {
    const snapshot = (await c.query('select now() as t')).rows[0].t as Date;
    const hotel = (await c.query('select vat_rate, accommodation_tax_rate from hotel where id = $1', [conn.hotel_id])).rows[0];
    const rows = (await c.query(
      `select o.room_type_id, o.rate_plan_id, o.day::text as day,
              mr.external_id as remote_room, mp.external_id as remote_plan,
              case when o.rate_plan_id = $3 then greatest(0, available_rooms(o.room_type_id, o.day)) end as available,
              d.price, rp.currency, d.min_stay, d.max_stay, d.closed_to_arrival, d.closed_to_departure, d.stop_sell
       from channel_outbox o
       join channel_mapping mr on mr.connection_id = o.connection_id and mr.kind = 'room_type' and mr.internal_id = o.room_type_id
       left join channel_mapping mp on mp.connection_id = o.connection_id and mp.kind = 'rate_plan' and mp.internal_id = o.rate_plan_id
       left join rate_plan rp on rp.id = o.rate_plan_id
       left join daily_rate d on d.rate_plan_id = o.rate_plan_id and d.day = o.day
       where o.connection_id = $1 and o.marked_at <= $2`, [conn.id, snapshot, ZERO])).rows;
    return { rows, snapshot, hotel };
  });
  if (!rows.length) return { sent: 0, calls: 0 };

  let calls = 0;
  let updates: AriUpdate[] = [];
  try {
    const r = new Set(cap.restrictions);
    const taxFactor = cap.ratesTaxIncluded
      ? (hotel.vat_rate != null && hotel.accommodation_tax_rate != null ? new Decimal(1).add(hotel.vat_rate).add(hotel.accommodation_tax_rate) : null)
      : new Decimal(1);
    const ari: Row[] = [];
    for (const s of rows) {
      if (s.rate_plan_id === ZERO) { if (cap.availability) ari.push({ remoteRoomTypeId: s.remote_room, availability: s.available, day: s.day }); continue; }
      if (!s.remote_plan) continue;
      const u: Row = { remoteRoomTypeId: s.remote_room, remoteRatePlanId: s.remote_plan, day: s.day };
      if (cap.rates && s.price != null) {
        if (!taxFactor) throw new AdapterError('permanent', 'The channel expects tax-included rates but the hotel has no VAT / accommodation tax rates');
        u.rate = new Decimal(s.price).mul(taxFactor).toFixed(2);
        u.currency = s.currency;
      }
      if (r.has('minStay')) u.minStay = s.min_stay;
      if (r.has('maxStay')) u.maxStay = s.max_stay;
      if (r.has('closedToArrival')) u.closedToArrival = !!s.closed_to_arrival;
      if (r.has('closedToDeparture')) u.closedToDeparture = !!s.closed_to_departure;
      if (r.has('stopSell')) u.stopSell = !!s.stop_sell;
      ari.push(u);
    }
    updates = mergeIntoRanges(ari, cap.maxDaysPerUpdate);
    for (let i = 0; i < updates.length; i += cap.maxUpdatesPerCall) {
      await adapter.pushAri(adapterContext(conn, `ari:${conn.id}:${snapshot.toISOString()}:${i}`), updates.slice(i, i + cap.maxUpdatesPerCall));
      calls++;
    }
  } catch (e) {
    const err = e instanceof AdapterError ? e : new AdapterError('transient', (e as Error).message);
    await tx(db, [conn.hotel_id], async (c) => {
      await c.query('update channel_outbox set attempts = attempts + 1, last_error = $3 where connection_id = $1 and marked_at <= $2', [conn.id, snapshot, err.message]);
      if (err.kind === 'auth') await c.query(`update integration_connection set status = 'broken' where id = $1`, [conn.id]);
      if (err.kind !== 'transient' && err.kind !== 'rate_limited')
        await openAlert(c, { hotelId: conn.hotel_id, rule: 'CHN-PUSH', priority: 'high', key: `ari:${conn.id}:${err.kind}`,
          message: `${adapter.provider}: availability/rates could not be sent (${err.kind}): ${err.message}`, reason: { connectionId: conn.id } });
    });
    throw err;
  }
  await tx(db, [conn.hotel_id], (c) => c.query('delete from channel_outbox where connection_id = $1 and marked_at <= $2', [conn.id, snapshot]));
  return { sent: updates.length, calls };
}

/** Full sync: the next N days for every mapped room type and rate plan (once a day, ADR-002 rule 8). */
export async function markFullSync(db: Db, conn: Connection, days = 365) {
  await tx(db, [conn.hotel_id], async (c) => {
    await c.query(
      `insert into channel_outbox (connection_id, hotel_id, room_type_id, rate_plan_id, day)
       select $1::uuid, $2::uuid, m.internal_id, $4::uuid, d::date from channel_mapping m
       cross join generate_series(current_date, current_date + ($3::int - 1), interval '1 day') d
       where m.connection_id = $1 and m.kind = 'room_type'
       union all
       select $1::uuid, $2::uuid, rp.room_type_id, rp.id, d::date from channel_mapping m join rate_plan rp on rp.id = m.internal_id
       cross join generate_series(current_date, current_date + ($3::int - 1), interval '1 day') d
       where m.connection_id = $1 and m.kind = 'rate_plan'
       on conflict (connection_id, room_type_id, rate_plan_id, day) do update set marked_at = now()`, [conn.id, conn.hotel_id, days, ZERO]);
  });
}
