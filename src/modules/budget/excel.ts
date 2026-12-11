/**
 * Budget Excel ⇄ budget body (K-01: Excel and the in-app form edit the same draft).
 *
 * The layout is the "Girdiler" (inputs) sheet of the ginahotel-butce skill's Excel, so Cenk's existing files load as they are:
 *  - labels in column A, unit in B, January…December in C…N;
 *  - sections found by their titles, not by row numbers (rows may be added or removed by hand).
 * Pure functions on a 2-D array of cells: the browser reads/writes the .xlsx, the same code runs in tests.
 * Business rules (occupancy range, FX needed…) are checked by the budget calculation, not here.
 */
import { expenseCode } from './keys.js';

export type Cell = string | number | boolean | Date | null;
export type Rows = Cell[][];
type Currency = 'EUR' | 'TRY';

export interface BudgetBodyX {
  adr_currency?: Currency;
  months: Array<{ open_days: number; closed_room_nights?: number; occupancy?: number; adr?: number; other_revenue?: number; fx_rate?: number | null }>;
  channels?: Array<{ name: string; share: number; commission: number }>;
  expenses?: Array<{ category: string; code?: string; behavior?: 'fixed' | 'variable'; currency?: Currency; monthly: number | number[] }>;
}

export interface ParsedExcel {
  body: BudgetBodyX;
  hotel: { name?: string; year?: number; room_count?: number; reporting_currency?: Currency };
  errors: { code: string; row?: number; params?: Record<string, unknown> }[];
  warnings: { code: string; row?: number; params?: Record<string, unknown> }[];
}

export const MONTH_TR = ['Oca', 'Şub', 'Mar', 'Nis', 'May', 'Haz', 'Tem', 'Ağu', 'Eyl', 'Eki', 'Kas', 'Ara'];
const FIRST_MONTH_COL = 2; // C
const norm = (v: Cell) => (v == null ? '' : String(v)).trim().toLocaleLowerCase('tr');
const startsWith = (v: Cell, s: string) => norm(v).startsWith(s.toLocaleLowerCase('tr'));

/** "0,72", "72%", 72, 0.72 → number (no scaling here) */
function num(v: Cell): number | null {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean' || v instanceof Date) return null;
  const s = v.replace(/\s/g, '').replace('%', '');
  const t = /,\d{1,2}$/.test(s) && !/\.\d{3}/.test(s) ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}
const ratio = (v: Cell) => { const n = num(v); return n == null ? null : n > 1 ? n / 100 : n; };
const cur = (v: Cell): Currency | null => { const s = String(v ?? '').trim().toUpperCase(); return s === 'EUR' || s === 'TRY' ? s : s === '€' ? 'EUR' : s === '₺' || s === 'TL' ? 'TRY' : null; };

