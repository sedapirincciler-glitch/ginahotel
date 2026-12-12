/**
 * Review analysis (ADR-025). Rules:
 *  RA-01 Reviews come in by hand, by CSV, or (later) from a source adapter; the same review (source + its id) is stored once.
 *  RA-02 Ratings are kept as given and normalised to 0–10 (a 5-point rating × 2).
 *  RA-03 Each review is analysed when it arrives: language, overall sentiment, and topics with their own sentiment.
 *        Without an AI provider the review is stored unanalysed and can be analysed later.
 *  RA-04 Reply drafts are proposals in the review's language; nothing is posted. A person edits, copies it to the site
 *        and marks it replied (who and when are kept).
 *  RA-05 A review rated 6/10 or lower, or with sentiment ≤ −0.3, opens REV-NEGATIVE for the team.
 *  RA-06 Only a first name and an initial are kept for the author (KVKK: as little as needed).
 *  RA-07 The summary compares the last 90 days with the 90 days before: average rating, share of replies, and each
 *        topic's mentions and sentiment, so the owner sees what is getting better or worse.
 */
import type { Tx } from '../../db.js';
import { get as getProvider } from '../../integration/registry.js';
import { REVIEW_TOPICS, type ReviewAnalysis, type ReviewAssistant } from '../../integration/contracts/review-ai.js';
import { openAlert } from '../pms/reservations.js';

export class ReviewError extends Error {
  constructor(public code: 'not_found' | 'invalid_request' | 'no_provider' | 'duplicate', message: string, public params: Record<string, unknown> = {}) { super(message); }
}
export const SOURCES = ['booking', 'google', 'tripadvisor', 'airbnb', 'expedia', 'direct', 'other'] as const;
export interface ReviewInput { source: string; external_id?: string | null; author?: string | null; rating?: number | null; scale?: 5 | 10; title?: string | null; text: string; posted_on: string }

export const shortName = (n?: string | null) => {
  const p = (n ?? '').trim().split(/\s+/).filter(Boolean);
  return p.length ? (p[0].slice(0, 30) + (p[1] ? ` ${p[p.length - 1][0].toLocaleUpperCase('tr')}.` : '')) : null;
};

async function ai(c: Tx, hotelId: string): Promise<ReviewAssistant | null> {
  const conn = (await c.query(`select provider from integration_connection where hotel_id = $1 and domain = 'llm' and status = 'active' order by created_at desc limit 1`, [hotelId])).rows[0];
  if (!conn) return null;
  try { const p = getProvider<Partial<ReviewAssistant>>('llm', conn.provider); return typeof p.analyze === 'function' && typeof p.draftReply === 'function' ? p as ReviewAssistant : null; } catch { return null; }
}

function check(r: ReviewInput) {
  if (!(SOURCES as readonly string[]).includes(r.source)) throw new ReviewError('invalid_request', 'Unknown source', { source: r.source });
  if (!r.text?.trim() || r.text.length > 5000) throw new ReviewError('invalid_request', 'The review text is required (at most 5000 characters)');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(r.posted_on) || Number.isNaN(Date.parse(r.posted_on))) throw new ReviewError('invalid_request', 'Bad date', { posted_on: r.posted_on });
  const scale = r.scale ?? 10;
  if (r.rating != null && !(r.rating >= 0 && r.rating <= scale)) throw new ReviewError('invalid_request', 'Rating out of range', { rating: r.rating, scale });
  return scale;
}

async function analyzeAndStore(c: Tx, hotelId: string, id: string, a: ReviewAssistant) {
  const r = (await c.query(`select title, text, rating::float8 rating from review where id = $1`, [id])).rows[0];
  const x: ReviewAnalysis = await a.analyze({ text: r.text, title: r.title });
  const topics = x.topics.filter((t) => (REVIEW_TOPICS as readonly string[]).includes(t.topic)).map((t) => ({ topic: t.topic, sentiment: Math.max(-1, Math.min(1, t.sentiment)) }));
  const sentiment = Math.max(-1, Math.min(1, x.sentiment));
  await c.query(`update review set language = $2, sentiment = $3, topics = $4 where id = $1`, [id, /^[a-z]{2}$/.test(x.language) ? x.language : 'tr', sentiment, JSON.stringify(topics)]);
  return { sentiment, rating: r.rating as number | null };
}

