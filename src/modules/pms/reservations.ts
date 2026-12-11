/**
 * The single entry point into the reservation book. The channel manager, our own booking engine and manual entry
 * all write through here (ADR-002). Rules:
 *  - On change, rooms and night revenue rows are deleted and rebuilt (architecture §4.4).
 *  - Affected room types are locked for the whole transaction (no two sales at the same time).
 *  - Affected days are marked "dirty" for ALL of the hotel's channel connections (availability goes to every channel).
 */
import { Decimal } from 'decimal.js';
import type { Tx } from '../../db.js';

export type ReservationStatus = 'hold' | 'confirmed' | 'cancelled' | 'no_show' | 'expired';

export interface RoomInput {
  roomTypeId: string | null;
  ratePlanId?: string | null;
  externalRoomType?: string;
  externalRatePlan?: string;
  adults: number;
  children: number;
  nightly?: Array<{ day: string; amount: string }>;
  amount?: string;
}

export interface ReservationInput {
  id?: string;
  hotelId: string;
  source: 'channel_manager' | 'booking_engine' | 'manual' | 'external_pms';
  connectionId?: string;
  externalId?: string;
  externalVersion?: number;
  channel: string;
  status: ReservationStatus;
  holdExpiresAt?: Date;
  checkIn: string;
  checkOut: string;
  currency: string;
  total: string;
  taxIncluded?: boolean;
  commission?: string;
  guest?: { name?: string; email?: string; phone?: string };
  paymentStatus?: string;
  paymentRef?: string;
  unmapped?: boolean;
  bookedAt?: string;
  cancelledAt?: string;
  rooms: RoomInput[];
}

