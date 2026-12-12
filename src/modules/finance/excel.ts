/**
 * Actual expenses as an Excel sheet (ADR-020, F-03): one sheet, one row per category.
 * Columns: Kod | Kalem | Tutar | Para birimi | Kur (1 EUR = ? TRY).
 * Standard categories keep their code (G01..G12). A row without a code is a custom category (X:<name>).
 * Other revenue (not rooms) is the R03 row. Empty or zero amounts are skipped.
 * Shared by the browser (template download, upload) and the tests; no I/O here.
 */
import { EXPENSE_CATEGORIES } from '../budget/keys.js';

export type Cell = string | number | null | undefined | Date | boolean;
export type ExpenseLine = { code: string; amount: number; currency: 'EUR' | 'TRY'; fx_rate?: number };
export type ParsedExpenses = { lines: ExpenseLine[]; errors: Array<{ row: number; code: string; params?: Record<string, unknown> }>; year?: number; month?: number };

export const SHEET = 'Giderler';
const HEAD = ['Kod', 'Kalem', 'Tutar', 'Para birimi', 'Kur (1 EUR = ? TRY)'];
const OTHER_REVENUE = { code: 'R03', name: 'Diğer gelir (oda dışı)' };
const STD = new Map(EXPENSE_CATEGORIES.map((k) => [k.key, k.nameTr]));
const BY_NAME = new Map(EXPENSE_CATEGORIES.map((k) => [k.nameTr.toLocaleLowerCase('tr'), k.key]));

/** The template: title, the month, the header, then a row for each standard category plus any lines already entered. */
export function writeExpenses(h: { name: string; currency: 'EUR' | 'TRY' }, year: number, month: number,
  lines: Array<{ code: string; name?: string; amount: number | string; currency: string; fx_rate?: number | string | null }> = []): Cell[][] {
  const have = new Map(lines.map((l) => [l.code, l]));
  const row = (code: string, name: string) => {
    const l = have.get(code);
    return [code.startsWith('X:') ? '' : code, name, l ? Number(l.amount) : null, l?.currency ?? h.currency, l?.fx_rate != null ? Number(l.fx_rate) : null];
  };
  return [
    [`${h.name} · gerçekleşen giderler`],
    ['Yıl', year], ['Ay', month],
    ['Tutarları KDV dahil, faturadaki gibi girin. Kodu boş satır yeni bir kalemdir. Para birimi raporlama biriminden farklıysa kuru yazın.'],
    [],
    HEAD,
    ...EXPENSE_CATEGORIES.map((k) => row(k.key, k.nameTr)),
    ...lines.filter((l) => l.code.startsWith('X:')).map((l) => row(l.code, l.code.slice(2))),
    row(OTHER_REVENUE.code, OTHER_REVENUE.name),
  ];
}

const num = (v: Cell): number | null => {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  // "1.234,56" (tr) or "1,234.56" (en) or "1234.56"
  const s = String(v).trim().replace(/[€₺\s]/g, '');
  const tr = /^-?\d{1,3}(\.\d{3})*(,\d+)?$/.test(s) || /^-?\d+,\d+$/.test(s);
  const x = Number(tr ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, ''));
  return Number.isFinite(x) ? x : NaN;
};

/** Reads the sheet back. Unknown codes, bad amounts, a bad currency and a missing rate are reported by row (1-based). */
export function parseExpenses(input: Cell[][] | Array<{ sheet: string; data: Cell[][] }>, reporting: 'EUR' | 'TRY'): ParsedExpenses {
  const out: ParsedExpenses = { lines: [], errors: [] };
  // read-excel-file gives every sheet ({ sheet, data }); take "Giderler", or the only sheet
  const sheets = input.length && !Array.isArray(input[0]) ? input as Array<{ sheet: string; data: Cell[][] }> : null;
  const rows: Cell[][] = sheets ? (sheets.find((x) => x.sheet.trim().toLocaleLowerCase('tr') === 'giderler') ?? (sheets.length === 1 ? sheets[0] : { data: [] })).data : input as Cell[][];
  const head = rows.findIndex((r) => String(r?.[0] ?? '').trim() === 'Kod' && String(r?.[2] ?? '').trim() === 'Tutar');
  for (const r of rows.slice(0, Math.max(0, head))) {
    const k = String(r?.[0] ?? '').trim();
    if (k === 'Yıl') out.year = Number(r[1]); else if (k === 'Ay') out.month = Number(r[1]);
  }
  if (head < 0) { out.errors.push({ row: 0, code: 'xl_no_header' }); return out; }
  const seen = new Set<string>();
  rows.slice(head + 1).forEach((r, i) => {
    const rowNo = head + 2 + i;
    const rawCode = String(r?.[0] ?? '').trim().toUpperCase(), name = String(r?.[1] ?? '').trim();
    const amount = num(r?.[2]);
    if (!rawCode && !name) return;
    if (amount == null || amount === 0) return;
    if (Number.isNaN(amount) || amount < 0) { out.errors.push({ row: rowNo, code: 'xl_bad_amount', params: { name: name || rawCode } }); return; }
    let code = rawCode;
    if (!code) code = BY_NAME.get(name.toLocaleLowerCase('tr')) ?? `X:${name.slice(0, 60)}`;
    else if (code !== OTHER_REVENUE.code && !STD.has(code)) { out.errors.push({ row: rowNo, code: 'xl_bad_code', params: { code: rawCode } }); return; }
    if (seen.has(code)) { out.errors.push({ row: rowNo, code: 'xl_duplicate', params: { name: name || code } }); return; }
    seen.add(code);
    const currency = String(r?.[3] ?? reporting).trim().toUpperCase() || reporting;
    if (currency !== 'EUR' && currency !== 'TRY') { out.errors.push({ row: rowNo, code: 'xl_bad_currency', params: { currency } }); return; }
    const fx = num(r?.[4]);
    if (currency !== reporting && !(fx && fx > 0)) { out.errors.push({ row: rowNo, code: 'xl_need_fx', params: { name: name || code } }); return; }
    out.lines.push({ code, amount: Math.round(amount * 100) / 100, currency, ...(currency !== reporting ? { fx_rate: fx! } : {}) });
  });
  return out;
}

export const expenseName = (code: string) => (code === 'R03' ? OTHER_REVENUE.name : code.startsWith('X:') ? code.slice(2) : STD.get(code) ?? code);
