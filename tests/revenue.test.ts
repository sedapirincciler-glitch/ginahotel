/** Revenue v1 (ADR-021): direction-only recommendations, approval, competitors, floor/ceiling, module gate. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { tx, type Db } from '../src/db.js';
import { buildApp } from '../src/api/app.js';
import { addMembership } from '../src/modules/auth/repository.js';
import { writeReservation } from '../src/modules/pms/reservations.js';
import { signals, RULES } from '../src/modules/revenue/revenue.js';
import { parseCompetitorCsv } from '../src/modules/revenue/csv.js';
import { bearer, createAndLogIn, tempDb, type TestUser } from './helpers.js';

let db: Db, closeDb: () => Promise<void>, app: FastifyInstance;
let hotel: string, dlx: string, plan: string, owner: TestUser, staff: TestUser, today: string;
const addDays = (d: string, n: number) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const H = (p: string) => `/v1/hotels/${hotel}${p}`;
const call = (method: 'GET' | 'PUT' | 'POST' | 'PATCH' | 'DELETE', url: string, u: TestUser, payload?: unknown) =>
  app.inject({ method, url, headers: bearer(u.token), ...(payload === undefined ? {} : { payload: payload as any }) });
const book = (checkIn: string, rooms: number) => tx(db, [hotel], (c) => writeReservation(c, {
  hotelId: hotel, source: 'manual', channel: 'direct', status: 'confirmed', currency: 'EUR', taxIncluded: false, total: String(100 * rooms),
  checkIn, checkOut: addDays(checkIn, 1), rooms: Array.from({ length: rooms }, () => ({ roomTypeId: dlx, adults: 2, children: 0 })) }));
const pending = async () => (await call('GET', H('/revenue/recommendations'), owner)).json().recommendations as any[];
const on = (recs: any[], day: string) => recs.find((r) => r.day === day);

beforeAll(async () => {
  ({ db, close: closeDb } = await tempDb('revenue'));
  app = await buildApp({ db, rateLimit: { general: 10_000, login: 10_000 } });
  hotel = (await db.query(`insert into hotel (name, room_count, reporting_currency) values ('Rev Otel', 5, 'EUR') returning id`)).rows[0].id;
  today = (await db.query(`select (now() at time zone time_zone)::date::text d from hotel where id = $1`, [hotel])).rows[0].d;
  await tx(db, [hotel], async (c) => {
    dlx = (await c.query(`insert into room_type (hotel_id, code, name, adult_capacity) values ($1,'DLX','Deluxe',2) returning id`, [hotel])).rows[0].id;
    for (const n of ['101', '102', '103', '104', '105']) await c.query(`insert into room (hotel_id, room_type_id, number) values ($1,$2,$3)`, [hotel, dlx, n]);
  });
  owner = await createAndLogIn(app, db, { email: 'owner@rev.test', name: 'Owner' });
  staff = await createAndLogIn(app, db, { email: 'desk@rev.test', name: 'Desk' });
  const admin = (await db.query(`insert into app_user (email, name, is_platform_admin) values ('root@rev.test','Root',true) returning id`)).rows[0].id;
  const id = async (e: string) => (await db.query('select id from app_user where email = $1', [e])).rows[0].id;
  await addMembership(db, await id(owner.email), hotel, 'owner', admin);
  await addMembership(db, await id(staff.email), hotel, 'staff', admin);
  plan = (await call('POST', H('/rate-plans'), owner, { room_type_id: dlx, code: 'BAR', name: 'Esnek', currency: 'EUR' })).json().id;
  await call('PUT', H(`/rate-plans/${plan}/rates`), owner, { from: today, to: addDays(today, 70), price: '100' });
  await book(addDays(today, 5), 5);                      // full, booked now → RB-01 + RB-03
  await book(addDays(today, 30), 1);
  const ly = await book(addDays(today, 30 - 364), 4);    // last year at the same point: 4 rooms for day +30 → RB-05
  await db.query(`update reservation set booked_at = now() - interval '400 days' where id = $1`, [ly.id]);
});
afterAll(async () => { await app?.close(); await closeDb?.(); });

describe('the module gate and permissions', () => {
  it('revenue is off until the hotel turns it on; staff never see it', async () => {
    expect((await call('GET', H('/revenue/pace'), owner)).json().error).toBe('module_disabled');
    await db.query(`insert into hotel_module (hotel_id, module) values ($1, 'revenue')`, [hotel]);
    expect((await call('GET', H('/revenue/pace'), owner)).statusCode).toBe(200);
    expect((await call('GET', H('/revenue/recommendations'), staff)).statusCode).toBe(403);
  });
});

describe('signals (RV-02, RV-03)', () => {
  const x = (o: Partial<Parameters<typeof signals>[0]>) => ({ room_type_id: 't', day: '2027-06-10', rooms: 10, sold: 0, sold_7d_ago: 0, pickup_7d: 0, ly_sold: null, competitor_median: {}, competitors: 0, plans: [], ...o });
  it('each rule by hand', () => {
    expect(signals(x({ sold: 9 }), '2027-06-01').up).toEqual(['RB-01']);
    expect(signals(x({ sold: 9 }), '2027-06-09').up).toEqual([]);                        // 1 day away: too late for RB-01
    expect(signals(x({ sold: 5, ly_sold: 3 }), '2027-05-01').up).toEqual(['RB-02']);      // ahead by 2 = max(2, 15% of 10)
    expect(signals(x({ sold: 5, pickup_7d: 3 }), '2027-05-01').up).toEqual(['RB-03']);
    expect(signals(x({ sold: 3 }), '2027-06-01').down).toEqual(['RB-04']);                // 9 days away, 30%
    expect(signals(x({ sold: 3, ly_sold: 2 }), '2027-06-01').down).toEqual([]);           // ahead of last year: no RB-04
    expect(signals(x({ sold: 1, ly_sold: 4 }), '2027-05-20').down).toEqual(['RB-05']);
    expect(signals(x({ sold: 1, ly_sold: 4 }), '2027-04-01').down).toEqual([]);           // 70 days away: beyond 45
    expect(RULES.horizon).toBe(60);
  });
});

describe('recommendations (RV-01..RV-07)', () => {
  it('direction only, never an amount; nothing changes until someone decides', async () => {
    await call('PUT', H('/competitor-rates'), owner, { rows: [
      { competitor: 'Taş Ev', day: addDays(today, 5), price: 150, currency: 'EUR' }, { competitor: 'Bağ Evi', day: addDays(today, 5), price: 160, currency: 'EUR' }] });
    const r = (await call('POST', H('/revenue/recommendations/refresh'), owner)).json();
    expect(r).toMatchObject({ provider: 'rule_based', version: '1.0' });
    const recs = await pending();
    const up = on(recs, addDays(today, 5));
    expect(up).toMatchObject({ direction: 'increase', recommended_price: null, current_price: 100, reasons: ['RB-01', 'RB-02', 'RB-03', 'RB-06'] });   // ahead of last year too (0 then)
    expect(up.confidence).toBeCloseTo(0.9, 3);                                   // capped (RV-04)
    expect(up.inputs).toMatchObject({ rooms: 5, sold: 5, competitor_median: 155, pickup_7d: 5 });
    expect(on(recs, addDays(today, 30))).toMatchObject({ direction: 'decrease', reasons: ['RB-05'] });
    expect(on(recs, addDays(today, 30)).inputs).toMatchObject({ ly_sold: 4, sold: 1, vs_ly: -3 });
    expect(on(recs, addDays(today, 3))).toMatchObject({ direction: 'decrease', reasons: ['RB-04'] });
    expect(on(recs, addDays(today, 20))).toBeUndefined();                       // nothing to say: no "keep" rows
    expect((await db.query(`select price::float8 p from daily_rate where rate_plan_id = $1 and day = $2`, [plan, addDays(today, 5)])).rows[0].p).toBe(100);
    // running again keeps the same rows
    const again = (await call('POST', H('/revenue/recommendations/refresh'), owner)).json();
    expect(again.created).toBe(0);
    expect(on(await pending(), addDays(today, 5)).id).toBe(up.id);
  });

  it('accepting needs the person’s own price, in the right direction, within floor and ceiling; it is written like any price', async () => {
    const up = on(await pending(), addDays(today, 5));
    const dec = (b: any) => call('POST', H('/revenue/recommendations/decide'), owner, { ids: [up.id], ...b });
    expect((await dec({ action: 'accept' })).json().error).toBe('rev_invalid_request');
    expect((await dec({ action: 'accept', price: 90 })).json().error).toBe('rev_wrong_direction');
    await call('PUT', H(`/rate-plans/${plan}/bounds`), owner, { floor: 80, ceiling: 120 });
    expect((await dec({ action: 'accept', price: 130 })).json()).toMatchObject({ error: 'rev_out_of_bounds', params: { ceiling: 120 } });
    expect((await call('PUT', H(`/rate-plans/${plan}/bounds`), owner, { floor: 130, ceiling: 120 })).statusCode).toBe(422);
    expect((await call('GET', H('/revenue/bounds'), owner)).json().plans[0]).toMatchObject({ code: 'BAR', floor: 80, ceiling: 120, room_type: 'Deluxe' });
    expect((await call('POST', H('/revenue/recommendations/decide'), staff, { ids: [up.id], action: 'accept', price: 115 })).statusCode).toBe(403);
    const ok = await dec({ action: 'accept', pct: 15 });
    expect(ok.statusCode, ok.body).toBe(200);
    expect((await db.query(`select price::float8 p, price_changed_at > now() - interval '1 minute' fresh from daily_rate where rate_plan_id = $1 and day = $2`, [plan, addDays(today, 5)])).rows[0]).toEqual({ p: 115, fresh: true });
    expect((await dec({ action: 'reject' })).json().error).toBe('rev_not_pending');
    const done = (await call('GET', H('/revenue/recommendations?status=decided'), owner)).json();
    expect(done.recommendations[0]).toMatchObject({ status: 'accepted', applied_price: 115, decided_by_name: 'Owner' });
    expect(done.stats.accepted).toBe(1);
  });

  it('a decided day is left alone for 3 days; rejecting keeps the note; vanished signals expire', async () => {
    await call('POST', H('/revenue/recommendations/refresh'), owner);
    expect(on(await pending(), addDays(today, 5))).toBeUndefined();          // RV-07b
    const down = on(await pending(), addDays(today, 30));
    await call('POST', H('/revenue/recommendations/decide'), owner, { ids: [down.id], action: 'reject', note: 'Düğün var, dolacak' });
    expect((await db.query(`select status, decision_note from rate_recommendation where id = $1`, [down.id])).rows[0]).toEqual({ status: 'rejected', decision_note: 'Düğün var, dolacak' });
    const d3 = on(await pending(), addDays(today, 3));
    await call('PUT', H(`/rate-plans/${plan}/rates`), owner, { from: addDays(today, 3), to: addDays(today, 3), stop_sell: true });
    const r = (await call('POST', H('/revenue/recommendations/refresh'), owner)).json();
    expect(r.expired).toBeGreaterThanOrEqual(1);
    expect((await db.query(`select status from rate_recommendation where id = $1`, [d3.id])).rows[0].status).toBe('expired');
    // at the floor: no decrease
    await call('PUT', H(`/rate-plans/${plan}/rates`), owner, { from: addDays(today, 4), to: addDays(today, 4), price: '80' });
    await call('POST', H('/revenue/recommendations/refresh'), owner);
    expect(on(await pending(), addDays(today, 4))).toBeUndefined();
  });

  it('the pace view adds up the types and shows what waits for a decision', async () => {
    const p = (await call('GET', H(`/revenue/pace?from=${today}&days=40`), owner)).json();
    expect(p.has_history).toBe(true);
    const d30 = p.days.find((d: any) => d.day === addDays(today, 30));
    expect(d30).toMatchObject({ rooms: 5, sold: 1, ly_sold: 4, vs_ly: -3, prices: { BAR: 100 } });
    expect(p.days.find((d: any) => d.day === addDays(today, 5))).toMatchObject({ sold: 5, occupancy: 1, competitor_median: { EUR: 155 }, prices: { BAR: 115 } });
    expect(p.days.find((d: any) => d.day === addDays(today, 6)).recommendations).toEqual({ decrease: 1 });
  });
});

describe('competitors (P10)', () => {
  it('manual rows, CSV rows by name, removal with price 0, another hotel cannot use our competitor', async () => {
    const list = (await call('GET', H(`/competitors?from=${today}&days=10`), owner)).json();
    expect(list.competitors.map((x: any) => x.name)).toEqual(['Bağ Evi', 'Taş Ev']);
    const csv = parseCompetitorCsv('﻿Rakip;Tarih;Fiyat;Para birimi\nTaş Ev;' + addDays(today, 6).split('-').reverse().join('.') + ';"1.250,00";TL\nYeni Otel;' + addDays(today, 6) + ';140;\nBozuk;31.02.2027;100;EUR\n;2027-01-01;1;EUR\nX;2027-01-01;abc;EUR\nTaş Ev;' + addDays(today, 6) + ';10;EUR\n', 'EUR');
    expect(csv.rows).toEqual([{ competitor: 'Taş Ev', day: addDays(today, 6), price: 1250, currency: 'TRY' }, { competitor: 'Yeni Otel', day: addDays(today, 6), price: 140, currency: 'EUR' }]);
    expect(csv.errors.map((e) => e.code)).toEqual(['csv_bad_date', 'csv_no_competitor', 'csv_bad_price', 'csv_duplicate']);
    expect(parseCompetitorCsv('a,b\n1,2', 'EUR').errors[0].code).toBe('csv_header');
    const r = (await call('PUT', H('/competitor-rates'), owner, { rows: csv.rows, source: 'csv' })).json();
    expect(r).toEqual({ saved: 2, removed: 0, created: 1 });
    const taş = list.competitors.find((x: any) => x.name === 'Taş Ev').id;
    expect((await call('PUT', H('/competitor-rates'), owner, { rows: [{ competitor_id: taş, day: addDays(today, 5), price: 0, currency: 'EUR' }] })).json().removed).toBe(1);
    expect((await call('POST', H('/competitors'), owner, { name: 'taş ev' })).json().error).toBe('rev_conflict');   // same name, other case
    expect((await call('POST', H('/competitors'), owner, { name: 'Zeytin Konak' })).statusCode).toBe(201);
    expect((await call('PATCH', H(`/competitors/${taş}`), owner, { name: 'Taş Ev', active: false })).statusCode).toBe(200);
    const other = (await db.query(`insert into hotel (name, room_count, reporting_currency) values ('Başka', 3, 'EUR') returning id`)).rows[0].id;
    await db.query(`insert into hotel_module (hotel_id, module) values ($1, 'revenue')`, [other]);
    const admin = (await db.query(`select id from app_user where email = 'root@rev.test'`)).rows[0].id;
    await addMembership(db, (await db.query(`select id from app_user where email = $1`, [owner.email])).rows[0].id, other, 'owner', admin);
    expect((await call('PUT', `/v1/hotels/${other}/competitor-rates`, owner, { rows: [{ competitor_id: taş, day: today, price: 10, currency: 'EUR' }] })).json().error).toBe('rev_not_found');
    expect((await call('DELETE', H(`/competitors/${taş}`), owner)).statusCode).toBe(204);
  });
});

describe('like with like (RB-06)', () => {
  it('competitor prices count only for our cheapest room type that day', async () => {
    const sui = await tx(db, [hotel], async (c) => {
      const id = (await c.query(`insert into room_type (hotel_id, code, name, adult_capacity) values ($1,'SUI','Suite',2) returning id`, [hotel])).rows[0].id;
      await c.query(`insert into room (hotel_id, room_type_id, number) values ($1,$2,'201')`, [hotel, id]);
      return id;
    });
    const sp = (await call('POST', H('/rate-plans'), owner, { room_type_id: sui, code: 'SUP', name: 'Suite', currency: 'EUR' })).json().id;
    await call('PUT', H(`/rate-plans/${sp}/rates`), owner, { from: today, to: addDays(today, 20), price: '300' });
    await call('POST', H('/revenue/recommendations/refresh'), owner);
    const r = (await pending()).find((x) => x.rate_plan_code === 'SUP' && x.day === addDays(today, 5));
    expect(r).toMatchObject({ direction: 'decrease', reasons: ['RB-04'] });   // €300 vs a €160 median is not a like-for-like gap
    expect(r.inputs.competitor_median).toBeNull();
  });
});