/** RA-01..RA-03, RA-05, RA-06. Returns the ids stored and the duplicates skipped. */
export async function addReviews(c: Tx, hotelId: string, rows: ReviewInput[], userId: string) {
  if (!rows.length || rows.length > 2000) throw new ReviewError('invalid_request', 'Send 1 to 2000 reviews');
  const a = await ai(c, hotelId);
  const ids: string[] = []; let duplicates = 0;
  for (const r of rows) {
    const scale = check(r);
    const rating = r.rating == null ? null : Math.round((r.rating * (10 / scale)) * 100) / 100;
    const ins = await c.query(`insert into review (hotel_id, source, external_id, author, rating, rating_raw, scale, title, text, posted_on, created_by)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) on conflict (hotel_id, source, external_id) where external_id is not null do nothing returning id`,
      [hotelId, r.source, r.external_id?.trim() || null, shortName(r.author), rating, r.rating ?? null, r.rating == null ? null : scale, r.title?.slice(0, 200) || null, r.text.trim(), r.posted_on, userId]);
    if (!ins.rowCount) { duplicates++; continue; }
    const id = ins.rows[0].id as string;
    ids.push(id);
    const s = a ? await analyzeAndStore(c, hotelId, id, a) : { sentiment: null, rating };
    if ((rating != null && rating <= 6) || (s.sentiment != null && s.sentiment <= -0.3))
      await openAlert(c, { hotelId, rule: 'REV-NEGATIVE', priority: 'medium', key: `review:${id}`, message: 'A negative review needs a reply.', reason: { reviewId: id, rating, source: r.source } });
  }
  return { added: ids.length, duplicates, analysed: a ? ids.length : 0, ids };
}

export async function analyzePending(c: Tx, hotelId: string) {
  const a = await ai(c, hotelId);
  if (!a) throw new ReviewError('no_provider', 'No AI provider is connected');
  const ids = (await c.query(`select id from review where hotel_id = $1 and sentiment is null order by posted_on desc limit 200`, [hotelId])).rows.map((r) => r.id as string);
  for (const id of ids) await analyzeAndStore(c, hotelId, id, a);
  return { analysed: ids.length };
}

export async function draft(c: Tx, hotelId: string, id: string) {
  const a = await ai(c, hotelId);
  if (!a) throw new ReviewError('no_provider', 'No AI provider is connected');
  const r = (await c.query(`select r.*, h.name hotel from review r join hotel h on h.id = r.hotel_id where r.id = $1 and r.hotel_id = $2`, [id, hotelId])).rows[0];
  if (!r) throw new ReviewError('not_found', 'Not found');
  const analysis: ReviewAnalysis = r.sentiment == null ? await a.analyze({ text: r.text, title: r.title }) : { language: r.language, sentiment: Number(r.sentiment), topics: r.topics };
  const signature = r.language === 'tr' ? `${r.hotel} ekibi` : `The ${r.hotel} team`;
  const text = (await a.draftReply({ hotel: r.hotel, author: r.author, text: r.text, analysis, signature })).slice(0, 3000);
  await c.query(`update review set reply_draft = $2 where id = $1`, [id, text]);
  return { id, reply_draft: text };
}

/** RA-04: a person sent the reply on the site (or decided not to). */
export async function decide(c: Tx, hotelId: string, id: string, d: { action: 'replied' | 'ignored' | 'reopen'; reply?: string }, userId: string) {
  const reply = d.reply?.trim() ?? null;
  if (d.action === 'replied' && (!reply || reply.length > 3000)) throw new ReviewError('invalid_request', 'The reply text is required');
  const r = await c.query(`update review set status = $3, reply = case when $3 = 'replied' then $4 else reply end,
      replied_at = case when $3 = 'replied' then now() when $3 = 'new' then null else replied_at end,
      replied_by = case when $3 = 'replied' then $5::uuid when $3 = 'new' then null else replied_by end
    where id = $1 and hotel_id = $2`, [id, hotelId, d.action === 'reopen' ? 'new' : d.action, reply, userId]);
  if (!r.rowCount) throw new ReviewError('not_found', 'Not found');
  if (d.action !== 'reopen') await c.query(`update alert set status = 'closed' where hotel_id = $1 and dedupe_key = $2 and status = 'open'`, [hotelId, `review:${id}`]);
  return one(c, hotelId, id);
}

