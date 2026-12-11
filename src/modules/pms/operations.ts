/**
 * Front-desk operations (ADR-009): calendar, reservation list, manual reservation, cancellation, room assignment, check-in, check-out.
 *  O-01 A manual reservation uses the same price rules as the booking engine unless the desk gives a nightly price
 *       (a discount or a negotiated rate); it can never oversell (not_available).
 *  O-02 Channel-manager reservations are cancelled or changed on the channel, never here (managed_by_channel).
 *  O-03 Cancelling frees the rooms, takes the nights out of revenue (counts = false) and reverses the accommodation charges.
 *       Cancellation fees and refunds are posted by the desk until the cancellation policy is decided ([open question]).
 *  O-04 A room is assigned only from the reservation's room type, if it is active, not closed and not assigned to another
 *       live reservation on any of those nights.
 *  O-05 Check-in: confirmed, from the arrival day (hotel time zone) until departure; rooms without assignment are assigned
 *       automatically; fails if no room is free.
 *  O-06 Check-out: only after check-in. The folio balance must be 0, unless the desk forces it — then an alert stays open
 *       (FOL-CHECKOUT-BALANCE) until the balance is settled. A folio at 0 is closed.
 * All functions run inside a hotel transaction (tx), so RLS applies.
 */
import { onCheckout } from '../tasks/tasks.js';
import { Decimal } from 'decimal.js';
import type { Tx } from '../../db.js';
import { closeFolio, ensureFolio, folioSummary, reverseAccommodation } from '../folio/folio.js';
import { lockRoomTypes, markAvailabilityDirty, negativeAvailability, nights, openAlert, writeReservation } from './reservations.js';
import { PmsError } from './setup.js';
import { enqueue } from '../../integration/jobs.js';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function range(from: string, to: string, max: number) {
  if (!DATE.test(from) || !DATE.test(to) || to <= from) throw new PmsError('invalid_request', '"to" must be after "from" (YYYY-MM-DD)');
  const days = nights(from, to);
  if (days.length > max) throw new PmsError('invalid_request', `At most ${max} days`, { max });
  return days;
}

async function hotelToday(c: Tx, hotelId: string): Promise<string> {
  return (await c.query(`select (now() at time zone time_zone)::date::text d from hotel where id = $1`, [hotelId])).rows[0].d;
}

// ---- Calendar ----

