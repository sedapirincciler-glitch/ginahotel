/**
 * Competitor prices from a CSV file (ADR-021, ADR-004 P10). Shared by the browser and the tests; no I/O.
 * Columns (any order, Turkish or English header): competitor/rakip, date/tarih, price/fiyat, currency/para birimi (optional).
 * Separator , ; or tab. Dates YYYY-MM-DD or DD.MM.YYYY (or DD/MM/YYYY). Prices "1.234,50", "1234.50" or "1234".
 */
export type CompetitorRow = { competitor: string; day: string; price: number; currency: 'EUR' | 'TRY' };
export type ParsedCsv = { rows: CompetitorRow[]; errors: Array<{ line: number; code: string; params?: Record<string, unknown> }> };

const H: Record<string, 'competitor' | 'day' | 'price' | 'currency'> = {
  competitor: 'competitor', rakip: 'competitor', otel: 'competitor', hotel: 'competitor', name: 'competitor', ad: 'competitor',
  date: 'day', day: 'day', tarih: 'day', gün: 'day', gun: 'day',
  price: 'price', fiyat: 'price', rate: 'price', tutar: 'price',
  currency: 'currency', 'para birimi': 'currency', pb: 'currency', döviz: 'currency', doviz: 'currency',
};

function splitLine(line: string, sep: string) {
  const out: string[] = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) { if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
    else if (ch === '"') q = true; else if (ch === sep) { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out.map((x) => x.trim());
}
export function toDay(s: string): string | null {
  const t = s.trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  const iso = m ? [m[1], m[2], m[3]] : (m = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(t)) ? [m[3], m[2], m[1]] : null;
  if (!iso) return null;
  const d = `${iso[0]}-${iso[1].padStart(2, '0')}-${iso[2].padStart(2, '0')}`;
  const x = new Date(d + 'T00:00:00Z');
  return !Number.isNaN(x.getTime()) && x.toISOString().slice(0, 10) === d ? d : null;
}
export function toPrice(s: string): number | null {
  const t = s.replace(/[€₺\s]|EUR|TRY|TL/gi, '');
  if (!t) return null;
  const tr = /^\d{1,3}(\.\d{3})+(,\d+)?$/.test(t) || /^\d+,\d{1,2}$/.test(t);
  const x = Number(tr ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, ''));
  return Number.isFinite(x) && x > 0 ? Math.round(x * 100) / 100 : null;
}

export function parseCompetitorCsv(text: string, defaultCurrency: 'EUR' | 'TRY'): ParsedCsv {
  const out: ParsedCsv = { rows: [], errors: [] };
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  const first = lines.findIndex((l) => l.trim());
  if (first < 0) { out.errors.push({ line: 0, code: 'csv_empty' }); return out; }
  const sep = [';', '\t', ','].map((s) => [s, lines[first].split(s).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const head = splitLine(lines[first], sep).map((h) => H[h.toLocaleLowerCase('tr')] ?? H[h.toLowerCase()]);
  const col = (k: string) => head.indexOf(k as any);
  if (col('competitor') < 0 || col('day') < 0 || col('price') < 0) { out.errors.push({ line: first + 1, code: 'csv_header' }); return out; }
  const seen = new Set<string>();
  for (let i = first + 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    if (out.rows.length >= 5000) { out.errors.push({ line: i + 1, code: 'csv_too_many' }); break; }
    const f = splitLine(lines[i], sep);
    const competitor = (f[col('competitor')] ?? '').slice(0, 80), day = toDay(f[col('day')] ?? ''), price = toPrice(f[col('price')] ?? '');
    const cur = (col('currency') >= 0 ? (f[col('currency')] ?? '').toUpperCase().replace('TL', 'TRY') : '') || defaultCurrency;
    if (!competitor) { out.errors.push({ line: i + 1, code: 'csv_no_competitor' }); continue; }
    if (!day) { out.errors.push({ line: i + 1, code: 'csv_bad_date', params: { value: f[col('day')] ?? '' } }); continue; }
    if (price == null) { out.errors.push({ line: i + 1, code: 'csv_bad_price', params: { value: f[col('price')] ?? '' } }); continue; }
    if (cur !== 'EUR' && cur !== 'TRY') { out.errors.push({ line: i + 1, code: 'csv_bad_currency', params: { value: cur } }); continue; }
    const k = `${competitor.toLowerCase()}|${day}`;
    if (seen.has(k)) { out.errors.push({ line: i + 1, code: 'csv_duplicate', params: { competitor, day } }); continue; }
    seen.add(k);
    out.rows.push({ competitor, day, price, currency: cur });
  }
  return out;
}
