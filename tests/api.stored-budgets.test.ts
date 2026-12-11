/**
 * Uçtan uca: gerçek PostgreSQL (DATABASE_URL ya da yerel gina veritabanı).
 * Her çalıştırma ayrı bir test veritabanı kurar ve sonunda siler.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { buildApp } from '../src/api/app.js';
import { createDb, migrate, type Db } from '../src/db.js';
import { davetleGiris, yeniKullaniciGiris, yetki, type TestKullanici } from './yardimci.js';

const ADMIN = process.env.DATABASE_ADMIN_URL ?? 'postgres://gina:gina@localhost/gina';
const DBNAME = `gina_test_${process.pid}`;
const tr = JSON.parse(readFileSync(new URL('./fixtures/ornek_girdi.json', import.meta.url), 'utf8'));
const excel = JSON.parse(readFileSync(new URL('./fixtures/ornek_beklenen_excel.json', import.meta.url), 'utf8'));
const budget = {
  months: tr.aylar.map((a: any) => ({ open_days: a.acik_gun, closed_room_nights: a.kapali_oda_gecesi, occupancy: a.doluluk, adr: a.adr, other_revenue: a.diger_gelir, fx_rate: a.kur })),
  channels: tr.kanallar.map((k: any) => ({ name: k.ad, share: k.pay, commission: k.komisyon })),
  expenses: tr.giderler.map((g: any) => ({ category: g.kategori, behavior: g.davranis === 'sabit' ? 'fixed' : 'variable', currency: g.pb, monthly: g.aylik })),
};

let db: Db, app: Awaited<ReturnType<typeof buildApp>>;
let cenk: TestKullanici, sahip: TestKullanici;
const h = () => yetki(cenk.token);
beforeAll(async () => {
  const a = new pg.Client(ADMIN); await a.connect(); await a.query(`create database ${DBNAME}`); await a.end();
  db = createDb(ADMIN.replace(/\/[^/]+$/, `/${DBNAME}`));
  await migrate(db);
  app = await buildApp({ db, hizSiniri: { genel: 10_000, giris: 10_000 } });
  cenk = await yeniKullaniciGiris(app, db, { email: 'cenk@ginahotel.test', name: 'Cenk', admin: true });
});
afterAll(async () => {
  await app?.close(); await db?.end();
  const a = new pg.Client(ADMIN); await a.connect(); await a.query(`drop database if exists ${DBNAME}`); await a.end();
});

describe('stored budgets (VER-01..04)', () => {
  let hotelId: string, budgetId: string;

  it('creates a hotel and its 2027 budget as draft v1', async () => {
    const hh = await app.inject({ headers: h(), method: 'POST', url: '/v1/hotels', payload: { name: 'Örnek Butik Otel', room_count: 14, reporting_currency: 'EUR' } });
    expect(hh.statusCode).toBe(201);
    hotelId = hh.json().id;
    const m = await app.inject({ headers: yetki(cenk.token), method: 'POST', url: `/v1/hotels/${hotelId}/members`, payload: { email: 'sahip@otel.test', name: 'Otel Sahibi', role: 'owner' } });
    sahip = await davetleGiris(app, m.json().invite_token, 'sahip@otel.test');
    const r = await app.inject({ headers: h(), method: 'POST', url: `/v1/hotels/${hotelId}/budgets`, payload: { year: 2027, ...budget } });
    expect(r.statusCode).toBe(201);
    const j = r.json();
    budgetId = j.id;
    expect(j.active_version).toMatchObject({ number: 1, status: 'draft', currency: 'EUR' });
    expect(j.active_version.result.lines.RES_GROSS_PROFIT.year).toBeCloseTo(excel.brut_kar.yil, 6);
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
    expect(r01.reduce((s: number, l: any) => s + l.amount, 0)).toBeCloseTo(excel.oda_geliri.yil, 2);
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

  it('approve locks the budget (VER-02)', async () => {
    const c = await app.inject({ headers: h(), method: 'POST', url: `/v1/budgets/${budgetId}/approve` });
    expect(c.statusCode).toBe(403); // danışman (Cenk) onaylayamaz
    const a = await app.inject({ headers: yetki(sahip.token), method: 'POST', url: `/v1/budgets/${budgetId}/approve` });
    expect(a.statusCode).toBe(200);
    expect(a.json().active_version).toMatchObject({ status: 'approved', approved_by: 'Otel Sahibi' });
    const u = await app.inject({ headers: h(), method: 'PUT', url: `/v1/budgets/${budgetId}`, payload: budget });
    expect(u.statusCode).toBe(409);
    expect(u.json().error).toBe('budget_locked');
  });

  it('revision opens v2 draft with reason, v1 archived (VER-03)', async () => {
    const r = await app.inject({ headers: h(), method: 'POST', url: `/v1/budgets/${budgetId}/revisions`, payload: { reason: 'Kira artışı', requested_by: 'Otel sahibi' } });
    expect(r.statusCode).toBe(201);
    const j = r.json();
    expect(j.active_version).toMatchObject({ number: 2, status: 'draft' });
    expect(j.versions.map((v: any) => v.status)).toEqual(['archived', 'draft']);
    expect(j.versions[1].revision_reason).toBe('Kira artışı');
    expect(j.active_version.result.lines.KPI_ADR.months[6]).toBe(240); // copied from v1
  });

  it('unknown budget → 404', async () => {
    expect((await app.inject({ headers: h(), method: 'GET', url: '/v1/budgets/00000000-0000-0000-0000-000000000000' })).statusCode).toBe(404);
    expect((await app.inject({ headers: h(), method: 'GET', url: '/v1/budgets/abc' })).statusCode).toBe(404);
  });
});

describe('row-level security', () => {
  it('a non-owner role sees only the hotels set in app.otel_ids', async () => {
    const c = await db.connect();
    try {
      await c.query("do $$ begin create role gina_app nologin; exception when duplicate_object then null; end $$");
      await c.query('grant select on butce to gina_app');
      await c.query('begin');
      await c.query('set local role gina_app');
      await c.query("select set_config('app.otel_ids', '{}', true)");
      expect((await c.query('select count(*)::int n from butce')).rows[0].n).toBe(0);
      await c.query('rollback');
    } finally { c.release(); }
  });
});