/** Availability, prices and room assignments for [from, to). Up to 62 days. */
export async function calendar(c: Tx, hotelId: string, from: string, to: string) {
  const days = range(from, to, 62);
  const types = (await c.query('select id, code, name, adult_capacity from room_type where hotel_id = $1 and active order by code', [hotelId])).rows;
  const avail = (await c.query(
    `select t as room_type_id, d::date::text as day, available_rooms(t, d::date) as available
     from unnest($1::uuid[]) t cross join unnest($2::date[]) d`, [types.map((t) => t.id), days])).rows;
  const rates = (await c.query(
    `select rp.id as rate_plan_id, rp.room_type_id, rp.code, rp.name, rp.currency, dr.day::text, dr.price, dr.min_stay, dr.max_stay,
            dr.closed_to_arrival, dr.closed_to_departure, dr.stop_sell
     from rate_plan rp left join daily_rate dr on dr.rate_plan_id = rp.id and dr.day >= $2 and dr.day < $3
     where rp.hotel_id = $1 and rp.active order by rp.code, dr.day`, [hotelId, from, to])).rows;
  const rooms = (await c.query('select id, room_type_id, number from room where hotel_id = $1 and active order by number', [hotelId])).rows;
  const stays = (await c.query(
    `select rr.room_id, rr.id as reservation_room_id, res.id as reservation_id, res.status, res.guest_name, res.channel,
            res.check_in::text, res.check_out::text, res.checked_in_at is not null as checked_in, res.checked_out_at is not null as checked_out,
            rr.locked, rr.upgraded_from_room_type_id is not null as upgraded, res.source = 'channel_manager' as from_channel, rr.adults, rr.children
     from reservation_room rr join reservation res on res.id = rr.reservation_id
     where rr.hotel_id = $1 and rr.room_id is not null and res.check_in < $3::date and res.check_out > $2::date
       and (res.status = 'confirmed' or (res.status = 'hold' and res.hold_expires_at > now()))`, [hotelId, from, to])).rows;
  const unassigned = (await c.query(
    `select rr.room_type_id, rr.id as reservation_room_id, res.id as reservation_id, res.guest_name, res.check_in::text, res.check_out::text, res.channel,
            res.source = 'channel_manager' as from_channel
     from reservation_room rr join reservation res on res.id = rr.reservation_id
     where rr.hotel_id = $1 and rr.room_id is null and res.status = 'confirmed' and res.check_in < $3::date and res.check_out > $2::date
     order by res.check_in`, [hotelId, from, to])).rows;
  const closed = (await c.query(
    `select id, room_id, start_date::text, end_date::text, reason from room_closure where hotel_id = $1 and start_date < $3::date and end_date > $2::date`,
    [hotelId, from, to])).rows;
  return {
    from, to, days,
    room_types: types.map((t) => {
      const plans = new Map<string, any>();
      for (const r of rates.filter((x) => x.room_type_id === t.id)) {
        if (!plans.has(r.rate_plan_id)) plans.set(r.rate_plan_id, { id: r.rate_plan_id, code: r.code, name: r.name, currency: r.currency, days: {} });
        if (r.day) plans.get(r.rate_plan_id).days[r.day] = {
          price: r.price == null ? null : new Decimal(r.price).toFixed(2), min_stay: r.min_stay, max_stay: r.max_stay,
          closed_to_arrival: r.closed_to_arrival, closed_to_departure: r.closed_to_departure, stop_sell: r.stop_sell };
      }
      return {
        id: t.id, code: t.code, name: t.name, adult_capacity: t.adult_capacity,
        available: Object.fromEntries(avail.filter((a) => a.room_type_id === t.id).map((a) => [a.day, a.available])),
        rate_plans: [...plans.values()],
        rooms: rooms.filter((r) => r.room_type_id === t.id).map((r) => ({
          id: r.id, number: r.number,
          stays: stays.filter((s) => s.room_id === r.id).map(({ room_id: _r, ...s }) => s),
          closures: closed.filter((x) => x.room_id === r.id).map(({ room_id: _r, ...x }) => x),
        })),
        unassigned: unassigned.filter((u) => u.room_type_id === t.id).map(({ room_type_id: _t, ...u }) => u),
      };
    }),
  };
}

// ---- List and detail ----

export interface ListFilter { from: string; to: string; kind: 'stay' | 'arrival' | 'departure' | 'booked'; status?: string; q?: string }

export async function listReservations(c: Tx, hotelId: string, f: ListFilter) {
  range(f.from, f.to, 400);
  const where = {
    stay: 'res.check_in < $3::date and res.check_out > $2::date',
    arrival: 'res.check_in >= $2::date and res.check_in < $3::date',
    departure: 'res.check_out >= $2::date and res.check_out < $3::date',
    booked: '(res.booked_at at time zone h.time_zone)::date >= $2::date and (res.booked_at at time zone h.time_zone)::date < $3::date',
  }[f.kind];
  const rows = (await c.query(
    `select res.id, res.status, res.source, res.channel, res.check_in::text, res.check_out::text, res.guest_name, res.currency, res.total,
            res.payment_status, res.checked_in_at, res.checked_out_at, res.booked_at, res.overbooked, res.unmapped,
            coalesce((select sum(l.amount) from folio fo join folio_line l on l.folio_id = fo.id where fo.reservation_id = res.id), null) as balance,
            (select json_agg(json_build_object('room_type', coalesce(rt.name, rr.external_room_type), 'room', ro.number) order by rr.id)
               from reservation_room rr left join room_type rt on rt.id = rr.room_type_id left join room ro on ro.id = rr.room_id
              where rr.reservation_id = res.id) as rooms
     from reservation res join hotel h on h.id = res.hotel_id
     where res.hotel_id = $1 and ${where}
       and ($4::text is null or res.status = $4) and ($5::text is null or res.guest_name ilike '%' || $5 || '%' or res.external_id = $5)
     order by res.check_in, res.guest_name limit 500`, [hotelId, f.from, f.to, f.status ?? null, f.q ?? null])).rows;
  return rows.map((r) => ({ ...r, total: new Decimal(r.total).toFixed(2), balance: r.balance == null ? null : new Decimal(r.balance).toFixed(2) }));
}

