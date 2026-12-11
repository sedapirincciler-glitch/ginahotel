/**
 * Budget Excel import/export (K-01): the skill's own Excel loads as is, and what we write reads back the same.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import readXlsxFile from 'read-excel-file/node';
import writeXlsxFile from 'write-excel-file/node';
import { parseGirdiler, writeGirdiler } from '../src/modules/budget/excel.js';
import { calculateBudget } from '../src/api/v1/budgets.js';

const sample = JSON.parse(readFileSync('tests/fixtures/sample_budget_input.json', 'utf8'));

describe('budget Excel', () => {
  it('reads the Excel the budget skill produces and calculates the same result as its input', async () => {
    const sheets = await readXlsxFile('tests/fixtures/budget_template_sample.xlsx');
    const p = parseGirdiler(sheets as any);
    expect(p.errors).toEqual([]);
    expect(p.hotel).toMatchObject({ year: 2027, room_count: 14, reporting_currency: 'EUR' });
    expect(p.body.channels).toHaveLength(4);
    expect(p.body.expenses).toHaveLength(9);
    const fromExcel = calculateBudget({ hotel: sample.hotel, ...p.body });
    const fromInput = calculateBudget(sample);
    expect(fromExcel.lines.RES_GROSS_PROFIT.year).toBeCloseTo(fromInput.lines.RES_GROSS_PROFIT.year!, 6);
    expect(fromExcel.lines.R01.months).toEqual(fromInput.lines.R01.months);
  });

  it('round trip: write → read gives the same body', async () => {
    const h = { name: 'Taş Konak', year: 2027, room_count: 12, reporting_currency: 'EUR' as const };
    const body = { adr_currency: 'EUR' as const, months: sample.months, channels: [{ name: 'Booking.com', share: 0.6, commission: 0.15 }, { name: 'Direkt', share: 0.4, commission: 0 }],
      expenses: [{ category: 'Enerji ve su', behavior: 'fixed' as const, currency: 'TRY' as const, monthly: 12000 },
        { category: 'Temizlik malzemesi ve çamaşır', behavior: 'variable' as const, currency: 'EUR' as const, monthly: [0, 0, 0, 0, 9, 9, 9.5, 9.5, 9, 9, 0, 0] }] };
    const rows = writeGirdiler(h, body);
    const buf = await writeXlsxFile([{ sheet: 'Girdiler', data: rows as any }]).toBuffer();
    const p = parseGirdiler(await readXlsxFile(buf) as any);
    expect(p.errors).toEqual([]);
    expect(p.body.channels).toEqual(body.channels);
    expect(p.body.expenses).toEqual(body.expenses);
    expect(calculateBudget({ hotel: { ...h, adr_currency: 'EUR' }, ...p.body }).lines.RES_GROSS_PROFIT.year)
      .toBeCloseTo(calculateBudget({ hotel: { ...h, adr_currency: 'EUR' }, ...body }).lines.RES_GROSS_PROFIT.year!, 6);
  });

  it('reports problems by row instead of guessing', () => {
    const p = parseGirdiler([{ sheet: 'Girdiler', data: [
      ['Açık gün', 'gün', 31, 'otuz', ...Array(10).fill(31)],
      ['Bütçe doluluk', '%', ...Array(12).fill('72%')],
      ['GİDERLER'], ['Kategori'], ['Sabit: …'], ['Havuz bakımı', 'Sabit', ...Array(12).fill(300), 'EUR'],
    ] }]);
    expect(p.errors.map((e) => e.code)).toEqual(['xl_not_a_number', 'xl_missing_row']);
    expect(p.warnings).toEqual([{ code: 'xl_category_candidate', row: 6, params: { name: 'Havuz bakımı' } }]);
    expect(parseGirdiler([{ sheet: 'A', data: [] }, { sheet: 'B', data: [] }]).errors[0].code).toBe('xl_no_inputs_sheet');
  });
});
