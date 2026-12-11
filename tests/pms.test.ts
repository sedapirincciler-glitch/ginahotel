/**
 * PMS setup and front-desk operations through the API (ADR-009): roles, hotel isolation, channel pushes,
 * manual reservations, room assignment, closures, check-in/out, cancellation, interface language.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { tx, type Db } from '../src/db.js';
import { buildApp } from '../src/api/app.js';
import { addMembership } from '../src/modules/auth/repository.js';
import { writeReservation } from '../src/modules/pms/reservations.js';
import { bearer, createAndLogIn, tempDb, type TestUser } from './helpers.js';

let db: Db, closeDb: () => Promise<void>, app: FastifyInstance;
let hotel: string, otherHotel: string, owner: TestUser, staff: TestUser, other: TestUser;
let dlx: string, std: string, bar: string, r101: string, r102: string, r201: string, channelConn: string;
let today: string;

const addDays = (d: string, n: number) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const H = (path: string) => `/v1/hotels/${hotel}${path}`;
const call = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, u: TestUser, payload?: unknown) =>
  app.inject({ method, url, headers: bearer(u.token), ...(payload === undefined ? {} : { payload: payload as any }) });
const q = (sql: string, p: unknown[] = []) => tx(db, [hotel], (c) => c.query(sql, p));
const available = async (type: string, day: string) => (await q('select available_rooms($1, $2) n', [type, day])).rows[0].n as number;

beforeAll(async () => {
  ({ db, close: closeDb } = await tempDb('pms'));
  app = await buildApp({ db, rateLimit: { general: 10_000, login: 10_000 } });
  hotel = (await db.query(`insert into hotel (name, room_count, reporting_currency, vat_rate, accommodation_tax_rate) values ('PMS Test', 3, 'EUR', 0.10, 0.02) returning id`)).rows[0].id;
  otherHotel = (await db.query(`insert into hotel (name, room_count, reporting_currency) values ('Other', 3, 'EUR') returning id`)).rows[0].id;
  today = (await db.query(`select (now() at time zone time_zone)::date::text d from hotel where id = $1`, [hotel])).rows[0].d;
  const admin = (await db.query(`insert into app_user (email, name, is_platform_admin) values ('root@gina.test','Root',true) returning id`)).rows[0].id;
  owner = await createAndLogIn(app, db, { email: 'owner@hotel.test', name: 'Owner' });
  staff = await createAndLogIn(app, db, { email: 'desk@hotel.test', name: 'Desk' });
  other = await createAndLogIn(app, db, { email: 'owner@other.test', name: 'Other Owner' });
  const id = async (e: string) => (await db.query('select id from app_user where email = $1', [e])).rows[0].id;
  await addMembership(db, await id(owner.email), hotel, 'owner', admin);
  await addMembership(db, await id(staff.email), hotel, 'staff', admin);
  await addMembership(db, await id(other.email), otherHotel, 'owner', admin);
});
afterAll(async () => { await app?.close(); await closeDb?.(); });

describe('setup', () => {
  it('the owner creates room types, rooms and a rate plan; duplicate codes → conflict', async () => {
    const t = await call('POST', H('/room-types'), owner, { code: 'DLX', name: 'Deluxe', adult_capacity: 2, child_capacity: 1 });
    expect(t.statusCode).toBe(201);
    dlx = t.json().id;
    std = (await call('POST', H('/room-types'), owner, { code: 'STD', name: 'Standard', adult_capacity: 2 })).json().id;
    expect((await call('POST', H('/room-types'), owner, { code: 'DLX', name: 'Again', adult_capacity: 2 })).json().error).toBe('conflict');
    r101 = (await call('POST', H('/rooms'), owner, { room_type_id: dlx, number: '101' })).json().id;
    r102 = (await call('POST', H('/rooms'), owner, { room_type_id: dlx, number: '102' })).json().id;
    r201 = (await call('POST', H('/rooms'), owner, { room_type_id: std, number: '201' })).json().id;
    expect((await call('POST', H('/rooms'), owner, { room_type_id: dlx, number: '101' })).json().error).toBe('conflict');
    const p = await call('POST', H('/rate-plans'), owner, { room_type_id: dlx, code: 'BAR', name: 'Flexible', currency: 'EUR', prepayment_ratio: 0.3 });
    expect(p.statusCode).toBe(201);
    bar = p.json().id;
    const inv = (await call('GET', H('/inventory'), staff)).json().room_types;
    expect(inv.map((x: any) => [x.code, x.rooms.length, x.rate_plans.length])).toEqual([['DLX', 2, 1], ['STD', 1, 0]]);
  });

  it('staff cannot change setup (403); another hotel cannot see it (404); no login → 401', async () => {
    expect((await call('POST', H('/room-types'), staff, { code: 'X', name: 'X', adult_capacity: 1 })).statusCode).toBe(403);
    expect((await call('PUT', H(`/rate-plans/${bar}/rates`), staff, { from: today, to: today, price: '1' })).statusCode).toBe(403);
    expect((await call('GET', H('/inventory'), other)).statusCode).toBe(404);
    // another hotel's IDs through one's own hotel: not found
    const own = `/v1/hotels/${otherHotel}/rooms/${r101}`;
    expect((await call('PATCH', own, other, { number: '999' })).json().error).toBe('not_found');
    expect((await app.inject({ method: 'GET', url: H('/inventory') })).statusCode).toBe(401);
  });

  it('prices for a range, only on chosen weekdays; changing one field keeps the others; channels are told', async () => {
    channelConn = (await q(`insert into integration_connection (hotel_id, domain, provider, name) values ($1,'channel_manager','fake','CM') returning id`, [hotel])).rows[0].id;
    await q(`insert into channel_mapping (connection_id, hotel_id, kind, internal_id, external_id) values ($1,$2,'room_type',$3,'RT'), ($1,$2,'rate_plan',$4,'RP')`, [channelConn, hotel, dlx, bar]);
    const from = today, to = addDays(today, 59);
    const r = await call('PUT', H(`/rate-plans/${bar}/rates`), owner, { from, to, price: '100.00' });
    expect(r.json()).toEqual({ days: 60 });
    // weekends 150 (Saturday 6, Sunday 7)
    const w = await call('PUT', H(`/rate-plans/${bar}/rates`), owner, { from, to, weekdays: [6, 7], price: '150' });
    expect(w.json().days).toBeGreaterThanOrEqual(16);
    expect(w.json().days).toBeLessThanOrEqual(18);
    await call('PUT', H(`/rate-plans/${bar}/rates`), owner, { from: addDays(today, 40), to: addDays(today, 40), stop_sell: true, min_stay: 2 });
    const d40 = (await q('select price, stop_sell, min_stay, extract(isodow from day)::int dow from daily_rate where rate_plan_id = $1 and day = $2', [bar, addDays(today, 40)])).rows[0];
    expect(d40).toMatchObject({ stop_sell: true, min_stay: 2, price: d40.dow >= 6 ? 150 : 100 });
    const pushes = (await q(`select count(*)::int n from channel_outbox where connection_id = $1 and rate_plan_id = $2`, [channelConn, bar])).rows[0].n;
    expect(pushes).toBe(60);
    expect((await call('PUT', H(`/rate-plans/${bar}/rates`), owner, { from: to, to: from, price: '1' })).json().error).toBe('invalid_request');
    expect((await call('PUT', H(`/rate-plans/${bar}/rates`), owner, { from, to })).json().error).toBe('invalid_request');
  });

  it('the calendar shows availability, prices and restrictions', async () => {
    const c = await call('GET', H(`/calendar?from=${today}&to=${addDays(today, 3)}`), staff);
    expect(c.statusCode).toBe(200);
    const d = c.json().room_types.find((x: any) => x.code === 'DLX');
    expect(d.available[today]).toBe(2);
    expect(d.rate_plans[0].days[today].price).toMatch(/^(100|150)\.00$/);
    expect(d.rooms.map((r: any) => r.number)).toEqual(['101', '102']);
    expect((await call('GET', H(`/calendar?from=${today}&to=${addDays(today, 90)}`), staff)).json().error).toBe('invalid_request');
  });
});

describe('manual reservations, rooms and stays', () => {
  let resA: string, resB: string;

  it('a manual reservation is priced from the daily rates with taxes and opens a folio with the nights', async () => {
    const r = await call('POST', H('/reservations'), staff, {
      check_in: addDays(today, 10), check_out: addDays(today, 12), room_type_id: dlx, rate_plan_id: bar, adults: 2, channel: 'phone', guest: { name: 'Mehmet Kaya', phone: '+905551112233' } });
    expect(r.statusCode).toBe(201);
    resA = r.json().id;
    const nets = (await q('select price from daily_rate where rate_plan_id = $1 and day in ($2, $3) order by day', [bar, addDays(today, 10), addDays(today, 11)])).rows.map((x) => Number(x.price));
    const expected = nets.reduce((a, n) => a + n * 1.12, 0).toFixed(2);
    expect(r.json()).toMatchObject({ status: 'confirmed', source: 'manual', channel: 'phone', total: expected, payment_status: 'hotel_to_collect' });
    const f = (await call('GET', H(`/reservations/${resA}/folio`), staff)).json();
    expect(f.charges).toBe(expected);
    expect(f.lines).toHaveLength(2);
    expect(f.lines[0].description).toMatch(/Accommodation .* Deluxe · Flexible/);
  });

  it('a nightly price from the desk overrides the rates; a third Deluxe on the same nights → not_available', async () => {
    const r = await call('POST', H('/reservations'), staff, {
      check_in: addDays(today, 10), check_out: addDays(today, 11), room_type_id: dlx, rate_plan_id: bar, adults: 1, channel: 'walk_in', nightly_price: '80', guest: { name: 'Zeynep' } });
    expect(r.json().total).toBe('89.60');
    resB = r.json().id;
    const full = await call('POST', H('/reservations'), staff, {
      check_in: addDays(today, 10), check_out: addDays(today, 11), room_type_id: dlx, rate_plan_id: bar, adults: 1, channel: 'phone', guest: { name: 'No room' } });
    expect(full.json().error).toBe('not_available');
    const tooMany = await call('POST', H('/reservations'), staff, {
      check_in: addDays(today, 20), check_out: addDays(today, 21), room_type_id: dlx, rate_plan_id: bar, adults: 4, channel: 'phone', guest: { name: 'Big' } });
    expect(tooMany.json()).toMatchObject({ error: 'invalid_request', params: { adults: 2 } });
  });

  it('room assignment: right type only, never two guests in one room', async () => {
    const lineA = (await call('GET', H(`/reservations/${resA}`), staff)).json().rooms[0].id;
    const lineB = (await call('GET', H(`/reservations/${resB}`), staff)).json().rooms[0].id;
    expect((await call('PUT', H(`/reservations/${resA}/rooms/${lineA}`), staff, { room_id: r201 })).json().error).toBe('invalid_request');
    expect((await call('PUT', H(`/reservations/${resA}/rooms/${lineA}`), staff, { room_id: r101 })).json().rooms[0].room).toBe('101');
    expect((await call('PUT', H(`/reservations/${resB}/rooms/${lineB}`), staff, { room_id: r101 })).json().error).toBe('room_occupied');
    expect((await call('PUT', H(`/reservations/${resB}/rooms/${lineB}`), staff, { room_id: r102 })).statusCode).toBe(200);
    const cal = (await call('GET', H(`/calendar?from=${addDays(today, 10)}&to=${addDays(today, 12)}`), staff)).json();
    const rooms = cal.room_types.find((x: any) => x.code === 'DLX').rooms;
    expect(rooms[0].stays[0]).toMatchObject({ reservation_id: resA, guest_name: 'Mehmet Kaya' });
  });

  it('a room with a guest cannot be closed or deactivated; a free one can, and availability follows', async () => {
    const busy = await call('POST', H('/room-closures'), staff, { room_id: r101, start_date: addDays(today, 11), end_date: addDays(today, 13), reason: 'Leak' });
    expect(busy.json()).toMatchObject({ error: 'room_occupied', params: { reservationId: resA } });
    expect((await call('PATCH', H(`/rooms/${r101}`), owner, { active: false })).json().error).toBe('room_occupied');
    const ok = await call('POST', H('/room-closures'), staff, { room_id: r101, start_date: addDays(today, 30), end_date: addDays(today, 32), reason: 'Paint' });
    expect(ok.statusCode).toBe(201);
    expect(await available(dlx, addDays(today, 30))).toBe(1);
    expect((await q(`select count(*)::int n from channel_outbox where connection_id = $1 and rate_plan_id = '00000000-0000-0000-0000-000000000000' and day = $2`, [channelConn, addDays(today, 31)])).rows[0].n).toBe(1);
    expect((await call('DELETE', H(`/room-closures/${ok.json().id}`), staff)).statusCode).toBe(200);
    expect(await available(dlx, addDays(today, 30))).toBe(2);
  });

  it('check-in only from the arrival day', async () => {
    expect((await call('POST', H(`/reservations/${resA}/check-in`), staff)).json().error).toBe('invalid_state');
  });

  it('check-in today assigns a free room; check-out needs a zero balance, then the folio closes', async () => {
    const r = (await call('POST', H('/reservations'), staff, {
      check_in: today, check_out: addDays(today, 1), room_type_id: dlx, rate_plan_id: bar, adults: 2, channel: 'walk_in', nightly_price: '100', guest: { name: 'Today Guest' } })).json();
    expect(r.rooms[0].room).toBeNull();
    expect((await call('POST', H(`/reservations/${r.id}/check-out`), staff, {})).json().error).toBe('invalid_state');
    const ci = await call('POST', H(`/reservations/${r.id}/check-in`), staff);
    expect(ci.json().rooms[0].room).toBe('101');
    expect(ci.json().checked_in_at).not.toBeNull();
    const co = await call('POST', H(`/reservations/${r.id}/check-out`), staff, {});
    expect(co.json()).toMatchObject({ error: 'balance_not_zero', params: { balance: '112.00', currency: 'EUR' } });
    await call('POST', H(`/reservations/${r.id}/folio/lines`), staff, { kind: 'payment', description: 'POS', amount: '112.00', method: 'pos' });
    expect((await call('POST', H(`/reservations/${r.id}/check-out`), staff, {})).json()).toEqual({ balance: '0.00', currency: 'EUR', folioClosed: true });
    expect((await call('GET', H(`/reservations/${r.id}/folio`), staff)).json().status).toBe('closed');
  });

  it('forced check-out with a balance leaves the folio open and an alert', async () => {
    const r = (await call('POST', H('/reservations'), staff, {
      check_in: today, check_out: addDays(today, 1), room_type_id: dlx, rate_plan_id: bar, adults: 1, channel: 'walk_in', nightly_price: '50', guest: { name: 'Leaves early' } })).json();
    await call('POST', H(`/reservations/${r.id}/check-in`), staff);
    expect((await call('POST', H(`/reservations/${r.id}/check-out`), staff, { force: true })).json()).toEqual({ balance: '56.00', currency: 'EUR', folioClosed: false });
    expect((await q(`select rule_code, status from alert where dedupe_key = $1`, [`checkout_balance:${r.id}`])).rows[0]).toEqual({ rule_code: 'FOL-CHECKOUT-BALANCE', status: 'open' });
  });

  it('cancel: room freed, nights out of revenue, accommodation charges reversed', async () => {
    const day = addDays(today, 10);
    expect(await available(dlx, day)).toBe(0);
    const c = await call('POST', H(`/reservations/${resB}/cancel`), staff, { reason: 'Guest called' });
    expect(c.json()).toMatchObject({ status: 'cancelled', cancel_reason: 'Guest called' });
    expect(await available(dlx, day)).toBe(1);
    expect((await q('select bool_or(counts) c from night_revenue nr join reservation_room rr on rr.id = nr.reservation_room_id where rr.reservation_id = $1', [resB])).rows[0].c).toBe(false);
    expect((await call('GET', H(`/reservations/${resB}/folio`), staff)).json()).toMatchObject({ charges: '0.00', balance: '0.00' });
    expect((await call('POST', H(`/reservations/${resB}/cancel`), staff, { reason: 'again' })).json().error).toBe('invalid_state');
    const list = (await call('GET', H(`/reservations?from=${day}&to=${addDays(day, 1)}&kind=arrival`), staff)).json().reservations;
    expect(list.map((x: any) => [x.guest_name, x.status])).toEqual([['Mehmet Kaya', 'confirmed'], ['Zeynep', 'cancelled']]);
    expect((await call('GET', H(`/reservations?from=${day}&to=${addDays(day, 1)}&q=mehmet`), staff)).json().reservations).toHaveLength(1);
  });

  it('a channel reservation is cancelled on the channel, not here; its room assignment survives a new revision', async () => {
    const input = {
      hotelId: hotel, source: 'channel_manager' as const, connectionId: channelConn, externalId: 'BK-77', externalVersion: 1, channel: 'booking.com',
      status: 'confirmed' as const, checkIn: addDays(today, 15), checkOut: addDays(today, 17), currency: 'EUR', total: '300.00', taxIncluded: false,
      guest: { name: 'OTA Guest' }, rooms: [{ roomTypeId: dlx, ratePlanId: bar, adults: 2, children: 0 }],
    };
    const id = await tx(db, [hotel], async (c) => (await writeReservation(c, input)).id);
    const line = (await call('GET', H(`/reservations/${id}`), staff)).json().rooms[0].id;
    await call('PUT', H(`/reservations/${id}/rooms/${line}`), staff, { room_id: r102 });
    const f = (await call('GET', H(`/reservations/${id}/folio`), staff)).json();
    expect(f.charges).toBe('300.00'); // OTA nights land on the folio too (F-06)
    expect((await call('POST', H(`/reservations/${id}/cancel`), staff, { reason: 'Guest asked' })).json().error).toBe('managed_by_channel');
    await tx(db, [hotel], (c) => writeReservation(c, { ...input, externalVersion: 2, total: '320.00' }));
    expect((await call('GET', H(`/reservations/${id}`), staff)).json().rooms[0].room).toBe('102');
    expect((await q(`select rule_code from alert where dedupe_key = $1`, [`res_changed:${id}`])).rows[0].rule_code).toBe('FOL-RES-CHANGED');
  });
});

describe('interface language (ADR-007)', () => {
  it('Turkish by default; the user switches to English; unsupported languages are refused', async () => {
    expect((await call('GET', '/v1/me', staff)).json().locale).toBe('tr');
    expect((await call('PATCH', '/v1/me', staff, { locale: 'en' })).json()).toEqual({ locale: 'en' });
    expect((await call('GET', '/v1/me', staff)).json().locale).toBe('en');
    expect((await call('PATCH', '/v1/me', staff, { locale: 'de' })).statusCode).toBe(400);
  });
});