export function nights(checkIn: string, checkOut: string): string[] {
  const out: string[] = [];
  for (let d = new Date(checkIn + 'T00:00:00Z'); d < new Date(checkOut + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1)) {
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

/** Lock room types in a fixed order (no deadlocks). */
export async function lockRoomTypes(c: Tx, roomTypeIds: (string | null | undefined)[]) {
  for (const id of [...new Set(roomTypeIds.filter(Boolean) as string[])].sort()) {
    await c.query('select pg_advisory_xact_lock(hashtext($1))', [id]);
  }
}

/** Mark availability pushes for these room types × days on the hotel's active channel connections. */
export async function markAvailabilityDirty(c: Tx, hotelId: string, roomTypeIds: string[], days: string[]) {
  if (!roomTypeIds.length || !days.length) return;
  await c.query(
    `insert into channel_outbox (connection_id, hotel_id, room_type_id, day)
     select m.connection_id, $1, m.internal_id, d::date
     from channel_mapping m join integration_connection ic on ic.id = m.connection_id and ic.status <> 'paused' and ic.domain = 'channel_manager'
     join hotel h on h.id = ic.hotel_id and h.booking_source = 'gina_pms'   -- with an external PMS, their system distributes
     cross join unnest($3::date[]) d
     where m.kind = 'room_type' and m.internal_id = any($2::uuid[])
     on conflict (connection_id, room_type_id, rate_plan_id, day) do update set marked_at = now(), attempts = 0, last_error = null`,
    [hotelId, roomTypeIds, days]);
}

/** Mark price/restriction pushes for a rate plan × days. */
export async function markRateDirty(c: Tx, hotelId: string, ratePlanId: string, days: string[]) {
  await c.query(
    `insert into channel_outbox (connection_id, hotel_id, room_type_id, rate_plan_id, day)
     select m.connection_id, $1, rp.room_type_id, rp.id, d::date
     from rate_plan rp
     join channel_mapping m on m.kind = 'rate_plan' and m.internal_id = rp.id
     join integration_connection ic on ic.id = m.connection_id and ic.status <> 'paused' and ic.domain = 'channel_manager'
     join hotel h on h.id = ic.hotel_id and h.booking_source = 'gina_pms'
     cross join unnest($3::date[]) d
     where rp.id = $2
     on conflict (connection_id, room_type_id, rate_plan_id, day) do update set marked_at = now(), attempts = 0, last_error = null`,
    [hotelId, ratePlanId, days]);
}

/** Amount excluding tax: null when the hotel has no tax rates or the source did not say (awaiting the accountant). */
function netAmount(gross: Decimal, taxIncluded: boolean | undefined, vat: number | null, accTax: number | null): string | null {
  if (taxIncluded === false) return gross.toFixed(2);
  if (taxIncluded === true && vat != null && accTax != null) return gross.div(new Decimal(1).add(vat).add(accTax)).toFixed(2);
  return null;
}

function roomNights(room: RoomInput, days: string[], fallback: Decimal) {
  if (room.nightly?.length) return { method: 'source_nightly' as const, rows: room.nightly.map((n) => ({ day: n.day, amount: new Decimal(n.amount) })) };
  const total = room.amount != null ? new Decimal(room.amount) : fallback;
  const n = days.length;
  const share = total.div(n).toDecimalPlaces(2, Decimal.ROUND_DOWN);
  const rows = days.map((day, i) => ({ day, amount: i === n - 1 ? total.sub(share.mul(n - 1)) : share })); // the cent difference goes to the last night
  return { method: 'equal_split' as const, rows };
}

/** Insert or update. `affected*`: old + new room types and days (for availability). */
export async function writeReservation(c: Tx, r: ReservationInput): Promise<{ id: string; created: boolean; affectedRoomTypes: string[]; affectedDays: string[] }> {
  let existing: { id: string; check_in: string; check_out: string } | undefined;
  if (r.id) existing = (await c.query(`select id, check_in::text, check_out::text from reservation where id = $1`, [r.id])).rows[0];
  else if (r.connectionId && r.externalId)
    existing = (await c.query(`select id, check_in::text, check_out::text from reservation where connection_id = $1 and external_id = $2`, [r.connectionId, r.externalId])).rows[0];

  const oldTypes: string[] = existing
    ? (await c.query('select distinct room_type_id from reservation_room where reservation_id = $1 and room_type_id is not null', [existing.id])).rows.map((x) => x.room_type_id)
    : [];
  await lockRoomTypes(c, [...oldTypes, ...r.rooms.map((o) => o.roomTypeId)]);

  const v = [r.hotelId, r.source, r.connectionId ?? null, r.externalId ?? null, r.externalVersion ?? null, r.channel, r.status, r.holdExpiresAt ?? null,
    r.checkIn, r.checkOut, r.currency, r.total, r.taxIncluded ?? null, r.commission ?? null, r.guest?.name ?? null, r.guest?.email ?? null,
    r.guest?.phone ?? null, r.paymentStatus ?? 'unknown', r.paymentRef ?? null, r.unmapped ?? false, r.bookedAt ?? null, r.cancelledAt ?? null];
  let id: string;
  let keptRooms: { room_type_id: string; room_id: string }[] = [];
  if (existing) {
    id = existing.id;
    await c.query(
      `update reservation set source=$2, connection_id=$3, external_id=$4, external_version=$5, channel=$6, status=$7, hold_expires_at=$8, check_in=$9, check_out=$10,
         currency=$11, total=$12, tax_included=$13, commission=$14, guest_name=$15, guest_email=$16, guest_phone=$17,
         payment_status=$18, payment_ref=$19, unmapped=$20, booked_at=coalesce($21, booked_at), cancelled_at=$22,
         overbooked=false, updated_at=now()
       where id=$23 and hotel_id=$1`, [...v, id]);
    // Keep room assignments across rewrites (a channel revision must not undo the desk's assignment) while the room type stays
    keptRooms = (await c.query('select room_type_id, room_id from reservation_room where reservation_id = $1 and room_id is not null order by id', [id])).rows;
    await c.query('delete from reservation_room where reservation_id = $1', [id]);
    if ((await c.query(`select 1 from folio where reservation_id = $1 and status = 'open'`, [id])).rowCount) {
      await openAlert(c, { hotelId: r.hotelId, rule: 'FOL-RES-CHANGED', priority: 'medium', key: `res_changed:${id}`,
        message: 'A reservation with an open folio was changed; check the accommodation charges on the folio.', reason: { reservationId: id } });
    }
  } else {
    id = (await c.query(
      `insert into reservation (hotel_id, source, connection_id, external_id, external_version, channel, status, hold_expires_at, check_in, check_out, currency, total,
         tax_included, commission, guest_name, guest_email, guest_phone, payment_status, payment_ref, unmapped, booked_at, cancelled_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,coalesce($21, now()),$22) returning id`, v)).rows[0].id;
  }

  const hotel = (await c.query('select vat_rate, accommodation_tax_rate from hotel where id = $1', [r.hotelId])).rows[0];
  const days = nights(r.checkIn, r.checkOut);
  const fallback = new Decimal(r.total).div(Math.max(1, r.rooms.length));
  const counts = r.status === 'confirmed';
  for (const room of r.rooms) {
    const keep = keptRooms.findIndex((k) => k.room_type_id === room.roomTypeId);
    const roomId = keep >= 0 ? keptRooms.splice(keep, 1)[0].room_id : null;
    const rr = (await c.query(
      `insert into reservation_room (reservation_id, hotel_id, room_type_id, rate_plan_id, external_room_type, external_rate_plan, adults, children, room_id)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
      [id, r.hotelId, room.roomTypeId, room.ratePlanId ?? null, room.externalRoomType ?? null, room.externalRatePlan ?? null, room.adults, room.children, roomId])).rows[0].id;
    const { method, rows } = roomNights(room, days, fallback);
    for (const n of rows) {
      await c.query(
        `insert into night_revenue (hotel_id, reservation_room_id, night, gross_amount, currency, net_amount, split_method, counts) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [r.hotelId, rr, n.day, n.amount.toFixed(2), r.currency, netAmount(n.amount, r.taxIncluded, hotel.vat_rate, hotel.accommodation_tax_rate), method, counts]);
    }
  }

  const types = [...new Set([...oldTypes, ...(r.rooms.map((o) => o.roomTypeId).filter(Boolean) as string[])])];
  const allDays = [...new Set([...(existing ? nights(existing.check_in, existing.check_out) : []), ...days])].sort();
  await markAvailabilityDirty(c, r.hotelId, types, allDays);
  return { id, created: !existing, affectedRoomTypes: types, affectedDays: allDays };
}

/** Overbooking check: room type × days whose availability went below zero */
export async function negativeAvailability(c: Tx, roomTypeIds: string[], days: string[]) {
  if (!roomTypeIds.length || !days.length) return [];
  return (await c.query(
    `select t as room_type_id, d::date::text as day, available_rooms(t, d::date) as available
     from unnest($1::uuid[]) t cross join unnest($2::date[]) d where available_rooms(t, d::date) < 0`, [roomTypeIds, days])).rows as { room_type_id: string; day: string; available: number }[];
}

export async function openAlert(c: Tx, a: { hotelId: string; rule: string; priority: 'high' | 'medium' | 'low'; key: string; message: string; reason?: unknown }) {
  await c.query(
    `insert into alert (hotel_id, rule_code, priority, dedupe_key, message, reason) values ($1,$2,$3,$4,$5,$6)
     on conflict (dedupe_key) do update set status = 'open', message = excluded.message, reason = excluded.reason`,
    [a.hotelId, a.rule, a.priority, a.key, a.message, JSON.stringify(a.reason ?? {})]);
}
