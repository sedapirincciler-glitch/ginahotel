/** Modules (ADR-014, M-01..M-06): catalog, defaults, dependencies, who may switch, and the API gate. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../src/db.js';
import { buildApp } from '../src/api/app.js';
import { addMembership } from '../src/modules/auth/repository.js';
import { CATALOG, moduleForRoute } from '../src/modules/platform/modules.js';
import { bearer, createAndLogIn, tempDb, type TestUser } from './helpers.js';

let db: Db, closeDb: () => Promise<void>, app: FastifyInstance;
let hotel: string, other: string, owner: TestUser, staff: TestUser, otherOwner: TestUser;
const call = (method: 'GET' | 'PUT' | 'POST', url: string, u?: TestUser, payload?: unknown) =>
  app.inject({ method, url, headers: u ? bearer(u.token) : {}, ...(payload === undefined ? {} : { payload: payload as any }) });
const H = (p: string, h = hotel) => `/v1/hotels/${h}${p}`;
const on = async (h = hotel) => (await call('GET', H('/modules', h), owner)).json().modules.filter((m: any) => m.enabled).map((m: any) => m.key).sort();
const toggle = (key: string, enabled: boolean, u = owner) => call('PUT', H(`/modules/${key}`), u, { enabled });

beforeAll(async () => {
  ({ db, close: closeDb } = await tempDb('modules'));
  app = await buildApp({ db, rateLimit: { general: 10_000, login: 10_000 } });
  hotel = (await db.query(`insert into hotel (name, room_count, reporting_currency) values ('Mod Test', 5, 'EUR') returning id`)).rows[0].id;
  other = (await db.query(`insert into hotel (name, room_count, reporting_currency) values ('Other', 5, 'EUR') returning id`)).rows[0].id;
  const admin = (await db.query(`insert into app_user (email, name, is_platform_admin) values ('root@mod.test','Root',true) returning id`)).rows[0].id;
  owner = await createAndLogIn(app, db, { email: 'owner@mod.test', name: 'Owner' });
  staff = await createAndLogIn(app, db, { email: 'desk@mod.test', name: 'Desk' });
  otherOwner = await createAndLogIn(app, db, { email: 'owner@other-mod.test', name: 'Other' });
  const uid = async (e: string) => (await db.query('select id from app_user where email = $1', [e])).rows[0].id;
  await addMembership(db, await uid(owner.email), hotel, 'owner', admin);
  await addMembership(db, await uid(staff.email), hotel, 'staff', admin);
  await addMembership(db, await uid(otherOwner.email), other, 'owner', admin);
});
afterAll(async () => { await app?.close(); await closeDb?.(); });

describe('catalog and defaults (M-01, M-02)', () => {
  it('every module needs only modules in the catalog; route mapping', () => {
    const keys = new Set(CATALOG.map((m) => m.key));
    expect(CATALOG.every((m) => m.requires.every((r) => keys.has(r)))).toBe(true);
    expect(moduleForRoute('/v1/hotels/:hotelId/reservations/:id/checkin-link')).toBe('self_checkin');
    expect(moduleForRoute('/v1/hotels/:hotelId/reservations/:id/folio')).toBe('pms');
    expect(moduleForRoute('/v1/hotels/:hotelId/room-types')).toBeNull();
    expect(moduleForRoute('/v1/budgets/:id/variance')).toBe('budget');
  });
  it('a new hotel starts with the available modules on; members see the list, other hotels get 404', async () => {
    expect(await on()).toEqual(['budget', 'distribution', 'pms', 'self_checkin', 'tasks']);
    expect((await call('GET', H('/modules'), staff)).statusCode).toBe(200);
    expect((await call('GET', H('/modules'), otherOwner)).statusCode).toBe(404);
    expect((await call('GET', H('/modules'))).statusCode).toBe(401);
  });
});

describe('switching (M-03, M-06)', () => {
  it('staff cannot switch; unknown or coming-soon modules are refused', async () => {
    expect((await toggle('budget', false, staff)).statusCode).toBe(403);
    expect((await toggle('nope', true)).json().error).toBe('module_unknown_module');
    expect((await toggle('reviews', true)).json().error).toBe('module_not_available');
  });
  it('dependencies: PMS cannot go off while check-in and distribution are on; check-in cannot come on without PMS', async () => {
    const r = await toggle('pms', false);
    expect(r.statusCode).toBe(409);
    expect(r.json().params.dependents.sort()).toEqual(['distribution', 'self_checkin', 'tasks']);
    expect((await toggle('tasks', false)).statusCode).toBe(200);
    expect((await toggle('self_checkin', false)).statusCode).toBe(200);
    expect((await toggle('distribution', false)).statusCode).toBe(200);
    expect((await toggle('pms', false)).statusCode).toBe(200);
    expect(await on()).toEqual(['budget']);
    const r2 = await toggle('self_checkin', true);
    expect([r2.statusCode, r2.json().params.missing]).toEqual([409, ['pms']]);
    const log = (await db.query('select module, enabled from module_event where hotel_id = $1 order by id', [hotel])).rows;
    expect(log.map((x) => `${x.module}:${x.enabled}`)).toEqual(['tasks:false', 'self_checkin:false', 'distribution:false', 'pms:false']);
  });
});

describe('the gate (M-04)', () => {
  it('a module that is off: 403 module_disabled for members; core stays open; another hotel is unaffected', async () => {
    const cal = await call('GET', H('/calendar?from=2026-12-01&to=2026-12-07'), staff);
    expect([cal.statusCode, cal.json().error, cal.json().params.module]).toEqual([403, 'module_disabled', 'pms']);
    expect((await call('GET', H('/checkins?date=2026-12-12'), staff)).json().error).toBe('module_disabled');
    expect((await call('GET', H('/inventory'), staff)).statusCode).toBe(200);
    expect((await call('GET', H('/budgets'), owner)).statusCode).toBe(200);
    expect((await call('GET', H('/calendar?from=2026-12-01&to=2026-12-07', other), otherOwner)).statusCode).toBe(200);
    // a non-member still gets 404, not the module state
    expect((await call('GET', H('/calendar?from=2026-12-01&to=2026-12-07'), otherOwner)).statusCode).toBe(404);
  });
  it('public links: the booking engine of a hotel without distribution answers 404', async () => {
    const q = await call('GET', `/v1/booking/hotels/${hotel}/quote?check_in=2026-12-20&check_out=2026-12-22&adults=2`);
    expect(q.statusCode).toBe(404);
  });
  it('turning the module back on opens the routes again', async () => {
    expect((await toggle('pms', true)).statusCode).toBe(200);
    expect((await call('GET', H('/calendar?from=2026-12-01&to=2026-12-07'), staff)).statusCode).toBe(200);
  });
});
