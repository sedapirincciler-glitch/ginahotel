/**
 * Calendar moves (ADR-018): drag a stay to another room or other dates, stretch it, upgrade it, lock it.
 *  M-01 Another room of the same type: a room change; price and dates stay.
 *  M-02 A room of another type: allowed only when asked for explicitly (type_change); the price stays (an upgrade is free
 *       for the guest); the guests must fit the new type; the stay remembers the type it was sold as.
 *  M-03 New dates (move or stretch): not for channel-manager reservations (O-02: the channel owns them), not after
 *       check-out; once checked in, the arrival cannot move and departure cannot be before today. Nights kept keep their
 *       price; new nights take the rate plan's price for that day. Availability is checked like a new reservation.
 *  M-04 An open folio follows: the old accommodation charges are reversed and the new nights posted.
 *  M-05 A stay locked to its room is not moved (unlock first). Every change is logged with before and after (stay_change).
 *  M-06 dry_run answers what would change (new total, nights added and removed, type change) without changing anything.
 */
import { Decimal } from 'decimal.js';
import type { Tx } from '../../db.js';
import { PmsError } from './setup.js';
import { lockRoomTypes, markAvailabilityDirty, negativeAvailability, nights, writeReservation } from './reservations.js';
import { postAccommodation, reverseAccommodation } from '../folio/folio.js';

export interface MoveInput { lineId: string; roomId?: string | null; checkIn?: string; checkOut?: string; typeChange?: boolean; dryRun?: boolean; userId: string }

async function roomFree(c: Tx, roomId: string, lineId: string, ci: string, co: string) {
  return !(await c.query(
    `select 1 from reservation_room rr join reservation res on res.id = rr.reservation_id
     where rr.room_id = $1 and rr.id <> $2 and res.check_in < $4::date and res.check_out > $3::date
       and (res.status = 'confirmed' or (res.status = 'hold' and res.hold_expires_at > now())) and res.checked_out_at is null
     union all select 1 from room_closure where room_id = $1 and start_date < $4::date and end_date > $3::date limit 1`, [roomId, lineId, ci, co])).rowCount;
}

