/** Tasks and housekeeping (ADR-015, T-01..T-07) through the API. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createHash } from 'node:crypto';
import { tx, type Db } from '../src/db.js';
import { buildApp } from '../src/api/app.js';
import { addMembership } from '../src/modules/auth/repository.js';
import { bearer, createAndLogIn, tempDb, type TestUser } from './helpers.js';

let db: Db, closeDb: () => Promise<void>, app: FastifyInstance;
let hotel: string, other: string, owner: TestUser, staff: TestUser, otherOwner: TestUser, staffId: string;
let dlx: string, bar: string, rooms: Record<string, string> = {}, today: string;
const addDays = (d: string, n: number) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const H = (p: string, h = hotel) => `/v1/hotels/${h}${p}`;
const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, u?: TestUser, payload?: unknown) =>
  app.inject({ method, url, headers: u ? bearer(u.token) : {}, ...(payload === undefined ? {} : { payload: payload as any }) });
const q = (sql: string, p: unknown[] = []) => tx(db, [hotel], (c) => c.query(sql, p));
const room = async (no: string) => (await q('select hk_status, dnd from room where id = $1', [rooms[no]])).rows[0];

async function stay(name: string, ci: number, nights: number, roomNo: string) {
  const r = await call('POST', H('/reservations'), staff, { check_in: addDays(today, ci), check_out: addDays(today, ci + nights),
    room_type_id: dlx, rate_plan_id: bar, adults: 1, children: 0, channel: 'phone', guest: { name } });
  expect(r.statusCode, r.body).toBe(201);
  const id = r.json().id as string;
  const line = (await q('select id from reservation_room where reservation_id = $1', [id])).rows[0].id;
  expect((await call('PUT', H(`/reservations/${id}/rooms/${line}`), staff, { room_id: rooms[roomNo] })).statusCode, 'assign').toBeLessThan(300);
  return id;
}
/** a stay that started earlier: checked in on its arrival day */
const checkedIn = (id: string) => q(`update reservation set checked_in_at = now() - interval '1 day' where id = $1`, [id]);

beforeAll(async () => {
  ({ db, close: closeDb } = await tempDb('tasks'));
  app = await buildApp({ db, rateLimit: { general: 10_000, login: 10_000 } });
  hotel = (await db.query(`insert into hotel (name, room_count, reporting_currency) values ('Task Hotel', 6, 'EUR') returning id`)).rows[0].id;
  other = (await db.query(`insert into hotel (name, room_count, reporting_currency) values ('Other', 4, 'EUR') returning id`)).rows[0].id;
  today = (await db.query(`select (now() at time zone time_zone)::date::text d from hotel where id = $1`, [hotel])).rows[0].d;
  const admin = (await db.query(`insert into app_user (email, name, is_platform_admin) values ('root@tk.test','Root',true) returning id`)).rows[0].id;
  owner = await createAndLogIn(app, db, { email: 'owner@tk.test', name: 'Owner' });
  staff = await createAndLogIn(app, db, { email: 'ayse@tk.test', name: 'Ayşe' });
  otherOwner = await createAndLogIn(app, db, { email: 'owner@other-tk.test', name: 'Other' });
  const uid = async (e: string) => (await db.query('select id from app_user where email = $1', [e])).rows[0].id;
  staffId = await uid(staff.email);
  await addMembership(db, await uid(owner.email), hotel, 'owner', admin);
  await addMembership(db, staffId, hotel, 'staff', admin);
  await addMembership(db, await uid(otherOwner.email), other, 'owner', admin);
  dlx = (await call('POST', H('/room-types'), owner, { code: 'DLX', name: 'Deluxe', adult_capacity: 2 })).json().id;
  for (const n of ['101', '102', '103', '104', '105', '106']) rooms[n] = (await call('POST', H('/rooms'), owner, { room_type_id: dlx, number: n })).json().id;
  bar = (await call('POST', H('/rate-plans'), owner, { room_type_id: dlx, code: 'BAR', name: 'Flexible', currency: 'EUR' })).json().id;
  expect((await call('PUT', H(`/rate-plans/${bar}/rates`), owner, { from: addDays(today, -5), to: addDays(today, 10), price: '100' })).statusCode).toBeLessThan(300);
});
afterAll(async () => { await app?.close(); await closeDb?.(); });

describe('check-out cleaning (T-01, T-04)', () => {
  it('check-out makes the room dirty and opens a high-priority task due at 14:00 when a guest arrives in that room today', async () => {
    const leaving = await stay('Leaving Guest', -2, 2, '101');
    await checkedIn(leaving);
    await stay('Arriving Guest', 0, 2, '101');
    expect((await call('POST', H(`/reservations/${leaving}/check-out`), staff, { force: true })).statusCode).toBeLessThan(300);
    expect((await room('101')).hk_status).toBe('dirty');
    const tasks = (await call('GET', H('/tasks'), staff)).json().tasks;
    const t = tasks.find((x: any) => x.room === '101' && x.kind === 'checkout_clean');
    expect([t.priority, t.source, t.status]).toEqual(['high', 'auto', 'open']);
    const board = (await call('GET', H(`/room-board?date=${today}`), staff)).json();
    const r101 = board.rooms.find((r: any) => r.number === '101');
    expect([r101.at_risk, r101.ready, r101.arriving.guest, r101.tasks.length]).toEqual([true, false, 'Arriving Guest', 1]);

    const act = (action: string, extra = {}) => call('POST', H(`/tasks/${t.id}/actions`), staff, { action, ...extra });
    expect((await act('start')).json().status).toBe('in_progress');
    expect((await room('101')).hk_status).toBe('cleaning');
    expect((await act('start')).statusCode).toBe(409);
    const done = (await act('done')).json();
    expect([done.status, done.assignee]).toEqual(['done', 'Ayşe']);
    expect(done.events.map((e: any) => e.kind)).toEqual(['done', 'start', 'created']);
    expect((await room('101')).hk_status).toBe('clean');
  });
});