export async function reservationDetail(c: Tx, hotelId: string, id: string) {
  const r = (await c.query(
    `select id, status, source, channel, external_id, check_in::text, check_out::text, currency, total, tax_included, commission,
            guest_name, guest_email, guest_phone, payment_status, booked_at, cancelled_at, cancel_reason, checked_in_at, checked_out_at,
            hold_expires_at, overbooked, unmapped
     from reservation where id = $1 and hotel_id = $2`, [id, hotelId])).rows[0];
  if (!r) throw new PmsError('not_found', 'Reservation not found');
  const rooms = (await c.query(
    `select rr.id, rr.room_type_id, rt.name as room_type, rr.rate_plan_id, rp.name as rate_plan, rr.room_id, ro.number as room,
            rr.adults, rr.children, rr.external_room_type, rr.external_rate_plan, rr.locked, ut.name as upgraded_from
     from reservation_room rr left join room_type ut on ut.id = rr.upgraded_from_room_type_id left join room_type rt on rt.id = rr.room_type_id left join rate_plan rp on rp.id = rr.rate_plan_id
     left join room ro on ro.id = rr.room_id where rr.reservation_id = $1 order by rr.id`, [id])).rows;
  return { ...r, total: new Decimal(r.total).toFixed(2), commission: r.commission == null ? null : new Decimal(r.commission).toFixed(2), rooms };
}

// ---- Manual reservation ----

export interface ManualReservation {
  checkIn: string; checkOut: string; roomTypeId: string; ratePlanId: string; adults: number; children: number;
  guest: { name: string; email?: string; phone?: string };
  channel: 'phone' | 'walk_in' | 'email' | 'agency' | 'other';
  /** Tax-excluded price per night given by the desk (O-01). Missing: from the daily rates. */
  nightlyPrice?: string;
  userId: string;
}

export async function createManualReservation(c: Tx, hotelId: string, m: ManualReservation) {
  const days = range(m.checkIn, m.checkOut, 60);
  await lockRoomTypes(c, [m.roomTypeId]);
  const plan = (await c.query(
    `select rp.currency, rt.adult_capacity, rt.child_capacity, h.vat_rate, h.accommodation_tax_rate, h.booking_source
     from rate_plan rp join room_type rt on rt.id = rp.room_type_id join hotel h on h.id = rp.hotel_id
     where rp.id = $1 and rp.room_type_id = $2 and rp.hotel_id = $3 and rp.active and rt.active`, [m.ratePlanId, m.roomTypeId, hotelId])).rows[0];
  if (!plan) throw new PmsError('not_found', 'Room type or rate plan not found');
  if (plan.booking_source !== 'gina_pms') throw new PmsError('invalid_state', 'This hotel keeps its reservations in an external PMS');
  if (m.adults > plan.adult_capacity || m.children > plan.child_capacity) throw new PmsError('invalid_request', 'Too many guests for this room type', { adults: plan.adult_capacity, children: plan.child_capacity });
  let net: Decimal[];
  if (m.nightlyPrice != null) net = days.map(() => new Decimal(m.nightlyPrice!));
  else {
    const rates = (await c.query('select day::text, price from daily_rate where rate_plan_id = $1 and day = any($2::date[])', [m.ratePlanId, days])).rows;
    const byDay = new Map(rates.map((r) => [r.day, r.price]));
    const missing = days.filter((d) => byDay.get(d) == null);
    if (missing.length) throw new PmsError('invalid_request', 'No price for some nights; enter a nightly price', { nights: missing });
    net = days.map((d) => new Decimal(byDay.get(d)));
  }
  const taxed = plan.vat_rate != null && plan.accommodation_tax_rate != null;
  const gross = net.map((n) => taxed ? n.mul(new Decimal(1).add(plan.vat_rate).add(plan.accommodation_tax_rate)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP) : n);
  const total = gross.reduce((a, b) => a.add(b), new Decimal(0));
  const w = await writeReservation(c, {
    hotelId, source: 'manual', channel: m.channel, status: 'confirmed', checkIn: m.checkIn, checkOut: m.checkOut,
    currency: plan.currency, total: total.toFixed(2), taxIncluded: taxed, guest: m.guest, paymentStatus: 'hotel_to_collect',
    rooms: [{ roomTypeId: m.roomTypeId, ratePlanId: m.ratePlanId, adults: m.adults, children: m.children, nightly: days.map((d, i) => ({ day: d, amount: gross[i].toFixed(2) })) }],
  });
  if ((await negativeAvailability(c, w.affectedRoomTypes, w.affectedDays)).length) throw new PmsError('not_available', 'No room of this type is free for these dates');
  await c.query('update reservation set created_by_user_id = $2 where id = $1', [w.id, m.userId]);
  await ensureFolio(c, hotelId, w.id);
  return w.id;
}