export async function one(c: Tx, hotelId: string, id: string) {
  const r = (await c.query(`select r.id, r.source, r.external_id, r.author, r.rating::float8 rating, r.rating_raw::float8 rating_raw, r.scale, r.title, r.text, r.language,
      r.posted_on::text posted_on, r.sentiment::float8 sentiment, r.topics, r.status, r.reply_draft, r.reply, r.replied_at, u.name replied_by_name
    from review r left join app_user u on u.id = r.replied_by where r.id = $1 and r.hotel_id = $2`, [id, hotelId])).rows[0];
  if (!r) throw new ReviewError('not_found', 'Not found');
  return r;
}

export async function list(c: Tx, hotelId: string, f: { status?: string; source?: string; topic?: string; negative?: boolean; limit?: number }) {
  const where = ['r.hotel_id = $1'], vals: unknown[] = [hotelId];
  if (f.status) { vals.push(f.status); where.push(`r.status = $${vals.length}`); }
  if (f.source) { vals.push(f.source); where.push(`r.source = $${vals.length}`); }
  if (f.topic) { vals.push(JSON.stringify([{ topic: f.topic }])); where.push(`r.topics @> $${vals.length}::jsonb`); }
  if (f.negative) where.push(`(r.rating <= 6 or r.sentiment <= -0.3)`);
  return (await c.query(`select r.id, r.source, r.author, r.rating::float8 rating, r.title, left(r.text, 280) excerpt, r.language, r.posted_on::text posted_on,
      r.sentiment::float8 sentiment, r.topics, r.status, r.reply_draft is not null has_draft
    from review r where ${where.join(' and ')} order by r.posted_on desc, r.created_at desc limit ${Math.min(500, f.limit ?? 200)}`, vals)).rows;
}

/** RA-07 */
export async function summary(c: Tx, hotelId: string) {
  const today = (await c.query(`select (now() at time zone time_zone)::date d from hotel where id = $1`, [hotelId])).rows[0].d;
  const period = async (fromDays: number, toDays: number) => {
    const s = (await c.query(`select count(*)::int n, avg(rating)::float8 rating, count(*) filter (where status = 'replied')::int replied,
        count(*) filter (where rating <= 6 or sentiment <= -0.3)::int negative
      from review where hotel_id = $1 and posted_on > $2::date - $3::int and posted_on <= $2::date - $4::int`, [hotelId, today, fromDays, toDays])).rows[0];
    const t = (await c.query(`select x->>'topic' topic, count(*)::int n, avg((x->>'sentiment')::numeric)::float8 sentiment
      from review r, jsonb_array_elements(r.topics) x where r.hotel_id = $1 and r.posted_on > $2::date - $3::int and r.posted_on <= $2::date - $4::int group by 1`, [hotelId, today, fromDays, toDays])).rows;
    return { ...s, rating: s.rating == null ? null : Math.round(s.rating * 100) / 100, topics: Object.fromEntries(t.map((x) => [x.topic, { n: x.n, sentiment: Math.round(x.sentiment * 1000) / 1000 }])) };
  };
  const now = await period(90, 0), before = await period(180, 90);
  const bySource = (await c.query(`select source, count(*)::int n, avg(rating)::float8 rating from review where hotel_id = $1 and posted_on > $2::date - 90 group by 1 order by 2 desc`, [hotelId, today])).rows
    .map((x) => ({ ...x, rating: x.rating == null ? null : Math.round(x.rating * 100) / 100 }));
  const waiting = (await c.query(`select count(*)::int n from review where hotel_id = $1 and status = 'new'`, [hotelId])).rows[0].n;
  const unanalysed = (await c.query(`select count(*)::int n from review where hotel_id = $1 and sentiment is null`, [hotelId])).rows[0].n;
  const topics = REVIEW_TOPICS.map((k) => ({ topic: k, now: now.topics[k] ?? null, before: before.topics[k] ?? null })).filter((x) => x.now || x.before)
    .sort((a, b) => (b.now?.n ?? 0) - (a.now?.n ?? 0));
  return { last_90: { n: now.n, rating: now.rating, replied: now.replied, negative: now.negative }, previous_90: { n: before.n, rating: before.rating, replied: before.replied, negative: before.negative },
    topics, by_source: bySource, waiting, unanalysed, ai: !!(await ai(c, hotelId)) };
}
