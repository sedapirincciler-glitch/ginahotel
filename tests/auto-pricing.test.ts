/** Rule-based automatic pricing (ADR-022, AA-01..AA-06). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { tx, type Db } from '../src/db.js';
import { buildApp } from '../src/api/app.js';
import { addMembership } from '../src/modules/auth/repository.js';
import { writeReservation } from '../src/modules/pms/reservations.js';
import { bearer, createAndLogIn, tempDb, type TestUser } from './helpers.js';

let db: Db, closeDb: () => Promise<void>, app: FastifyInstance;
let hotel: string, dlx: string, plan: string, owner: TestUser, staff: TestUser, today: string;
const addDays = (d: string, n: number) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const H = (p: string) => `/v1/hotels/${hotel}${p}`;
const call = (method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, u: TestUser, payload?: unknown) =>
  app.inject({ method, url, headers: bearer(u.token), ...(payload === undefined ? {} : { payload: payload as any }) });
const price = async (d: number) => (await db.query(`select price::float8 p from daily_rate where rate_plan_id = $1 and day = $2`, [plan, addDays(today, d)])).rows[0].p;
const refresh = async () => (await call('POST', H('/revenue/recommendations/refresh'), owner)).json();
const setAuto = (b: Record<string, unknown>) => call('PUT', H('/revenue/auto'), owner, b);

beforeAll(async () => {
  ({ db, close: closeDb } = await tempDb('autopricing'));
  app = await buildApp({ db, rateLimit: { general: 10_000, login: 10_000 } });
  hotel = (await db.query(`insert into hotel (name, room_count, reporting_currency) values ('Oto Otel', 5, 'EUR') returning id`)).rows[0].id;
  today = (await db.query(`select (now() at time zone time_zone)::date::text d from hotel where id = $1`, [hotel])).rows[0].d;
  await tx(db, [hotel], async (c) => {
    dlx = (await c.query(`insert into room_type (hotel_id, code, name, adult_capacity) values ($1,'DLX','Deluxe',2) returning id`, [hotel])).rows[0].id;
    for (const n of ['101', '102', '103', '104', '105']) await c.query(`insert into room (hotel_id, room_type_id, number) values ($1,$2,$3)`, [hotel, dlx, n]);
  });
  await db.query(`insert into hotel_module (hotel_id, module) values ($1, 'revenue')`, [hotel]);
  owner = await createAndLogIn(app, db, { email: 'owner@auto.test', name: 'Owner' });
  staff = await createAndLogIn(app, db, { email: 'desk@auto.test', name: 'Desk' });
  const admin = (await db.query(`insert into app_user (email, name, is_platform_admin) values ('root@auto.test','Root',true) returning id`)).rows[0].id;
  const id = async (e: string) => (await db.query('select id from app_user where email = $1', [e])).rows[0].id;
  await addMembership(db, await id(owner.email), hotel, 'owner', admin);
  await addMembership(db, await id(staff.email), hotel, 'staff', admin);
  plan = (await call('POST', H('/rate-plans'), owner, { room_type_id: dlx, code: 'BAR', name: 'Esnek', currency: 'EUR' })).json().id;
  await call('PUT', H(`/rate-plans/${plan}/rates`), owner, { from: today, to: addDays(today, 70), price: '100' });
  await call('PUT', H(`/rate-plans/${plan}/rates`), owner, { from: addDays(today, 7), to: addDays(today, 7), price: '82' });
  await tx(db, [hotel], (c) => writeReservation(c, { hotelId: hotel, source: 'manual', channel: 'direct', status: 'confirmed', currency: 'EUR', taxIncluded: false, total: '500',
    checkIn: addDays(today, 5), checkOut: addDays(today, 6), rooms: Array.from({ length: 5 }, () => ({ roomTypeId: dlx, adults: 2, children: 0 })) }));
});
afterAll(async () => { await app?.close(); await closeDb?.(); });

describe('automatic pricing', () => {
  it('is off by default; nothing changes without it', async () => {
    const o = (await call('GET', H('/revenue/auto'), owner)).json();
    expect(o.settings).toMatchObject({ auto_apply: false, step_up_pct: 5, step_down_pct: 5, min_confidence: 0.65, skip_days: 1 });
    expect(o.plans_without_bounds.map((p: any) => p.code)).toEqual(['BAR']);
    expect(o.readiness).toEqual({ decided: 0, accepted: 0, rejected: 0, agreement: null });
    expect((await refresh()).auto).toEqual({ applied: 0, waiting: 0, reasons: {} });
    expect(await price(5)).toBe(100);
    expect((await call('GET', H('/revenue/auto'), staff)).statusCode).toBe(403);
    expect((await call('PUT', H('/revenue/auto'), staff, { auto_apply: true })).statusCode).toBe(403);
  });

  it('settings are checked and every change is logged', async () => {
    expect((await setAuto({ step_up_pct: 50 })).json()).toMatchObject({ error: 'rev_invalid_request', params: { key: 'step_up_pct', max: 30 } });
    expect((await setAuto({ min_confidence: 0.3 })).statusCode).toBe(422);
    expect((await setAuto({ skip_days: 2 })).statusCode).toBe(200);
    expect((await db.query(`select key, old_value, new_value from revenue_setting_event where hotel_id = $1`, [hotel])).rows).toEqual([{ key: 'skip_days', old_value: '1', new_value: '2' }]);
  });

  it('a plan without floor and ceiling is never changed (AA-01)', async () => {
    await setAuto({ auto_apply: true });
    const r = await refresh();
    expect(r.auto.applied).toBe(0);
    expect(r.auto.reasons.no_bounds).toBeGreaterThan(0);
  });

  it('moves by the owner’s step, within the bounds; weak, near, excluded and locked days wait (AA-01..AA-03)', async () => {
    await call('PUT', H(`/rate-plans/${plan}/bounds`), owner, { floor: 80, ceiling: 130 });
    await call('POST', H('/revenue/exclusions'), owner, { start_date: addDays(today, 10), end_date: addDays(today, 11), note: 'Festival' });
    await call('PUT', H('/revenue/locks'), owner, { rate_plan_id: plan, days: [addDays(today, 9)], locked: true });
    const r = await refresh();
    expect(r.auto.applied).toBe(1);                                // only day +5 is strong enough at 0.65
    expect(await price(5)).toBe(105);
    expect(r.auto.reasons.low_confidence).toBeGreaterThan(0);      // RB-04 alone is 0.5
    expect((await db.query(`select auto, decision_note, current_price::float8 prev, applied_price::float8 applied from rate_recommendation where rate_plan_id = $1 and day = $2 and status = 'accepted'`, [plan, addDays(today, 5)])).rows[0])
      .toEqual({ auto: true, decision_note: 'auto', prev: 100, applied: 105 });

    await setAuto({ min_confidence: 0.5, min_change: 10 });
    expect((await refresh()).auto).toMatchObject({ applied: 0, reasons: expect.objectContaining({ too_small: expect.any(Number), too_soon: expect.any(Number), excluded: 2, locked: 1 }) });
    await setAuto({ min_change: 2 });
    const r2 = await refresh();
    expect(r2.auto.applied).toBeGreaterThan(5);
    expect([await price(1), await price(2), await price(3), await price(9), await price(10), await price(12)]).toEqual([100, 95, 95, 100, 100, 95]);
    expect(await price(7)).toBe(80);                               // 82 − 5% = 78, held at the floor
    expect(await price(5)).toBe(105);                              // decided days rest for 3 days (RV-07b)
  });

  it('every applied price can be undone while it is still the applied one (AA-05)', async () => {
    const rec = (await db.query(`select id from rate_recommendation where rate_plan_id = $1 and day = $2 and status = 'accepted'`, [plan, addDays(today, 5)])).rows[0].id;
    const u = await call('POST', H(`/revenue/recommendations/${rec}/undo`), owner);
    expect(u.statusCode, u.body).toBe(200);
    expect(await price(5)).toBe(100);
    expect((await call('POST', H(`/revenue/recommendations/${rec}/undo`), owner)).json().error).toBe('rev_not_pending');
    const rec12 = (await db.query(`select id from rate_recommendation where rate_plan_id = $1 and day = $2 and status = 'accepted'`, [plan, addDays(today, 12)])).rows[0].id;
    await call('PUT', H(`/rate-plans/${plan}/rates`), owner, { from: addDays(today, 12), to: addDays(today, 12), price: '99' });
    expect((await call('POST', H(`/revenue/recommendations/${rec12}/undo`), owner)).json()).toMatchObject({ error: 'rev_price_changed', params: { price: 99, applied: 95 } });
    const o = (await call('GET', H('/revenue/auto'), owner)).json();
    expect(o.last_30_days.undone).toBe(1);
    expect(o.exclusions).toHaveLength(1);
    expect(o.plans_without_bounds).toEqual([]);
    const lk = (await call('GET', H(`/revenue/locks?from=${today}&days=30`), owner)).json();
    expect(lk.locks).toEqual([{ rate_plan_id: plan, day: addDays(today, 9) }]);
    await call('PUT', H('/revenue/locks'), owner, { rate_plan_id: plan, days: [addDays(today, 9)], locked: false });
    expect((await call('DELETE', H(`/revenue/exclusions/${o.exclusions[0].id}`), owner)).statusCode).toBe(204);
  });
});