// ---- Cancellation ----

export async function cancelReservation(c: Tx, hotelId: string, id: string, reason: string, userId: string) {
  const r = (await c.query('select id, source, status, check_in::text, check_out::text, checked_in_at from reservation where id = $1 and hotel_id = $2 for update', [id, hotelId])).rows[0];
  if (!r) throw new PmsError('not_found', 'Reservation not found');
  if (r.source === 'channel_manager' || r.source === 'external_pms') throw new PmsError('managed_by_channel', 'Cancel this reservation on the channel it came from');
  if (r.checked_in_at) throw new PmsError('invalid_state', 'The guest has checked in; check out instead');
  if (r.status !== 'confirmed' && r.status !== 'hold') throw new PmsError('invalid_state', `The reservation is ${r.status}`, { status: r.status });
  const types = (await c.query('select room_type_id from reservation_room where reservation_id = $1 and room_type_id is not null', [id])).rows.map((x) => x.room_type_id);
  await lockRoomTypes(c, types);
  await c.query(`update reservation set status = 'cancelled', cancelled_at = now(), cancel_reason = $2, hold_expires_at = null, updated_at = now() where id = $1`, [id, reason]);
  await c.query(`update night_revenue set counts = false where reservation_room_id in (select id from reservation_room where reservation_id = $1)`, [id]);
  await c.query(`update payment set status = 'expired', updated_at = now() where reservation_id = $1 and status = 'pending'`, [id]);
  await markAvailabilityDirty(c, hotelId, types, nights(r.check_in, r.check_out));
  const folio = (await c.query(`select id from folio where reservation_id = $1 and status = 'open'`, [id])).rows[0];
  if (folio) await reverseAccommodation(c, hotelId, folio.id, `cancelled: ${reason}`, userId);
}

// ---- Room assignment ----

async function roomIsFree(c: Tx, roomId: string, reservationRoomId: string, checkIn: string, checkOut: string) {
  const clash = await c.query(
    `select 1 from reservation_room rr join reservation res on res.id = rr.reservation_id
     where rr.room_id = $1 and rr.id <> $2 and res.check_in < $4::date and res.check_out > $3::date
       and (res.status = 'confirmed' or (res.status = 'hold' and res.hold_expires_at > now())) and res.checked_out_at is null
     union all
     select 1 from room_closure where room_id = $1 and start_date < $4::date and end_date > $3::date limit 1`,
    [roomId, reservationRoomId, checkIn, checkOut]);
  return !clash.rowCount;
}

/** O-04. roomId null removes the assignment. */
export async function assignRoom(c: Tx, hotelId: string, reservationId: string, reservationRoomId: string, roomId: string | null) {
  const rr = (await c.query(
    `select rr.id, rr.room_type_id, res.check_in::text, res.check_out::text, res.status, res.checked_out_at
     from reservation_room rr join reservation res on res.id = rr.reservation_id
     where rr.id = $1 and rr.reservation_id = $2 and rr.hotel_id = $3`, [reservationRoomId, reservationId, hotelId])).rows[0];
  if (!rr) throw new PmsError('not_found', 'Reservation room not found');
  if (rr.status !== 'confirmed' || rr.checked_out_at) throw new PmsError('invalid_state', 'Rooms are assigned only to live confirmed reservations');
  await lockRoomTypes(c, [rr.room_type_id]);
  if (roomId) {
    const room = (await c.query('select room_type_id, active from room where id = $1 and hotel_id = $2', [roomId, hotelId])).rows[0];
    if (!room) throw new PmsError('not_found', 'Room not found');
    if (!room.active || room.room_type_id !== rr.room_type_id) throw new PmsError('invalid_request', 'The room must be active and of the reserved room type');
    if (!(await roomIsFree(c, roomId, rr.id, rr.check_in, rr.check_out))) throw new PmsError('room_occupied', 'The room is not free on these nights');
  }
  await c.query('update reservation_room set room_id = $2 where id = $1', [rr.id, roomId]);
}