export function parseGirdiler(sheets: { sheet: string; data: Rows }[]): ParsedExcel {
  const out: ParsedExcel = { body: { months: [] }, hotel: {}, errors: [], warnings: [] };
  const sheet = sheets.find((s) => norm(s.sheet) === 'girdiler') ?? (sheets.length === 1 ? sheets[0] : undefined);
  if (!sheet) { out.errors.push({ code: 'xl_no_inputs_sheet', params: { sheets: sheets.map((s) => s.sheet).join(', ') } }); return out; }
  const rows = sheet.data;
  const find = (test: (a: Cell) => boolean, from = 0) => { for (let i = from; i < rows.length; i++) if (test(rows[i]?.[0] ?? null)) return i; return -1; };
  const val = (label: string) => { const i = find((a) => norm(a) === label.toLocaleLowerCase('tr')); return i < 0 ? null : rows[i][1] ?? null; };

  out.hotel = {
    name: val('Otel') ? String(val('Otel')) : undefined,
    year: num(val('Bütçe yılı')) ?? undefined,
    room_count: num(val('Oda sayısı')) ?? undefined,
    reporting_currency: cur(val('Raporlama para birimi')) ?? undefined,
  };
  const adrCur = cur(val('ADR girdisinin para birimi'));
  if (adrCur) out.body.adr_currency = adrCur;

  // Monthly inputs
  const monthly = (test: (a: Cell) => boolean, key: string, required: boolean) => {
    const i = find(test);
    if (i < 0) { if (required) out.errors.push({ code: 'xl_missing_row', params: { row: key } }); return null; }
    return Array.from({ length: 12 }, (_, m) => {
      const c = rows[i][FIRST_MONTH_COL + m] ?? null;
      const n = num(c);
      if (c != null && c !== '' && n == null) out.errors.push({ code: 'xl_not_a_number', row: i + 1, params: { row: key, month: MONTH_TR[m], value: String(c) } });
      return n;
    });
  };
  const open = monthly((a) => norm(a) === 'açık gün', 'Açık gün', true);
  const closed = monthly((a) => startsWith(a, 'kapalı'), 'Kapalı / bakımdaki oda gecesi', false);
  const occ = monthly((a) => startsWith(a, 'bütçe doluluk'), 'Bütçe doluluk', true);
  const adr = monthly((a) => startsWith(a, 'bütçe adr'), 'Bütçe ADR', true);
  const other = monthly((a) => startsWith(a, 'diğer gelir'), 'Diğer gelir', false);
  const fx = monthly((a) => startsWith(a, 'bütçe kuru'), 'Bütçe kuru', false);
  if (open && occ && adr) {
    out.body.months = Array.from({ length: 12 }, (_, m) => {
      const o = Math.round(open[m] ?? 0);
      if (o < 0 || o > 31) out.errors.push({ code: 'xl_open_days', params: { month: MONTH_TR[m], value: o } });
      const occupancy = occ[m] == null ? 0 : occ[m]! > 1 ? occ[m]! / 100 : occ[m]!;
      return {
        open_days: o, closed_room_nights: closed?.[m] ?? 0, occupancy, adr: adr[m] ?? 0, other_revenue: other?.[m] ?? 0,
        ...(fx ? { fx_rate: fx[m] } : {}),
      };
    });
  }

  // Channels: from the section title to the "Toplam" row
  const ch = find((a) => startsWith(a, 'kanal karması'));
  if (ch >= 0) {
    const list: NonNullable<BudgetBodyX['channels']> = [];
    for (let i = ch + 2; i < rows.length && !startsWith(rows[i]?.[0] ?? null, 'toplam') && rows[i]?.[0] != null && rows[i][0] !== ''; i++) {
      const share = ratio(rows[i][1] ?? null), commission = ratio(rows[i][2] ?? null);
      if (share == null || commission == null) { out.errors.push({ code: 'xl_channel', row: i + 1, params: { name: String(rows[i][0]) } }); continue; }
      list.push({ name: String(rows[i][0]).trim(), share, commission });
    }
    const total = list.reduce((s, c) => s + c.share, 0);
    if (list.length && Math.abs(total - 1) > 0.005) out.warnings.push({ code: 'xl_channel_total', params: { total: Math.round(total * 1000) / 10 } });
    out.body.channels = list;
  }

  // Expenses: after the section title, the header and the note line, until an empty row
  const ex = find((a) => startsWith(a, 'giderler'));
  if (ex >= 0) {
    const list: NonNullable<BudgetBodyX['expenses']> = [];
    let i = ex + 2;
    if (rows[i] && rows[i].slice(FIRST_MONTH_COL, FIRST_MONTH_COL + 12).every((c) => c == null || c === '')) i++; // the explanation line
    for (; i < rows.length && rows[i]?.[0] != null && rows[i][0] !== ''; i++) {
      const r = rows[i];
      const category = String(r[0]).trim();
      const behavior = startsWith(r[1] ?? null, 'değişken') || startsWith(r[1] ?? null, 'degisken') ? 'variable' : 'fixed';
      const currency = cur(r[FIRST_MONTH_COL + 12] ?? null) ?? out.hotel.reporting_currency ?? 'EUR';
      const monthlyVals = Array.from({ length: 12 }, (_, m) => {
        const c = r[FIRST_MONTH_COL + m] ?? null, n = num(c);
        if (c != null && c !== '' && n == null) out.errors.push({ code: 'xl_not_a_number', row: i + 1, params: { row: category, month: MONTH_TR[m], value: String(c) } });
        return n ?? 0;
      });
      if (!expenseCode(category)) out.warnings.push({ code: 'xl_category_candidate', row: i + 1, params: { name: category } });
      list.push({ category, behavior, currency, monthly: monthlyVals.every((v) => v === monthlyVals[0]) ? monthlyVals[0] : monthlyVals });
    }
    out.body.expenses = list;
  }
  return out;
}

