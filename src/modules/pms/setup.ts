/**
 * PMS setup: room types, rooms, rate plans, room closures, daily prices and restrictions (ADR-009).
 *  S-01 Nothing is deleted that a reservation may point to: room types, rooms and rate plans are deactivated (active = false).
 *  S-02 Every change that affects what can be sold marks the affected days for all channel connections
 *       (availability: rooms, closures; rates: prices and restrictions).
 *  S-03 Prices are tax excluded and in the rate plan's currency. A rate update covers at most 400 days.
 *  S-04 A closure (maintenance) may not cover a night on which the room is assigned to a live reservation.
 * All functions run inside a hotel transaction (tx), so RLS applies.
 */
import type { Tx } from '../../db.js';
import { lockRoomTypes, markAvailabilityDirty, markRateDirty, nights } from './reservations.js';

export class PmsError extends Error {
  constructor(public code: 'not_found' | 'conflict' | 'invalid_request' | 'room_occupied' | 'not_available' | 'invalid_state' | 'managed_by_channel' | 'balance_not_zero' | 'room_locked' | 'type_change' | 'capacity', message: string, public params: Record<string, unknown> = {}) { super(message); }
}

const HORIZON_DAYS = 500; // how far ahead availability is re-sent when a room is added or deactivated

function duplicate(e: unknown, what: string): never {
  if ((e as { code?: string }).code === '23505') throw new PmsError('conflict', `${what} already exists`);
  if ((e as { code?: string }).code === '23503') throw new PmsError('not_found', 'A referenced record was not found');
  throw e;
}

async function hotelToday(c: Tx, hotelId: string): Promise<string> {
  return (await c.query(`select (now() at time zone time_zone)::date::text d from hotel where id = $1`, [hotelId])).rows[0].d;
}

export async function horizon(c: Tx, hotelId: string) {
  const today = await hotelToday(c, hotelId);
  const end = new Date(today + 'T00:00:00Z'); end.setUTCDate(end.getUTCDate() + HORIZON_DAYS);
  return nights(today, end.toISOString().slice(0, 10));
}

// ---- Room types ----

export interface RoomTypeInput { code: string; name: string; adultCapacity: number; childCapacity: number; active?: boolean }

export async function createRoomType(c: Tx, hotelId: string, t: RoomTypeInput) {
  try {
    return (await c.query(
      `insert into room_type (hotel_id, code, name, adult_capacity, child_capacity) values ($1,$2,$3,$4,$5) returning id`,
      [hotelId, t.code, t.name, t.adultCapacity, t.childCapacity])).rows[0].id as string;
  } catch (e) { duplicate(e, 'A room type with this code'); }
}

export async function updateRoomType(c: Tx, hotelId: string, id: string, t: Partial<RoomTypeInput>) {
  try {
    const r = await c.query(
      `update room_type set code = coalesce($3, code), name = coalesce($4, name), adult_capacity = coalesce($5, adult_capacity),
         child_capacity = coalesce($6, child_capacity), active = coalesce($7, active) where id = $1 and hotel_id = $2 returning id`,
      [id, hotelId, t.code ?? null, t.name ?? null, t.adultCapacity ?? null, t.childCapacity ?? null, t.active ?? null]);
    if (!r.rowCount) throw new PmsError('not_found', 'Room type not found');
  } catch (e) { if (e instanceof PmsError) throw e; duplicate(e, 'A room type with this code'); }
  if (t.active !== undefined) await markAvailabilityDirty(c, hotelId, [id], await horizon(c, hotelId));
}

/** Room types with their rooms and rate plans (setup screen) */
export async function inventory(c: Tx, hotelId: string) {
  const types = (await c.query('select id, code, name, adult_capacity, child_capacity, active from room_type where hotel_id = $1 order by code', [hotelId])).rows;
  const rooms = (await c.query('select id, room_type_id, number, active from room where hotel_id = $1 order by number', [hotelId])).rows;
  const plans = (await c.query('select id, room_type_id, code, name, currency, refundable, prepayment_ratio::float8 as prepayment_ratio, active from rate_plan where hotel_id = $1 order by code', [hotelId])).rows;
  return types.map((t) => ({ ...t, rooms: rooms.filter((r) => r.room_type_id === t.id), rate_plans: plans.filter((p) => p.room_type_id === t.id) }));
}

// ---- Rooms ----

