/**
 * Reviews from a CSV export (ADR-025, RA-01). Headers in Turkish or English, any order:
 * kaynak/source, tarih/date, puan/rating, ölçek/scale (5 or 10, optional), yazar/author, başlık/title, yorum/text/review, id (optional).
 * Separator , ; or tab; quoted fields may hold separators and line breaks.
 */
import { toDay } from '../revenue/csv.js';
import type { ReviewInput } from './reviews.js';

const H: Record<string, keyof ReviewInput | 'scale'> = {
  kaynak: 'source', source: 'source', kanal: 'source', channel: 'source', tarih: 'posted_on', date: 'posted_on', puan: 'rating', rating: 'rating', score: 'rating', skor: 'rating',
  ölçek: 'scale', olcek: 'scale', scale: 'scale', yazar: 'author', author: 'author', misafir: 'author', guest: 'author', name: 'author', ad: 'author',
  başlık: 'title', baslik: 'title', title: 'title', yorum: 'text', text: 'text', review: 'text', comment: 'text', id: 'external_id', 'yorum id': 'external_id', 'review id': 'external_id',
};
const SRC: Record<string, string> = { 'booking.com': 'booking', booking: 'booking', google: 'google', 'google maps': 'google', tripadvisor: 'tripadvisor', airbnb: 'airbnb', expedia: 'expedia', 'hotels.com': 'expedia',
  direkt: 'direct', direct: 'direct', 'web sitesi': 'direct', website: 'direct' };

function rows(text: string, sep: string) {
  const out: string[][] = []; let row: string[] = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; continue; }
    if (ch === '"') q = true;
    else if (ch === sep) { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cur); out.push(row); row = []; cur = ''; }
    else cur += ch;
  }
  if (cur || row.length) { row.push(cur); out.push(row); }
  return out.map((r) => r.map((x) => x.trim()));
}

export function parseReviewCsv(text: string) {
  const errors: Array<{ line: number; code: string; params?: Record<string, unknown> }> = [];
  const clean = text.replace(/^﻿/, '');
  const firstLine = clean.split(/\r?\n/)[0] ?? '';
  const sep = [';', '\t', ','].map((s) => [s, firstLine.split(s).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const all = rows(clean, sep).filter((r) => r.some(Boolean));
  if (!all.length) return { rows: [] as ReviewInput[], errors: [{ line: 0, code: 'csv_empty' }] };
  const head = all[0].map((h) => H[h.toLocaleLowerCase('tr')] ?? H[h.toLowerCase()]);   // "ID" lowercases to "ıd" in Turkish
  const col = (k: string) => head.indexOf(k as any);
  if (col('text') < 0 || col('posted_on') < 0) return { rows: [] as ReviewInput[], errors: [{ line: 1, code: 'csv_review_header' }] };
  const out: ReviewInput[] = [];
  all.slice(1).forEach((r, i) => {
    const line = i + 2, get = (k: string) => (col(k) >= 0 ? r[col(k)] ?? '' : '');
    const txt = get('text'), day = toDay(get('posted_on'));
    if (!txt) { errors.push({ line, code: 'csv_no_text' }); return; }
    if (!day) { errors.push({ line, code: 'csv_bad_date', params: { value: get('posted_on') } }); return; }
    const srcRaw = get('source').toLocaleLowerCase('tr');
    const source = SRC[srcRaw] ?? (srcRaw ? 'other' : 'other');
    const ratingRaw = get('rating').replace(',', '.');
    const rating = ratingRaw ? Number(ratingRaw) : null;
    // Google, Tripadvisor and Airbnb rate out of 5; the others out of 10, unless the file says otherwise
    const scale = get('scale') ? (Number(get('scale')) === 5 ? 5 : 10) : /^(google|tripadvisor|airbnb)$/.test(source) ? 5 : 10;
    if (rating != null && !(rating >= 0 && rating <= scale)) { errors.push({ line, code: 'csv_bad_rating', params: { value: ratingRaw } }); return; }
    out.push({ source, posted_on: day, text: txt.slice(0, 5000), rating, scale, author: get('author') || null, title: get('title') || null, external_id: get('external_id') || null });
  });
  return { rows: out, errors };
}
