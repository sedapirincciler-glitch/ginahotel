/** Competitor price scanning through a provider (ADR-023, RV-09..RV-12). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { tx, type Db } from '../src/db.js';
import { buildApp } from '../src/api/app.js';
import { addMembership } from '../src/modules/auth/repository.js';
import { register } from '../src/integration/registry.js';
import { fakeRateShopper } from '../src/integration/adapters/fake-rate-shopper.js';
import { runScheduledShops } from '../src/modules/revenue/shop.js';
import { bearer, createAndLogIn, tempDb, type TestUser } from './helpers.js';

let db: Db, closeDb: () => Promise<void>, app: FastifyInstance;
let hotel: string, owner: TestUser, today: string, shift = 0;
const addDays = (d: string, n: number) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const H = (p: string) => `/v1/hotels/${hotel}${p}`;
const call = (method: 'GET' | 'PUT' | 'POST', url: string, payload?: unknown) => app.inject({ method, url, headers: bearer(owner.token), ...(payload === undefined ? {} : { payload: payload as any }) });
const reg = (provider: string, make: () => unknown) => { try { register({ domain: 'competitor_rates', provider, name: provider, credentialFields: [], hasSandbox: true, dataLocation: 'abroad' }, make); } catch { /* registered */ } };

beforeAll(async () => {
  ({ db, close: closeDb } = await tempDb('rateshop'));
  app = await buildApp({ db, rateLimit: { general: 10_000, login: 10_000 } });
  reg('fake', () => fakeRateShopper({ shift }));
  reg('broken', () => ({ async shop() { throw new Error('timeout from provider'); } }));
  hotel = (await db.query(`insert into hotel (name, room_count, reporting_currency) values ('Tarama Otel', 2, 'EUR') returning id`)).rows[0].id;
  today = (await db.query(`select (now() at time zone time_zone)::date::text d from hotel where id = $1`, [hotel])).rows[0].d;
  await tx(db, [hotel], async (c) => {
    const t = (await c.query(`insert into room_type (hotel_id, code, name, adult_capacity) values ($1,'DLX','Deluxe',2) returning id`, [hotel])).rows[0].id;
    for (const n of ['101', '102']) await c.query(`insert into room (hotel_id, room_type_id, number) values ($1,$2,$3)`, [hotel, t, n]);
  });
  await db.query(`insert into hotel_module (hotel_id, module) values ($1, 'revenue')`, [hotel]);
  owner = await createAndLogIn(app, db, { email: 'owner@shop.test', name: 'Owner' });
  const admin = (await db.query(`insert into app_user (email, name, is_platform_admin) values ('root@shop.test','Root',true) returning id`)).rows[0].id;
  await addMembership(db, (await db.query('select id from app_user where email = $1', [owner.email])).rows[0].id, hotel, 'owner', admin);
  await call('POST', H('/competitors'), { name: 'Zeytinli Konak' });
  await call('POST', H('/competitors'), { name: 'Rüzgâr Butik' });
});
afterAll(async () => { await app?.close(); await closeDb?.(); });

