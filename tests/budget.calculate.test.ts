import { describe, expect, it } from 'vitest';
import { calculate } from '../src/modules/budget/calculate.js';
import { ALL_KEYS } from '../src/modules/budget/keys.js';
import { BudgetInputError, type BudgetInput, type Series } from '../src/modules/budget/types.js';
import { budgetFixtures } from './helpers.js';

// Expected values: the ginahotel-butce skill's Excel, recalculated with LibreOffice.
const { input, expected } = budgetFixtures();
const sample: BudgetInput = input;

function same(actual: Series, exp: { months: (number | null)[]; year: number | null }) {
  [...actual.months, actual.year].forEach((v, i) => {
    const e = [...exp.months, exp.year][i];
    if (e === null) expect(v).toBeNull();
    else expect(v).toBeCloseTo(e, 6);
  });
}

describe('budget calculation — identical to the Excel', () => {
  const r = calculate(sample);

  for (const key of Object.keys(expected.lines)) {
    it(`${key} = Excel`, () => same(r.lines[key], expected.lines[key]));
  }

  it('every expense category matches the Excel', () => {
    for (const e of r.expenses) same(e.amount, expected.expenses[e.category]);
    expect(r.expenses.map((e) => e.code)).toEqual(['G01', 'G02', 'G03', 'G04', 'G05', 'G07', 'G08', 'G09', 'G10']);
  });

  it('no warnings and every line is a registered key', () => {
    expect(r.warnings).toEqual([]);
    const registered = new Set(ALL_KEYS.map((k) => k.key));
    for (const k of Object.keys(r.lines)) expect(registered.has(k)).toBe(true);
  });
});

describe('budget calculation — rules', () => {
  const copy = (): BudgetInput => structuredClone(sample);

  it('in a closed month ratios are null ("–") and revenue is 0 (AK-BUD01-3)', () => {
    const r = calculate(sample);
    expect(r.lines.KPI_OCCUPANCY.months[0]).toBeNull();
    expect(r.lines.R01.months[0]).toBe(0);
  });

  it('yearly occupancy comes from the sums, not the average of monthly ratios', () => {
    const l = calculate(sample).lines;
    expect(l.KPI_OCCUPANCY.year).toBeCloseTo(l.CAP_SOLD_RN.year! / l.CAP_AVAILABLE_RN.year!, 12);
  });

  it('occupancy above 100% is refused (AK-BUD01-4)', () => {
    const g = copy();
    g.months[6].occupancy = 120;
    expect(() => calculate(g)).toThrow(BudgetInputError);
  });

  it('negative ADR is refused', () => {
    const g = copy();
    g.months[6].adr = -1;
    expect(() => calculate(g)).toThrow(/ADR cannot be negative/);
  });

  it('mixed currencies with a missing FX rate is an error (PB-03)', () => {
    const g = copy();
    g.months[3].fx_rate = null;
    expect(() => calculate(g)).toThrow(/Apr/);
  });

  it('a non-standard category becomes a "category candidate" (S-07)', () => {
    const g = copy();
    g.expenses!.push({ category: 'Resepsiyon personeli', monthly: 100, currency: 'EUR' });
    const r = calculate(g);
    expect(r.expenses.at(-1)!.categoryCandidate).toBe(true);
    expect(r.warnings.some((w) => w.includes('category candidate'))).toBe(true);
  });

  it('a warning when channel shares do not add up to 100%', () => {
    const g = copy();
    g.channels![0].share = 40;
    expect(calculate(g).warnings.some((w) => w.includes('95.0%'))).toBe(true);
  });
});