export async function autoAssign(c: Tx, hotelId: string, reservationId: string) {
  const rooms = (await c.query(
    `select rr.id, rr.room_type_id, res.check_in::text, res.check_out::text from reservation_room rr join reservation res on res.id = rr.reservation_id
     where rr.reservation_id = $1 and rr.room_id is null`, [reservationId])).rows;
  await lockRoomTypes(c, rooms.map((r) => r.room_type_id));
  for (const rr of rooms) {
    if (!rr.room_type_id) throw new PmsError('invalid_state', 'A room of this reservation is not mapped to a room type');
    const candidates = (await c.query(`select id from room where room_type_id = $1 and hotel_id = $2 and active
       order by case hk_status when 'inspected' then 0 when 'clean' then 1 when 'cleaning' then 2 else 3 end, number`, [rr.room_type_id, hotelId])).rows;
    let chosen: string | undefined;
    for (const cand of candidates) if (await roomIsFree(c, cand.id, rr.id, rr.check_in, rr.check_out)) { chosen = cand.id; break; }
    if (!chosen) throw new PmsError('not_available', 'No free room of this type to assign');
    await c.query('update reservation_room set room_id = $2 where id = $1', [rr.id, chosen]);
  }
}

// ---- Check-in / check-out ----

export async function checkIn(c: Tx, hotelId: string, id: string) {
  const r = (await c.query('select status, check_in::text, check_out::text, checked_in_at from reservation where id = $1 and hotel_id = $2 for update', [id, hotelId])).rows[0];
  if (!r) throw new PmsError('not_found', 'Reservation not found');
  if (r.status !== 'confirmed') throw new PmsError('invalid_state', `The reservation is ${r.status}`, { status: r.status });
  if (r.checked_in_at) throw new PmsError('invalid_state', 'Already checked in');
  const today = await hotelToday(c, hotelId);
  if (today < r.check_in || today >= r.check_out) throw new PmsError('invalid_state', 'Check-in is possible from the arrival day until departure', { today, checkIn: r.check_in });
  await autoAssign(c, hotelId, id);
  await c.query('update reservation set checked_in_at = now(), updated_at = now() where id = $1', [id]);
  await ensureFolio(c, hotelId, id);
}

export async function checkOut(c: Tx, hotelId: string, id: string, opts: { force?: boolean; userId: string }) {
  const r = (await c.query('select status, checked_in_at, checked_out_at from reservation where id = $1 and hotel_id = $2 for update', [id, hotelId])).rows[0];
  if (!r) throw new PmsError('not_found', 'Reservation not found');
  if (!r.checked_in_at || r.checked_out_at) throw new PmsError('invalid_state', 'Check-out is possible only for a guest who is checked in');
  const folioId = await ensureFolio(c, hotelId, id);
  const f = await folioSummary(c, folioId);
  const balance = new Decimal(f.balance);
  if (!balance.isZero() && !opts.force) throw new PmsError('balance_not_zero', `The folio balance is ${f.balance} ${f.currency}`, { balance: f.balance, currency: f.currency });
  await c.query('update reservation set checked_out_at = now(), updated_at = now() where id = $1', [id]);
  // self check-in (ADR-013, C-08): revoke the door code and report KBS check-out, through the job queue
  if ((await c.query('select 1 from checkin where reservation_id = $1', [id])).rowCount)
    await enqueue(c, { kind: 'checkin.checkout', idempotencyKey: `checkin:out:${id}`, hotelId, payload: { reservationId: id } });
  await onCheckout(c, hotelId, id); // tasks (ADR-015, T-01)
  if (balance.isZero()) await closeFolio(c, folioId, opts.userId);
  else await openAlert(c, { hotelId, rule: 'FOL-CHECKOUT-BALANCE', priority: 'high', key: `checkout_balance:${id}`,
    message: 'A guest checked out with an open folio balance.', reason: { reservationId: id, balance: f.balance, currency: f.currency, userId: opts.userId } });
  return { balance: f.balance, currency: f.currency, folioClosed: balance.isZero() };
}