export async function moveStay(c: Tx, hotelId: string, reservationId: string, m: MoveInput) {
  const r = (await c.query(`select * , check_in::text ci, check_out::text co from reservation where id = $1 and hotel_id = $2 for update`, [reservationId, hotelId])).rows[0];
  if (!r) throw new PmsError('not_found', 'Reservation not found');
  if (r.status !== 'confirmed' || r.checked_out_at) throw new PmsError('invalid_state', 'Only live confirmed reservations can be moved');
  const lines = (await c.query(`select rr.*, rt.name type_name, rt.adult_capacity, rt.child_capacity from reservation_room rr left join room_type rt on rt.id = rr.room_type_id
    where rr.reservation_id = $1 order by rr.id`, [reservationId])).rows;
  const line = lines.find((l) => l.id === m.lineId);
  if (!line) throw new PmsError('not_found', 'Reservation room not found');
  if (line.locked) throw new PmsError('room_locked', 'This stay is locked to its room; unlock it first');
  const today = (await c.query(`select (now() at time zone time_zone)::date::text d from hotel where id = $1`, [hotelId])).rows[0].d as string;

  const ci = m.checkIn ?? r.ci, co = m.checkOut ?? r.co;
  const datesChange = ci !== r.ci || co !== r.co;
  if (co <= ci) throw new PmsError('invalid_request', 'Departure must be after arrival');
  if (datesChange) {
    if (r.source === 'channel_manager') throw new PmsError('managed_by_channel', 'Change the dates on the channel; the channel owns this reservation');
    if (r.checked_in_at && ci !== r.ci) throw new PmsError('invalid_state', 'The guest has arrived; the arrival date cannot move');
    if (r.checked_in_at && co <= today) throw new PmsError('invalid_state', 'Departure cannot be before tomorrow for a guest in house');
    if (!r.checked_in_at && ci < today) throw new PmsError('invalid_request', 'Arrival cannot be in the past');
    if (nights(ci, co).length > 60) throw new PmsError('invalid_request', 'At most 60 nights');
  }

  // target room and type (M-01, M-02)
  let target = { roomId: m.roomId === undefined ? line.room_id : m.roomId, typeId: line.room_type_id as string, typeName: line.type_name as string };
  if (target.roomId) {
    const room = (await c.query(`select ro.id, ro.active, ro.room_type_id, rt.name, rt.adult_capacity, rt.child_capacity from room ro join room_type rt on rt.id = ro.room_type_id
      where ro.id = $1 and ro.hotel_id = $2`, [target.roomId, hotelId])).rows[0];
    if (!room || !room.active) throw new PmsError('not_found', 'Room not found');
    if (room.room_type_id !== line.room_type_id) {
      if (!m.typeChange && !m.dryRun) throw new PmsError('type_change', 'This room is of another type; confirm the type change', { from: line.type_name, to: room.name });
      if (line.adults > room.adult_capacity || line.children > room.child_capacity) throw new PmsError('capacity', 'The guests do not fit this room type', { adults: room.adult_capacity, children: room.child_capacity });
    }
    target = { roomId: room.id, typeId: room.room_type_id, typeName: room.name };
    if (!(await roomFree(c, room.id, line.id, ci, co))) throw new PmsError('room_occupied', 'The room is not free on these nights');
  }
  const typeChange = target.typeId !== line.room_type_id ? { from: line.type_name as string, to: target.typeName } : null;

  // prices (M-03): kept nights keep their price, new nights from the rate plan
  const old = (await c.query(`select night::text, gross_amount from night_revenue where reservation_room_id = $1`, [line.id])).rows;
  const oldBy = new Map(old.map((n) => [n.night, new Decimal(n.gross_amount)]));
  const newDays = nights(ci, co);
  const added = newDays.filter((d) => !oldBy.has(d)), removed = [...oldBy.keys()].filter((d) => !newDays.includes(d));
  let addedPrice = new Map<string, Decimal>();
  if (added.length) {
    const h = (await c.query('select vat_rate, accommodation_tax_rate from hotel where id = $1', [hotelId])).rows[0];
    const rates = (await c.query('select day::text, price from daily_rate where rate_plan_id = $1 and day = any($2::date[])', [line.rate_plan_id, added])).rows;
    const by = new Map(rates.map((x) => [x.day, x.price]));
    const missing = added.filter((d) => by.get(d) == null);
    if (missing.length) throw new PmsError('invalid_request', 'No price for some new nights', { nights: missing });
    const taxed = r.tax_included && h.vat_rate != null && h.accommodation_tax_rate != null;
    addedPrice = new Map(added.map((d) => { const n = new Decimal(by.get(d)); return [d, taxed ? n.mul(new Decimal(1).add(h.vat_rate).add(h.accommodation_tax_rate)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP) : n]; }));
  }
  const lineNights = newDays.map((d) => ({ day: d, amount: (oldBy.get(d) ?? addedPrice.get(d))! }));
  const lineTotal = lineNights.reduce((a, n) => a.add(n.amount), new Decimal(0));
  if (datesChange && lines.length > 1) throw new PmsError('invalid_request', 'Change the dates of a multi-room reservation from the reservation, not by dragging');
  const totalAfter = datesChange ? lineTotal : new Decimal(r.total);
  const answer = { total_before: new Decimal(r.total).toFixed(2), total_after: totalAfter.toFixed(2), currency: r.currency, nights_added: added, nights_removed: removed,
    type_change: typeChange, check_in: ci, check_out: co, room_id: target.roomId };
  if (m.dryRun) return answer;

  const before = { check_in: r.ci, check_out: r.co, room_id: line.room_id, room_type_id: line.room_type_id, total: r.total };
  if (datesChange) {
    const w = await writeReservation(c, {
      id: reservationId, hotelId, source: r.source, connectionId: r.connection_id, externalId: r.external_id, externalVersion: r.external_version, channel: r.channel,
      status: 'confirmed', checkIn: ci, checkOut: co, currency: r.currency, total: totalAfter.toFixed(2), taxIncluded: r.tax_included, commission: r.commission,
      guest: { name: r.guest_name, email: r.guest_email, phone: r.guest_phone }, paymentStatus: r.payment_status, paymentRef: r.payment_ref, bookedAt: r.booked_at,
      rooms: [{ roomTypeId: target.typeId, ratePlanId: line.rate_plan_id, adults: line.adults, children: line.children, nightly: lineNights.map((n) => ({ day: n.day, amount: n.amount.toFixed(2) })) }],
    } as any);
    const newLine = (await c.query('select id from reservation_room where reservation_id = $1 order by id limit 1', [reservationId])).rows[0].id;
    await c.query('update reservation_room set room_id = $2, upgraded_from_room_type_id = $3 where id = $1', [newLine, target.roomId, typeChange ? line.upgraded_from_room_type_id ?? line.room_type_id : line.upgraded_from_room_type_id]);
    if ((await negativeAvailability(c, w.affectedRoomTypes, w.affectedDays)).length) throw new PmsError('not_available', 'No room of this type is free for these dates');
    // M-04
    const folio = (await c.query(`select id from folio where reservation_id = $1 and status = 'open'`, [reservationId])).rows[0];
    if (folio) {
      await reverseAccommodation(c, hotelId, folio.id, 'Stay changed', m.userId);
      await postAccommodation(c, hotelId, folio.id, reservationId);
      await c.query(`update alert set status = 'closed' where dedupe_key = $1`, [`res_changed:${reservationId}`]);
    }
  } else {
    if (typeChange) {
      await lockRoomTypes(c, [line.room_type_id, target.typeId]);
      await c.query('update reservation_room set room_type_id = $2, upgraded_from_room_type_id = coalesce(upgraded_from_room_type_id, $3) where id = $1', [line.id, target.typeId, line.room_type_id]);
      await markAvailabilityDirty(c, hotelId, [line.room_type_id, target.typeId], newDays);
      if ((await negativeAvailability(c, [target.typeId], newDays)).length) throw new PmsError('not_available', 'No room of this type is free for these dates');
    }
    await c.query('update reservation_room set room_id = $2 where id = $1', [line.id, target.roomId]);
  }
  await c.query('update reservation set updated_at = now() where id = $1', [reservationId]);
  await c.query(`insert into stay_change (hotel_id, reservation_id, kind, before, after, user_id) values ($1,$2,$3,$4,$5,$6)`,
    [hotelId, reservationId, datesChange ? 'dates' : typeChange ? 'upgrade' : 'move', JSON.stringify(before), JSON.stringify({ ...answer }), m.userId]);
  return answer;
}

/** M-05 */
export async function lockStay(c: Tx, hotelId: string, reservationId: string, lineId: string, locked: boolean, userId: string) {
  const r = await c.query('update reservation_room set locked = $3 where id = $1 and reservation_id = $2 and hotel_id = $4 and room_id is not null returning id', [lineId, reservationId, locked, hotelId]);
  if (!r.rowCount) throw new PmsError('invalid_request', 'Assign a room before locking');
  await c.query(`insert into stay_change (hotel_id, reservation_id, kind, user_id) values ($1,$2,$3,$4)`, [hotelId, reservationId, locked ? 'lock' : 'unlock', userId]);
  return { locked };
}
