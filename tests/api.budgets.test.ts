import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/api/app.js';
import { budgetFixtures } from './helpers.js';

const { input: body, expected } = budgetFixtures();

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
    expect(j.lines.RES_GROSS_PROFIT.year).toBeCloseTo(expected.lines.RES_GROSS_PROFIT.year!, 6);
    expect(j.lines.KPI_OCCUPANCY.months[0]).toBeNull();
    expect(j.warnings).toEqual([]);
  });

  it('422 with a clear message on a business-rule error', async () => {
    const bad = structuredClone(body);
    bad.months[6].occupancy = 120;
    const r = await app.inject({ method: 'POST', url: '/v1/budgets/calculate', payload: bad });
    expect(r.statusCode).toBe(422);
    expect(r.json().message).toMatch(/occupancy/);
  });

  it('400 when the shape is wrong (11 months)', async () => {
    const bad = structuredClone(body);
    bad.months.pop();
    const r = await app.inject({ method: 'POST', url: '/v1/budgets/calculate', payload: bad });
    expect(r.statusCode).toBe(400);
  });
});
