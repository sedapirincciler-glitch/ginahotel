/** Calendar moves (ADR-018, M-01..M-06). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { tx, type Db } from '../src/db.js';
import { buildApp } from '../src/api/app.js';
import { addMembership } from '../src/modules/auth/repository.js';
import { bearer, createAndLogIn, tempDb, type TestUser } from './helpers.js';

let db: Db, closeDb: () => Promise<void>, app: FastifyInstance;
let hotel: string, staff: TestUser, owner: TestUser, today: string;
const T: Record<string, { type: string; plan: string; rooms: string[] }> = {};
const addDays = (d: string, n: number) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const H = (p: string) => `/v1/hotels/${hotel}${p}`;
const call = (method: 'GET' | 'POST' | 'PUT', url: string, u: TestUser, payload?: unknown) => app.inject({ method, url, headers: bearer(u.token), ...(payload === undefined ? {} : { payload: payload as any }) });
const q = (sql: string, p: unknown[] = []) => tx(db, [hotel], (c) => c.query(sql, p));

async function book(code: string, ci: number, nights: number, name: string, room?: number, adults = 2) {
  const r = await call('POST', H('/reservations'), staff, { check_in: addDays(today, ci), check_out: addDays(today, ci + nights), room_type_id: T[code].type, rate_plan_id: T[code].plan, adults, children: 0, channel: 'phone', guest: { name } });
  expect(r.statusCode, r.body).toBe(201);
  const id = r.json().id as string;
  const line = (await q('select id from reservation_room where reservation_id = $1', [id])).rows[0].id as string;
  if (room != null) expect((await call('PUT', H(`/reservations/${id}/rooms/${line}`), staff, { room_id: T[code].rooms[room] })).statusCode).toBe(200);
  return { id, line };
}
const move = (id: string, b: Record<string, unknown>) => call('POST', H(`/reservations/${id}/move`), staff, b);
const lineOf = async (id: string) => (await q('select id, room_id, room_type_id, upgraded_from_room_type_id from reservation_room where reservation_id = $1', [id])).rows[0];

beforeAll(async () => {
  ({ db, close: closeDb } = await tempDb('moves'));
  app = await buildApp({ db, rateLimit: { general: 10_000, login: 10_000 } });
  hotel = (await db.query(`insert into hotel (name, room_count, reporting_currency) values ('Move Hotel', 4, 'EUR') returning id`)).rows[0].id;
  today = (await db.query(`select (now() at time zone time_zone)::date::text d from hotel where id = $1`, [hotel])).rows[0].d;
  const admin = (await db.query(`insert into app_user (email, name, is_platform_admin) values ('root@mv.test','Root',true) returning id`)).rows[0].id;
  owner = await createAndLogIn(app, db, { email: 'owner@mv.test', name: 'Owner' });
  staff = await createAndLogIn(app, db, { email: 'desk@mv.test', name: 'Desk' });
  const uid = async (e: string) => (await db.query('select id from app_user where email = $1', [e])).rows[0].id;
  await addMembership(db, await uid(owner.email), hotel, 'owner', admin);
  await addMembership(db, await uid(staff.email), hotel, 'staff', admin);
  for (const [code, adults, price, rooms] of [['STD', 2, '100', ['101', '102']], ['SUI', 3, '200', ['301', '302']]] as const) {
    const type = (await call('POST', H('/room-types'), owner, { code, name: code === 'STD' ? 'Standard' : 'Suite', adult_capacity: adults })).json().id;
    const ids = [];
    for (const n of rooms) ids.push((await call('POST', H('/rooms'), owner, { room_type_id: type, number: n })).json().id);
    const plan = (await call('POST', H('/rate-plans'), owner, { room_type_id: type, code: `${code}-BAR`, name: 'Flexible', currency: 'EUR' })).json().id;
    await call('PUT', H(`/rate-plans/${plan}/rates`), owner, { from: addDays(today, -3), to: addDays(today, 30), price });
    T[code] = { type, plan, rooms: ids };
  }
});
afterAll(async () => { await app?.close(); await closeDb?.(); });

describe('room moves (M-01, M-02, M-05)', () => {
  it('to another room of the same type; to an occupied room is refused', async () => {
    const a = await book('STD', 1, 2, 'Ana', 0);
    await book('STD', 1, 1, 'Bora', 1);
    expect((await move(a.id, { line_id: a.line, room_id: T.STD.rooms[1] })).json().error).toBe('room_occupied');
    const b = await book('STD', 5, 2, 'Cem', 0);
    expect((await move(b.id, { line_id: b.line, room_id: T.STD.rooms[1] })).statusCode).toBe(200);
    expect((await lineOf(b.id)).room_id).toBe(T.STD.rooms[1]);
  });

  it('upgrade to another type: must be confirmed, price stays, remembers the sold type; too many guests refused', async () => {
    const r = await book('STD', 8, 2, 'Deniz', 0);
    const first = await move(r.id, { line_id: r.line, room_id: T.SUI.rooms[0] });
    expect([first.statusCode, first.json().error, first.json().params]).toEqual([409, 'type_change', { from: 'Standard', to: 'Suite' }]);
    const dry = (await move(r.id, { line_id: r.line, room_id: T.SUI.rooms[0], dry_run: true })).json();
    expect([dry.total_before, dry.total_after, dry.type_change]).toEqual(['200.00', '200.00', { from: 'Standard', to: 'Suite' }]);
    expect((await move(r.id, { line_id: r.line, room_id: T.SUI.rooms[0], type_change: true })).statusCode).toBe(200);
    const l = await lineOf(r.id);
    expect([l.room_type_id, l.upgraded_from_room_type_id]).toEqual([T.SUI.type, T.STD.type]);
    expect((await q('select total::text t from reservation where id = $1', [r.id])).rows[0].t).toBe('200.00');
    const big = await book('SUI', 12, 1, 'Ece', 0, 3);
    expect((await move(big.id, { line_id: big.line, room_id: T.STD.rooms[0], type_change: true })).json().error).toBe('capacity');
  });

  it('a locked stay does not move until unlocked', async () => {
    const r = await book('STD', 15, 1, 'Fatma', 0);
    expect((await call('POST', H(`/reservations/${r.id}/rooms/${r.line}/lock`), staff, { locked: true })).statusCode).toBe(200);
    expect((await move(r.id, { line_id: r.line, room_id: T.STD.rooms[1] })).json().error).toBe('room_locked');
    await call('POST', H(`/reservations/${r.id}/rooms/${r.line}/lock`), staff, { locked: false });
    expect((await move(r.id, { line_id: r.line, room_id: T.STD.rooms[1] })).statusCode).toBe(200);
  });
});

describe('date changes (M-03, M-04, M-06)', () => {
  it('stretching keeps old night prices, prices new nights, follows the folio, and is logged', async () => {
    const r = await book('STD', 18, 2, 'Gül', 0);
    await q(`update daily_rate set price = 150 where rate_plan_id = $1 and day = $2`, [T.STD.plan, addDays(today, 20)]);
    await call('GET', H(`/reservations/${r.id}/folio`), staff); // opens the folio
    const dry = (await move(r.id, { line_id: r.line, check_out: addDays(today, 21), dry_run: true })).json();
    expect([dry.total_before, dry.total_after, dry.nights_added]).toEqual(['200.00', '350.00', [addDays(today, 20)]]);
    expect((await q('select check_out::text co from reservation where id = $1', [r.id])).rows[0].co).toBe(addDays(today, 20)); // dry run changed nothing
    expect((await move(r.id, { line_id: r.line, check_out: addDays(today, 21) })).statusCode).toBe(200);
    const res = (await q('select total::text total, check_out::text co from reservation where id = $1', [r.id])).rows[0];
    expect([res.total, res.co]).toEqual(['350.00', addDays(today, 21)]);
    expect((await lineOf(r.id)).room_id).toBe(T.STD.rooms[0]); // the room stays
    const bal = (await q(`select coalesce(sum(l.amount),0)::text b from folio f join folio_line l on l.folio_id = f.id where f.reservation_id = $1`, [r.id])).rows[0].b;
    expect(Number(bal)).toBe(350);
    expect((await q(`select kind from stay_change where reservation_id = $1`, [r.id])).rows.map((x) => x.kind)).toEqual(['dates']);
  });

  it('moving to dates with no free room is refused; channel reservations and past arrivals are refused', async () => {
    await book('SUI', 24, 2, 'H1', 0); await book('SUI', 24, 2, 'H2', 1);
    const r = await book('SUI', 20, 2, 'Irmak');
    expect((await move(r.id, { line_id: r.line, check_in: addDays(today, 24), check_out: addDays(today, 26) })).json().error).toBe('not_available');
    expect((await move(r.id, { line_id: r.line, check_in: addDays(today, -1), check_out: addDays(today, 1) })).json().error).toBe('invalid_request');
    await q(`update reservation set source = 'channel_manager' where id = $1`, [r.id]);
    expect((await move(r.id, { line_id: r.line, check_out: addDays(today, 23) })).json().error).toBe('managed_by_channel');
    expect((await move(r.id, { line_id: r.line, room_id: T.SUI.rooms[0] })).statusCode).toBe(200); // a room change is fine for channel bookings
  });
});