/** The same "Girdiler" layout, values only (the skill's Excel adds the other sheets and formulas). */
export function writeGirdiler(h: { name: string; year: number; room_count: number; reporting_currency: Currency }, b: BudgetBodyX, meta: { version?: number; status?: string; by?: string; date?: string } = {}): Rows {
  const R: Rows = [];
  const pad = (r: Cell[]) => { while (r.length < 16) r.push(null); return r; };
  const adrCur = b.adr_currency ?? h.reporting_currency;
  const needFx = adrCur !== h.reporting_currency || (b.expenses ?? []).some((e) => (e.currency ?? h.reporting_currency) !== h.reporting_currency) || b.months.some((m) => m.fx_rate != null);
  R.push(pad([`${h.name} · ${h.year} bütçe girdileri`]));
  R.push(pad(['Mavi yazılı, sarı zeminli hücreler girdidir. Yalnızca bunları değiştirin; diğer sayfalar kendiliğinden güncellenir.']));
  R.push(pad([]));
  R.push(pad(['OTEL']));
  R.push(pad(['Otel', h.name]), pad(['Bütçe yılı', h.year]), pad(['Oda sayısı', h.room_count]), pad(['Raporlama para birimi', h.reporting_currency]),
    pad(['ADR girdisinin para birimi', adrCur]), pad(['Versiyon', meta.version ?? 1]), pad(['Durum', meta.status ?? 'Taslak']),
    pad(['Hazırlayan', meta.by ?? '']), pad(['Hazırlanma tarihi', meta.date ?? '']));
  R.push(pad([]));
  R.push(pad(['AYLIK GİRDİLER']));
  R.push(pad(['Kalem', 'Birim', ...MONTH_TR]));
  const m = b.months;
  R.push(pad(['Açık gün', 'gün', ...m.map((x) => x.open_days)]));
  R.push(pad(['Kapalı / bakımdaki oda gecesi', 'oda gecesi', ...m.map((x) => x.closed_room_nights ?? 0)]));
  R.push(pad(['Bütçe doluluk', '%', ...m.map((x) => { const o = x.occupancy ?? 0; return o > 1 ? o / 100 : o; })]));
  R.push(pad(['Bütçe ADR (KDV ve konaklama vergisi hariç)', adrCur, ...m.map((x) => x.adr ?? 0)]));
  R.push(pad(['Diğer gelir (oda dışı)', h.reporting_currency, ...m.map((x) => x.other_revenue ?? 0)]));
  if (needFx) R.push(pad(['Bütçe kuru (1 EUR = ? TRY)', 'TRY', ...m.map((x) => x.fx_rate ?? null)]));
  R.push(pad([]), pad([]));
  R.push(pad(['KANAL KARMASI (yıllık)']));
  R.push(pad(['Kanal', 'Pay', 'Komisyon']));
  for (const c of b.channels ?? []) R.push(pad([c.name, c.share, c.commission]));
  R.push(pad(['Toplam / ağırlıklı komisyon']));
  R.push(pad([]));
  R.push(pad(['GİDERLER (kaynak para biriminde)']));
  R.push(pad(['Kategori', 'Davranış', ...MONTH_TR, 'PB', 'Not']));
  R.push(pad(['Sabit: aylık tutar. Değişken: satılan oda gecesi başına birim maliyet.']));
  for (const e of b.expenses ?? []) {
    const vals = Array.isArray(e.monthly) ? e.monthly : Array.from({ length: 12 }, () => e.monthly as number);
    R.push(pad([e.category, e.behavior === 'variable' ? 'Değişken' : 'Sabit', ...vals, e.currency ?? h.reporting_currency, null]));
  }
  return R;
}