describe('stay-over cleaning (T-02, T-03)', () => {
  it('every Nth night of an in-house stay, once per day, not for do-not-disturb rooms', async () => {
    expect((await call('PUT', H('/housekeeping/settings'), staff, { stayover_days: 2, request_minutes: 30, pin_requires_clean: true })).statusCode).toBe(403);
    expect((await call('PUT', H('/housekeeping/settings'), owner, { stayover_days: 2, request_minutes: 30, pin_requires_clean: true })).statusCode).toBe(200);
    const a = await stay('Two Nights Ago', -2, 4, '102');
    const b = await stay('Yesterday', -1, 3, '103');
    const c = await stay('Sleeping In', -2, 4, '104');
    for (const id of [a, b, c]) await checkedIn(id);
    await call('PATCH', H(`/housekeeping/rooms/${rooms['104']}`), staff, { dnd: true });
    const first = (await call('POST', H('/tasks/generate'), staff)).json().created;
    const again = (await call('POST', H('/tasks/generate'), staff)).json().created;
    expect([first, again]).toEqual([1, 0]);
    const so = (await call('GET', H('/tasks'), staff)).json().tasks.filter((x: any) => x.kind === 'stayover_clean').map((x: any) => x.room);
    expect(so).toEqual(['102']);
  });
});

describe('manual tasks, rooms by hand, guest requests (T-04, T-05)', () => {
  it('a task can be assigned only to the hotel team; rooms can be set by hand and the change is logged', async () => {
    const bad = await call('POST', H('/tasks'), staff, { kind: 'maintenance', title: 'AC drips', room_id: rooms['103'], assigned_to: '00000000-0000-0000-0000-000000000000' });
    expect(bad.statusCode).toBe(422);
    const ok = await call('POST', H('/tasks'), staff, { kind: 'maintenance', title: 'AC drips', room_id: rooms['103'], assigned_to: staffId, priority: 'urgent' });
    expect(ok.statusCode).toBe(201);
    expect((await call('GET', H(`/tasks?assignee=${staffId}`), staff)).json().tasks[0].title).toBe('AC drips'); // urgent first
    expect((await call('PATCH', H(`/housekeeping/rooms/${rooms['103']}`), staff, { hk_status: 'inspected' })).statusCode).toBe(200);
    expect((await q('select to_status from room_status_event where room_id = $1 order by id desc limit 1', [rooms['103']])).rows[0].to_status).toBe('inspected');
  });

  it('a guest request through the check-in link opens a high-priority task; when overdue an alert opens', async () => {
    const res = await stay('Guest With Link', 0, 2, '105');
    const token = 'gck_' + 'A'.repeat(30);
    await q(`insert into checkin (hotel_id, reservation_id, status, token_hash) values ($1,$2,'link_sent',$3)`, [hotel, res, createHash('sha256').update(token).digest('hex')]);
    const r = await call('POST', `/v1/checkin/${token}/requests`, undefined, { text: 'Two more towels please', category: 'request' });
    expect(r.statusCode, r.body).toBe(201);
    expect((await call('POST', `/v1/checkin/gck_${'B'.repeat(30)}/requests`, undefined, { text: 'hello there', category: 'request' })).statusCode).toBe(404);
    const t = (await q('select kind, priority, source, note, due_at > now() future from task where id = $1', [r.json().id])).rows[0];
    expect(t).toEqual({ kind: 'guest_request', priority: 'high', source: 'guest', note: 'Two more towels please', future: true });
    await q(`update task set due_at = now() - interval '1 minute' where id = $1`, [r.json().id]);
    const { runTaskJobs } = await import('../src/modules/tasks/tasks.js');
    expect((await runTaskJobs(db)).overdue).toBeGreaterThanOrEqual(1);
    expect((await q(`select count(*)::int n from alert where rule_code = 'TSK-OVERDUE' and status = 'open'`)).rows[0].n).toBeGreaterThanOrEqual(1);
    await call('POST', H(`/tasks/${r.json().id}/actions`), staff, { action: 'done' });
    expect((await q(`select status from alert where dedupe_key = $1`, [`task_overdue:${r.json().id}`])).rows[0].status).toBe('closed');
  });
});

describe('measures, isolation and the module gate (T-07, M-04)', () => {
  it('measures; another hotel sees nothing; with the module off the routes answer module_disabled', async () => {
    const m = (await call('GET', H(`/task-measures?from=${addDays(today, -7)}&to=${today}`), owner)).json();
    expect(m.cleaning[0]).toMatchObject({ type: 'DLX', n: 1 });
    expect(m.people[0].name).toBe('Ayşe');
    expect(m.ready_by_14.arrivals).toBeGreaterThan(0);
    expect((await call('GET', H('/tasks'), otherOwner)).statusCode).toBe(404);
    expect((await tx(db, [other], (c) => c.query('select count(*)::int n from task'))).rows[0].n).toBe(0);
    expect((await call('PUT', H('/modules/tasks'), owner, { enabled: false })).statusCode).toBe(200);
    expect((await call('GET', H('/tasks'), staff)).json().error).toBe('module_disabled');
    // check-out without the module: no task
    const quiet = await stay('Quiet Leave', -1, 1, '106');
    await checkedIn(quiet);
    const before = (await q('select count(*)::int n from task')).rows[0].n;
    await call('POST', H(`/reservations/${quiet}/check-out`), staff, { force: true });
    expect((await q('select count(*)::int n from task')).rows[0].n).toBe(before);
  });
});