describe('scanning competitor prices', () => {
  it('without a provider it says so and collects nothing (RV-11)', async () => {
    const r = await call('POST', H('/revenue/shop'));
    expect([r.statusCode, r.json().error]).toEqual([409, 'rev_no_provider']);
    expect((await call('GET', H('/revenue/shop'))).json()).toMatchObject({ connected: false, provider: null, last: null, max_age_hours: 72 });
  });

  it('with a provider: 60 days for each active competitor; a second scan that moves prices runs the engine (RV-10)', async () => {
    await db.query(`insert into integration_connection (hotel_id, domain, provider, name) values ($1, 'competitor_rates', 'fake', 'Deneme sağlayıcı')`, [hotel]);
    const r = (await call('POST', H('/revenue/shop'))).json();
    expect(r).toMatchObject({ ok: true, changed: 0, engine_ran: false });
    expect(r.rates).toBeGreaterThan(100);                                   // 2 × 60 less the sold-out days
    expect((await db.query(`select distinct source from competitor_rate where hotel_id = $1`, [hotel])).rows).toEqual([{ source: 'provider' }]);
    shift = 0.2;
    const r2 = (await call('POST', H('/revenue/shop'))).json();
    expect(r2.changed).toBeGreaterThan(50);
    expect(r2.engine_ran).toBe(true);
    const log = (await db.query(`select trigger, rates, changed, error from competitor_shop where hotel_id = $1 order by id`, [hotel])).rows;
    expect(log.map((x) => [x.trigger, x.error])).toEqual([['manual', null], ['manual', null]]);
    expect((await call('GET', H('/revenue/shop'))).json()).toMatchObject({ connected: true, provider: 'fake', last: { trigger: 'manual', changed: r2.changed } });
    shift = 0;
  });

  it('prices older than 72 hours are not used and are marked old (RV-09)', async () => {
    const day = addDays(today, 3);
    let p = (await call('GET', H(`/revenue/pace?from=${today}&days=7`))).json();
    expect(Object.keys(p.days.find((d: any) => d.day === day).competitor_median)).toEqual(['EUR']);
    await db.query(`update competitor_rate set entered_at = now() - interval '4 days' where hotel_id = $1`, [hotel]);
    p = (await call('GET', H(`/revenue/pace?from=${today}&days=7`))).json();
    expect(p.days.find((d: any) => d.day === day).competitor_median).toEqual({});
    const list = (await call('GET', H(`/competitors?from=${today}&days=7`))).json();
    expect(list.rates.every((x: any) => x.old === true)).toBe(true);
  });

  it('a failed scan is logged, raises an alert and keeps the old prices (RV-12)', async () => {
    const before = (await db.query(`select count(*)::int n from competitor_rate where hotel_id = $1`, [hotel])).rows[0].n;
    await db.query(`update integration_connection set status = 'paused' where hotel_id = $1`, [hotel]);
    await db.query(`insert into integration_connection (hotel_id, domain, provider, name) values ($1, 'competitor_rates', 'broken', 'Bozuk')`, [hotel]);
    const r = await call('POST', H('/revenue/shop'));
    expect([r.statusCode, r.json().error]).toEqual([502, 'rev_provider_failed']);
    expect((await db.query(`select error from competitor_shop where hotel_id = $1 order by id desc limit 1`, [hotel])).rows[0].error).toContain('timeout');
    expect((await db.query(`select count(*)::int n from alert where hotel_id = $1 and rule_code = 'INT-JOB-FAILED' and status = 'open'`, [hotel])).rows[0].n).toBe(1);
    expect((await db.query(`select count(*)::int n from competitor_rate where hotel_id = $1`, [hotel])).rows[0].n).toBe(before);
  });

  it('scheduled scans run when due, at the hotel’s own interval', async () => {
    expect((await call('PUT', H('/revenue/shop'), { every_hours: 5 })).statusCode).toBe(400);
    await db.query(`update integration_connection set status = 'paused' where hotel_id = $1 and provider = 'broken'`, [hotel]);
    await db.query(`update integration_connection set status = 'active' where hotel_id = $1 and provider = 'fake'`, [hotel]);
    expect((await call('PUT', H('/revenue/shop'), { every_hours: 6 })).json().every_hours).toBe(6);
    expect(await runScheduledShops(db)).toEqual({ ok: 0, failed: 0 });      // scanned a moment ago
    await db.query(`update competitor_shop set started_at = now() - interval '7 hours' where hotel_id = $1`, [hotel]);
    expect(await runScheduledShops(db)).toEqual({ ok: 1, failed: 0 });
    expect((await db.query(`select trigger from competitor_shop where hotel_id = $1 order by id desc limit 1`, [hotel])).rows[0].trigger).toBe('schedule');
    expect((await db.query(`select key, new_value from revenue_setting_event where hotel_id = $1`, [hotel])).rows).toEqual([{ key: 'shop_every_hours', new_value: '6' }]);
  });
});
