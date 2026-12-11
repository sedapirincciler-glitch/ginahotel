/**
 * End to end with real PostgreSQL: stored budgets (VER-01..04) behind login and roles.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/api/app.js';
import type { Db } from '../src/db.js';
import { acceptInviteAndLogIn, bearer, budgetFixtures, createAndLogIn, tempDb, type TestUser } from './helpers.js';

const { input, expected } = budgetFixtures();
const { hotel: _hotel, ...budget } = input;

let db: Db, closeDb: () => Promise<void>, app: Awaited<ReturnType<typeof buildApp>>;
let cenk: TestUser, owner: TestUser;
const h = () => bearer(cenk.token);

beforeAll(async () => {
  ({ db, close: closeDb } = await tempDb('stored'));
  app = await buildApp({ db, rateLimit: { general: 10_000, login: 10_000 } });
  cenk = await createAndLogIn(app, db, { email: 'cenk@ginahotel.test', name: 'Cenk', admin: true });
});
afterAll(async () => { await app?.close(); await closeDb?.(); });

describe('stored budgets (VER-01..04)', () => {
  let hotelId: string, budgetId: string;

  it('creates a hotel and its 2027 budget as draft v1', async () => {
    const hh = await app.inject({ headers: h(), method: 'POST', url: '/v1/hotels', payload: { name: 'Sample Boutique Hotel', room_count: 14, reporting_currency: 'EUR' } });
    expect(hh.statusCode).toBe(201);
    hotelId = hh.json().id;
    const m = await app.inject({ headers: h(), method: 'POST', url: `/v1/hotels/${hotelId}/members`, payload: { email: 'owner@hotel.test', name: 'Hotel Owner', role: 'owner' } });
    owner = await acceptInviteAndLogIn(app, m.json().invite_token, 'owner@hotel.test');
    const r = await app.inject({ headers: h(), method: 'POST', url: `/v1/hotels/${hotelId}/budgets`, payload: { year: 2027, ...budget } });
    expect(r.statusCode).toBe(201);
    const j = r.json();
    budgetId = j.id;
    expect(j.active_version).toMatchObject({ number: 1, status: 'draft', currency: 'EUR' });
    expect(j.active_version.result.lines.RES_GROSS_PROFIT.year).toBeCloseTo(expected.lines.RES_GROSS_PROFIT.year!, 6);
  });

  it('second budget for the same year → 409 (VER-01)', async () => {
    const r = await app.inject({ headers: h(), method: 'POST', url: `/v1/hotels/${hotelId}/budgets`, payload: { year: 2027, ...budget } });
    expect(r.statusCode).toBe(409);
  });

  it('stores lines in the Excel "Aktarım" long format', async () => {
    const r = await app.inject({ headers: h(), method: 'GET', url: `/v1/budgets/${budgetId}/lines` });
    const lines = r.json().lines;
    const r01 = lines.filter((l: any) => l.code === 'R01');
    expect(r01).toHaveLength(12);
    expect(r01.reduce((s: number, l: any) => s + l.amount, 0)).toBeCloseTo(expected.lines.R01.year!, 2);
    expect(r01[6]).toMatchObject({ month: 7, target_adr: 230 });
    expect(lines.some((l: any) => l.code === 'G04')).toBe(true);
  });

  it('draft can be updated; business-rule error → 422 and nothing saved', async () => {
    const bad = structuredClone(budget); bad.months[6].occupancy = 130;
    expect((await app.inject({ headers: h(), method: 'PUT', url: `/v1/budgets/${budgetId}`, payload: bad })).statusCode).toBe(422);
    const ok = structuredClone(budget); ok.months[6].adr = 240;
    const r = await app.inject({ headers: h(), method: 'PUT', url: `/v1/budgets/${budgetId}`, payload: ok });
    expect(r.statusCode).toBe(200);
    expect(r.json().active_version.result.lines.KPI_ADR.months[6]).toBe(240);
  });

  it('approve locks the budget; only the owner may approve (VER-02)', async () => {
    const c = await app.inject({ headers: h(), method: 'POST', url: `/v1/budgets/${budgetId}/approve` });
    expect(c.statusCode).toBe(403); // the consultant (Cenk) cannot approve
    const a = await app.inject({ headers: bearer(owner.token), method: 'POST', url: `/v1/budgets/${budgetId}/approve` });
    expect(a.statusCode).toBe(200);
    expect(a.json().active_version).toMatchObject({ status: 'approved', approved_by: 'Hotel Owner' });
    const u = await app.inject({ headers: h(), method: 'PUT', url: `/v1/budgets/${budgetId}`, payload: budget });
    expect(u.statusCode).toBe(409);
    expect(u.json().error).toBe('budget_locked');
  });

  it('revision opens v2 draft with reason, v1 archived (VER-03)', async () => {
    const r = await app.inject({ headers: h(), method: 'POST', url: `/v1/budgets/${budgetId}/revisions`, payload: { reason: 'Rent increase', requested_by: 'Hotel Owner' } });
    expect(r.statusCode).toBe(201);
    const j = r.json();
    expect(j.active_version).toMatchObject({ number: 2, status: 'draft' });
    expect(j.versions.map((v: any) => v.status)).toEqual(['archived', 'draft']);
    expect(j.versions[1].revision_reason).toBe('Rent increase');
    expect(j.active_version.result.lines.KPI_ADR.months[6]).toBe(240); // copied from v1
  });

  it('unknown budget → 404', async () => {
    expect((await app.inject({ headers: h(), method: 'GET', url: '/v1/budgets/00000000-0000-0000-0000-000000000000' })).statusCode).toBe(404);
    expect((await app.inject({ headers: h(), method: 'GET', url: '/v1/budgets/abc' })).statusCode).toBe(404);
  });
});