export async function createRoom(c: Tx, hotelId: string, r: { roomTypeId: string; number: string }) {
  let id: string;
  try {
    id = (await c.query(`insert into room (hotel_id, room_type_id, number) values ($1,$2,$3) returning id`, [hotelId, r.roomTypeId, r.number])).rows[0].id;
  } catch (e) { duplicate(e, 'A room with this number'); }
  await markAvailabilityDirty(c, hotelId, [r.roomTypeId], await horizon(c, hotelId));
  return id;
}

export async function updateRoom(c: Tx, hotelId: string, id: string, r: { number?: string; roomTypeId?: string; active?: boolean }) {
  const old = (await c.query('select room_type_id from room where id = $1 and hotel_id = $2', [id, hotelId])).rows[0];
  if (!old) throw new PmsError('not_found', 'Room not found');
  if ((r.roomTypeId && r.roomTypeId !== old.room_type_id) || r.active === false) {
    // a room that guests are assigned to cannot change type or be deactivated
    const live = await c.query(
      `select 1 from reservation_room rr join reservation res on res.id = rr.reservation_id
       where rr.room_id = $1 and res.status in ('confirmed', 'hold') and res.checked_out_at is null and res.check_out > $2::date limit 1`,
      [id, await hotelToday(c, hotelId)]);
    if (live.rowCount) throw new PmsError('room_occupied', 'Guests are assigned to this room; move them first');
  }
  try {
    await c.query(`update room set number = coalesce($3, number), room_type_id = coalesce($4, room_type_id), active = coalesce($5, active) where id = $1 and hotel_id = $2`,
      [id, hotelId, r.number ?? null, r.roomTypeId ?? null, r.active ?? null]);
  } catch (e) { duplicate(e, 'A room with this number'); }
  await markAvailabilityDirty(c, hotelId, [...new Set([old.room_type_id, r.roomTypeId ?? old.room_type_id])], await horizon(c, hotelId));
}

// ---- Closures (maintenance / out of order). end_date exclusive ----

export async function closeRoom(c: Tx, hotelId: string, x: { roomId: string; startDate: string; endDate: string; reason?: string }) {
  if (x.endDate <= x.startDate) throw new PmsError('invalid_request', 'end_date must be after start_date');
  const room = (await c.query('select room_type_id from room where id = $1 and hotel_id = $2', [x.roomId, hotelId])).rows[0];
  if (!room) throw new PmsError('not_found', 'Room not found');
  await lockRoomTypes(c, [room.room_type_id]);
  // S-04
  const busy = await c.query(
    `select res.id from reservation_room rr join reservation res on res.id = rr.reservation_id
     where rr.room_id = $1 and res.status in ('confirmed', 'hold') and res.check_in < $3::date and res.check_out > $2::date limit 1`,
    [x.roomId, x.startDate, x.endDate]);
  if (busy.rowCount) throw new PmsError('room_occupied', 'A guest is assigned to this room on these dates', { reservationId: busy.rows[0].id });
  const id = (await c.query(`insert into room_closure (hotel_id, room_id, start_date, end_date, reason) values ($1,$2,$3,$4,$5) returning id`,
    [hotelId, x.roomId, x.startDate, x.endDate, x.reason ?? null])).rows[0].id as string;
  await markAvailabilityDirty(c, hotelId, [room.room_type_id], nights(x.startDate, x.endDate));
  return id;
}

export async function reopenRoom(c: Tx, hotelId: string, closureId: string) {
  const r = (await c.query(
    `delete from room_closure rc using room r where rc.id = $1 and rc.hotel_id = $2 and r.id = rc.room_id
     returning r.room_type_id, rc.start_date::text, rc.end_date::text`, [closureId, hotelId])).rows[0];
  if (!r) throw new PmsError('not_found', 'Closure not found');
  await markAvailabilityDirty(c, hotelId, [r.room_type_id], nights(r.start_date, r.end_date));
}

export async function closures(c: Tx, hotelId: string, from: string, to: string) {
  return (await c.query(
    `select id, room_id, start_date::text, end_date::text, reason from room_closure where hotel_id = $1 and start_date < $3::date and end_date > $2::date order by start_date`,
    [hotelId, from, to])).rows;
}

// ---- Rate plans ----

export interface RatePlanInput { roomTypeId: string; code: string; name: string; currency: 'EUR' | 'TRY'; refundable: boolean; prepaymentRatio: number; active?: boolean }

