/** Onboarding (ADR-017, O-01..O-06). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../src/db.js';
import { buildApp } from '../src/api/app.js';
import { addMembership } from '../src/modules/auth/repository.js';
import { suggestModules } from '../src/modules/onboarding/onboarding.js';
import { bearer, createAndLogIn, tempDb, type TestUser } from './helpers.js';

let db: Db, closeDb: () => Promise<void>, app: FastifyInstance;
let hotel: string, owner: TestUser, staff: TestUser;
const H = (p: string) => `/v1/hotels/${hotel}${p}`;
const call = (method: 'GET' | 'PUT' | 'POST', url: string, u?: TestUser, payload?: unknown) =>
  app.inject({ method, url, headers: u ? bearer(u.token) : {}, ...(payload === undefined ? {} : { payload: payload as any }) });

beforeAll(async () => {
  ({ db, close: closeDb } = await tempDb('onboarding'));
  app = await buildApp({ db, rateLimit: { general: 10_000, login: 10_000 } });
  hotel = (await db.query(`insert into hotel (name, room_count, reporting_currency) values ('Yeni Otel', 1, 'EUR') returning id`)).rows[0].id;
  const admin = (await db.query(`insert into app_user (email, name, is_platform_admin) values ('root@ob.test','Root',true) returning id`)).rows[0].id;
  owner = await createAndLogIn(app, db, { email: 'owner@ob.test', name: 'Owner' });
  staff = await createAndLogIn(app, db, { email: 'desk@ob.test', name: 'Desk' });
  const uid = async (e: string) => (await db.query('select id from app_user where email = $1', [e])).rows[0].id;
  await addMembership(db, await uid(owner.email), hotel, 'owner', admin);
  await addMembership(db, await uid(staff.email), hotel, 'staff', admin);
});
afterAll(async () => { await app?.close(); await closeDb?.(); });

describe('suggestions (O-03)', () => {
  it('external PMS: budget only; receptionless own-PMS hotel: PMS, distribution, check-in, tasks', () => {
    expect(suggestModules('operating', { has_pms: 'other' })).toMatchObject({ on: ['budget'], notes: ['external_pms'] });
    expect(suggestModules('operating', { has_pms: 'none', reception: 'no', uses_otas: true }).on).toEqual(['budget', 'pms', 'distribution', 'self_checkin', 'tasks']);
    expect(suggestModules('new', { reception: 'yes' }).notes).toContain('consulting_new');
  });
});

describe('the wizard', () => {
  it('only owners and consultants; the state is saved and resumed (O-01, O-02)', async () => {
    expect((await call('GET', H('/onboarding'), staff)).statusCode).toBe(403);
    const r = (await call('PUT', H('/onboarding'), owner, { stage: 'operating', answers: { has_pms: 'other' }, step: 'modules' })).json();
    expect([r.stage, r.step, r.answers.has_pms, r.suggestion.on]).toEqual(['operating', 'modules', 'other', ['budget']]);
    const again = (await call('PUT', H('/onboarding'), owner, { answers: { reception: 'no' } })).json();
    expect(again.answers).toEqual({ has_pms: 'other', reception: 'no' });
  });

  it('applying modules turns the others off, brings what a module needs', async () => {
    expect((await call('POST', H('/onboarding/modules'), owner, { modules: ['budget'] })).statusCode).toBe(200);
    expect((await call('GET', H('/onboarding'), owner)).json().modules).toEqual(['budget']);
    const r = (await call('POST', H('/onboarding/modules'), owner, { modules: ['budget', 'self_checkin'] })).json();
    expect(r.modules.sort()).toEqual(['budget', 'pms', 'self_checkin']);
  });

  it('AI reads the price list and proposes; nothing is created until approved (O-04)', async () => {
    const text = 'Fiyat listesi 2027\nStandart Oda – 5 oda – 2 kişi – 110 EUR\nDeluxe Bahçe, 3 oda, 2+1, €155\nKahvaltı dahildir.';
    const p = (await call('POST', H('/onboarding/extract'), owner, { text })).json();
    expect(p.room_types.map((r: any) => [r.name, r.rooms, r.adults, r.children ?? 0, r.price])).toEqual([['Standart Oda', 5, 2, 0, '110'], ['Deluxe Bahçe', 3, 2, 1, '155']]);
    expect(p.notes).toContain('Kahvaltı dahildir.');
    expect((await db.query('select count(*)::int n from room_type where hotel_id = $1', [hotel])).rows[0].n).toBe(0);
    const imp = await call('POST', H('/onboarding/import-rooms'), owner, { room_types: [{ name: 'Standart Oda', code: 'STD', rooms: 5, adults: 2, price: '110' }] });
    expect(imp.statusCode, imp.body).toBe(200);
    expect(imp.json().created[0].rooms).toEqual(['101', '102', '103', '104', '105']);
    const n = (await db.query(`select (select count(*)::int from room where hotel_id = $1) rooms, (select room_count from hotel where id = $1) rc,
      (select count(*)::int from daily_rate where rate_plan_id in (select id from rate_plan where hotel_id = $1)) rates`, [hotel])).rows[0];
    expect([n.rooms, n.rc]).toEqual([5, 5]);
    expect(n.rates).toBeGreaterThan(150);
    expect((await call('POST', H('/onboarding/import-rooms'), owner, { room_types: [{ name: 'Again', code: 'STD', rooms: 1 }] })).statusCode).toBe(409);
  });

  it('consulting request opens an alert for the team (O-05); checklist and completion (O-06)', async () => {
    const r = await call('POST', H('/consulting-requests'), staff, { topic: 'budget', phone: '+90 555 000 00 00', preferred_time: 'Hafta içi öğleden sonra' });
    expect(r.statusCode).toBe(201);
    expect((await db.query(`select count(*)::int n from alert where hotel_id = $1 and rule_code = 'CNS-REQUEST'`, [hotel])).rows[0].n).toBe(1);
    const s = (await call('GET', H('/onboarding'), owner)).json();
    expect(Object.fromEntries(s.checklist.map((c: any) => [c.key, c.done]))).toMatchObject({ modules: true, rooms: true, prices: true, property: false, team: true, budget: false });
    expect((await call('POST', H('/onboarding/complete'), owner)).json().completed_at).toBeTruthy();
  });
});
