import { afterAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildApp } from '../src/api/app.js';

const oku = (f: string) => JSON.parse(readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8'));
const tr = oku('ornek_girdi.json');
const excel = oku('ornek_beklenen_excel.json');

// Same sample budget, in the English API format
const body = {
  hotel: { name: tr.otel.ad, year: tr.otel.yil, room_count: tr.otel.oda_sayisi, reporting_currency: tr.otel.raporlama_pb, adr_currency: tr.otel.adr_pb },
  months: tr.aylar.map((a: any) => ({ open_days: a.acik_gun, closed_room_nights: a.kapali_oda_gecesi, occupancy: a.doluluk, adr: a.adr, other_revenue: a.diger_gelir, fx_rate: a.kur })),
  channels: tr.kanallar.map((k: any) => ({ name: k.ad, share: k.pay, commission: k.komisyon })),
  expenses: tr.giderler.map((g: any) => ({ category: g.kategori, behavior: g.davranis === 'sabit' ? 'fixed' : 'variable', currency: g.pb, monthly: g.aylik })),
};

describe('Budget API v1', async () => {
  const app = await buildApp();
  afterAll(() => app.close());

  it('GET /v1/budget-keys lists English keys incl. Excel codes', async () => {
    const r = await app.inject({ method: 'GET', url: '/v1/budget-keys' });
    expect(r.statusCode).toBe(200);
    const keys = r.json().keys.map((k: any) => k.key);
    expect(keys).toEqual(expect.arrayContaining(['KPI_OCCUPANCY', 'RES_GROSS_PROFIT', 'R01', 'G12']));
    for (const k of keys) expect(k).toMatch(/^[A-Z0-9_]+$/);
  });

  it('POST /v1/budgets/calculate matches the Excel', async () => {
    const r = await app.inject({ method: 'POST', url: '/v1/budgets/calculate', payload: body });
    expect(r.statusCode).toBe(200);
    const j = r.json();
    expect(j.currency).toBe('EUR');
    expect(j.lines.RES_GROSS_PROFIT.year).toBeCloseTo(excel.brut_kar.yil, 6);
    expect(j.lines.KPI_OCCUPANCY.months[0]).toBeNull();
    expect(j.warnings).toEqual([]);
  });

  it('422 with a clear message on a business-rule error', async () => {
    const bad = structuredClone(body);
    bad.months[6].occupancy = 120;
    const r = await app.inject({ method: 'POST', url: '/v1/budgets/calculate', payload: bad });
    expect(r.statusCode).toBe(422);
    expect(r.json().message).toMatch(/doluluk/);
  });

  it('400 when the shape is wrong (11 months)', async () => {
    const bad = structuredClone(body);
    bad.months.pop();
    const r = await app.inject({ method: 'POST', url: '/v1/budgets/calculate', payload: bad });
    expect(r.statusCode).toBe(400);
  });
});