export async function createRatePlan(c: Tx, hotelId: string, p: RatePlanInput) {
  try {
    return (await c.query(
      `insert into rate_plan (hotel_id, room_type_id, code, name, currency, refundable, prepayment_ratio) values ($1,$2,$3,$4,$5,$6,$7) returning id`,
      [hotelId, p.roomTypeId, p.code, p.name, p.currency, p.refundable, p.prepaymentRatio])).rows[0].id as string;
  } catch (e) { duplicate(e, 'A rate plan with this code'); }
}

/** The currency and room type of a rate plan do not change (prices already entered are in that currency); create a new plan instead. */
export async function updateRatePlan(c: Tx, hotelId: string, id: string, p: Partial<Omit<RatePlanInput, 'roomTypeId' | 'currency'>>) {
  try {
    const r = await c.query(
      `update rate_plan set code = coalesce($3, code), name = coalesce($4, name), refundable = coalesce($5, refundable),
         prepayment_ratio = coalesce($6, prepayment_ratio), active = coalesce($7, active) where id = $1 and hotel_id = $2 returning id`,
      [id, hotelId, p.code ?? null, p.name ?? null, p.refundable ?? null, p.prepaymentRatio ?? null, p.active ?? null]);
    if (!r.rowCount) throw new PmsError('not_found', 'Rate plan not found');
  } catch (e) { if (e instanceof PmsError) throw e; duplicate(e, 'A rate plan with this code'); }
  if (p.active !== undefined) await markRateDirty(c, hotelId, id, await horizon(c, hotelId));
}

// ---- Daily prices and restrictions ----

export interface RateUpdate {
  from: string;            // inclusive
  to: string;              // inclusive
  weekdays?: number[];     // ISO 1 = Monday … 7 = Sunday; empty/missing = every day
  price?: string | null;   // null clears the price (not sellable)
  minStay?: number | null;
  maxStay?: number | null;
  closedToArrival?: boolean;
  closedToDeparture?: boolean;
  stopSell?: boolean;
}

const FIELDS: [keyof RateUpdate, string][] = [
  ['price', 'price'], ['minStay', 'min_stay'], ['maxStay', 'max_stay'],
  ['closedToArrival', 'closed_to_arrival'], ['closedToDeparture', 'closed_to_departure'], ['stopSell', 'stop_sell'],
];

/** Only the fields given are changed (S-03). Returns the number of days written. */
export async function setRates(c: Tx, hotelId: string, ratePlanId: string, u: RateUpdate): Promise<number> {
  if (u.to < u.from) throw new PmsError('invalid_request', '"to" must not be before "from"');
  const end = new Date(u.to + 'T00:00:00Z'); end.setUTCDate(end.getUTCDate() + 1);
  let days = nights(u.from, end.toISOString().slice(0, 10));
  if (days.length > 400) throw new PmsError('invalid_request', 'At most 400 days per update');
  if (u.weekdays?.length) days = days.filter((d) => u.weekdays!.includes(((new Date(d + 'T00:00:00Z').getUTCDay() + 6) % 7) + 1));
  const given = FIELDS.filter(([k]) => u[k] !== undefined);
  if (!given.length) throw new PmsError('invalid_request', 'Nothing to change');
  if (u.minStay != null && u.maxStay != null && u.maxStay < u.minStay) throw new PmsError('invalid_request', 'max_stay must not be below min_stay');
  if (!(await c.query('select 1 from rate_plan where id = $1 and hotel_id = $2', [ratePlanId, hotelId])).rowCount) throw new PmsError('not_found', 'Rate plan not found');
  if (!days.length) return 0;
  const cols = given.map(([, col]) => col);
  const vals = given.map(([k]) => u[k]);
  await c.query(
    `insert into daily_rate (hotel_id, rate_plan_id, day, ${cols.join(', ')})
     select $1, $2, d::date, ${cols.map((_, i) => `$${i + 4}`).join(', ')} from unnest($3::date[]) d
     on conflict (rate_plan_id, day) do update set ${cols.map((col) => `${col} = excluded.${col}`).join(', ')}${cols.includes('price') ? `,
       price_changed_at = case when daily_rate.price is distinct from excluded.price then now() else daily_rate.price_changed_at end` : ''}`,
    [hotelId, ratePlanId, days, ...vals]);
  await markRateDirty(c, hotelId, ratePlanId, days);
  return days.length;
}
