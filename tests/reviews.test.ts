/** Review analysis (ADR-025, RA-01..RA-07). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../src/db.js';
import { buildApp } from '../src/api/app.js';
import { addMembership } from '../src/modules/auth/repository.js';
import { register } from '../src/integration/registry.js';
import { fakeLlm } from '../src/integration/adapters/fake-guest-assistant.js';
import { parseReviewCsv } from '../src/modules/reviews/csv.js';
import { shortName } from '../src/modules/reviews/reviews.js';
import { bearer, createAndLogIn, tempDb, type TestUser } from './helpers.js';

let db: Db, closeDb: () => Promise<void>, app: FastifyInstance;
let hotel: string, owner: TestUser, staff: TestUser, today: string;
const addDays = (d: string, n: number) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const H = (p: string) => `/v1/hotels/${hotel}${p}`;
const call = (method: 'GET' | 'POST', url: string, u: TestUser, payload?: unknown) => app.inject({ method, url, headers: bearer(u.token), ...(payload === undefined ? {} : { payload: payload as any }) });

beforeAll(async () => {
  ({ db, close: closeDb } = await tempDb('reviews'));
  app = await buildApp({ db, rateLimit: { general: 10_000, login: 10_000 } });
  register({ domain: 'llm', provider: 'fake', name: 'Deneme', credentialFields: [], hasSandbox: true, dataLocation: 'abroad' }, () => fakeLlm());
  hotel = (await db.query(`insert into hotel (name, room_count, reporting_currency) values ('Yorum Otel', 5, 'EUR') returning id`)).rows[0].id;
  today = (await db.query(`select (now() at time zone time_zone)::date::text d from hotel where id = $1`, [hotel])).rows[0].d;
  await db.query(`insert into hotel_module (hotel_id, module) values ($1, 'reviews')`, [hotel]);
  owner = await createAndLogIn(app, db, { email: 'owner@rv.test', name: 'Owner' });
  staff = await createAndLogIn(app, db, { email: 'desk@rv.test', name: 'Desk Deniz' });
  const admin = (await db.query(`insert into app_user (email, name, is_platform_admin) values ('root@rv.test','Root',true) returning id`)).rows[0].id;
  const id = async (e: string) => (await db.query('select id from app_user where email = $1', [e])).rows[0].id;
  await addMembership(db, await id(owner.email), hotel, 'owner', admin);
  await addMembership(db, await id(staff.email), hotel, 'staff', admin);
});
afterAll(async () => { await app?.close(); await closeDb?.(); });

describe('reviews', () => {
  it('without an AI provider: stored unanalysed; a low rating still alerts (RA-03, RA-05, RA-06)', async () => {
    const r = await call('POST', H('/reviews'), owner, { rows: [{ source: 'booking', external_id: 'B-1', author: 'Mehmet Ali Yılmaz', rating: 5.5, text: 'Oda kirli ve gürültülüydü.', posted_on: addDays(today, -3) }] });
    expect(r.statusCode, r.body).toBe(201);
    expect(r.json()).toMatchObject({ added: 1, duplicates: 0, analysed: 0 });
    const one = (await call('GET', H(`/reviews/${r.json().ids[0]}`), staff)).json();
    expect(one).toMatchObject({ author: 'Mehmet Y.', rating: 5.5, scale: 10, sentiment: null, status: 'new' });
    expect((await db.query(`select count(*)::int n from alert where hotel_id = $1 and rule_code = 'REV-NEGATIVE' and status = 'open'`, [hotel])).rows[0].n).toBe(1);
    expect((await call('POST', H(`/reviews/${one.id}/draft`), owner)).json().error).toBe('rv_no_provider');
    expect((await call('POST', H('/reviews'), owner, { rows: [{ source: 'booking', external_id: 'B-1', text: 'tekrar', posted_on: today }] })).json()).toMatchObject({ added: 0, duplicates: 1 });
    expect(shortName('ayşe')).toBe('ayşe');
    expect(shortName('  ')).toBeNull();
  });

  it('with a provider: topics and sentiment; the pending one can be analysed later (RA-02, RA-03)', async () => {
    await db.query(`insert into integration_connection (hotel_id, domain, provider, name) values ($1, 'llm', 'fake', 'Deneme')`, [hotel]);
    expect((await call('POST', H('/reviews/analyze'), owner)).json()).toEqual({ analysed: 1 });
    const r = (await call('POST', H('/reviews'), owner, { rows: [
      { source: 'google', author: 'Emma Johnson', rating: 5, scale: 5, text: 'Lovely stay. The breakfast was delicious and the staff were so friendly. The room was spotless.', posted_on: addDays(today, -10) },
      { source: 'tripadvisor', rating: 2, scale: 5, text: 'Great location, but the bathroom was dirty and the wifi was broken.', posted_on: addDays(today, -20) },
      { source: 'booking', rating: 9.2, text: 'Konum harika, kahvaltı çok lezzetli.', posted_on: addDays(today, -120) }] })).json();
    expect(r).toMatchObject({ added: 3, analysed: 3 });
    const list = (await call('GET', H('/reviews'), owner)).json().reviews;
    const emma = list.find((x: any) => x.author === 'Emma J.');
    expect(emma.rating).toBe(10);
    expect(emma.sentiment).toBeGreaterThan(0.5);
    expect(emma.topics.map((t: any) => t.topic).sort()).toEqual(['breakfast', 'cleanliness', 'room', 'staff']);
    const trip = list.find((x: any) => x.source === 'tripadvisor');
    expect(trip.rating).toBe(4);
    expect(Object.fromEntries(trip.topics.map((t: any) => [t.topic, Math.sign(t.sentiment)]))).toMatchObject({ location: 1, bathroom: -1, wifi: -1 });
    expect((await call('GET', H('/reviews?topic=breakfast'), owner)).json().reviews).toHaveLength(2);
    expect((await call('GET', H('/reviews?negative=true'), owner)).json().reviews).toHaveLength(2);
  });

  it('drafts in the review’s language; a person sends it; nothing is posted (RA-04)', async () => {
    const list = (await call('GET', H('/reviews'), owner)).json().reviews;
    const trip = list.find((x: any) => x.source === 'tripadvisor');
    const d = (await call('POST', H(`/reviews/${trip.id}/draft`), staff)).json();
    expect(d.reply_draft).toMatch(/^Hello,\nThank you for staying at Yorum Otel/);
    expect(d.reply_draft).toContain('We are sorry about');
    expect(d.reply_draft).toContain('The Yorum Otel team');
    const tr = list.find((x: any) => x.language === 'tr' && x.source === 'booking' && x.rating === 9.2);
    expect((await call('POST', H(`/reviews/${tr.id}/draft`), owner)).json().reply_draft).toMatch(/^Merhaba,\nYorum Otel'ı tercih ettiğiniz/);
    expect((await call('POST', H(`/reviews/${trip.id}/decision`), staff, { action: 'replied' })).statusCode).toBe(422);
    const done = (await call('POST', H(`/reviews/${trip.id}/decision`), staff, { action: 'replied', reply: d.reply_draft + '\nP.S. The Wi-Fi is fixed.' })).json();
    expect(done).toMatchObject({ status: 'replied', replied_by_name: 'Desk Deniz' });
    expect((await db.query(`select count(*)::int n from alert where hotel_id = $1 and dedupe_key = $2 and status = 'open'`, [hotel, `review:${trip.id}`])).rows[0].n).toBe(0);
    expect((await call('POST', H(`/reviews/${trip.id}/decision`), owner, { action: 'reopen' })).json()).toMatchObject({ status: 'new', replied_at: null });
  });

  it('the summary compares the last 90 days with the 90 before (RA-07); permissions and the module gate', async () => {
    const s = (await call('GET', H('/reviews/summary'), staff)).json();
    expect(s.last_90).toMatchObject({ n: 3, negative: 2 });
    expect(s.last_90.rating).toBeCloseTo((5.5 + 10 + 4) / 3, 2);
    expect(s.previous_90).toMatchObject({ n: 1, rating: 9.2 });
    const b = s.topics.find((t: any) => t.topic === 'breakfast');
    expect([b.now.n, b.before.n]).toEqual([1, 1]);
    expect(s.by_source.map((x: any) => x.source).sort()).toEqual(['booking', 'google', 'tripadvisor']);
    expect(s.ai).toBe(true);
    expect((await call('POST', H('/reviews'), staff, { rows: [{ source: 'booking', text: 'x', posted_on: today }] })).statusCode).toBe(403);
    expect((await call('POST', H('/reviews'), owner, { rows: [{ source: 'booking', text: 'x', posted_on: '2026-13-01' }] })).statusCode).toBe(422);
    await db.query(`delete from hotel_module where hotel_id = $1 and module = 'reviews'`, [hotel]);
    expect((await call('GET', H('/reviews'), owner)).json().error).toBe('module_disabled');
  });

  it('reads a CSV export', () => {
    const p = parseReviewCsv('﻿Kaynak;Tarih;Puan;Yazar;Yorum;ID\nGoogle;01.12.2026;4;Ali Veli;"Güzel otel; temiz";G-9\nBooking.com;2026-11-20;8,5;;"Çok iyi\nikinci satır";\nX;bad;5;;metin;\nAirbnb;2026-11-01;7;;yorum;\n;2026-11-01;;;;\n');
    expect(p.rows).toEqual([
      { source: 'google', posted_on: '2026-12-01', text: 'Güzel otel; temiz', rating: 4, scale: 5, author: 'Ali Veli', title: null, external_id: 'G-9' },
      { source: 'booking', posted_on: '2026-11-20', text: 'Çok iyi\nikinci satır', rating: 8.5, scale: 10, author: null, title: null, external_id: null }]);
    expect(p.errors.map((e) => e.code)).toEqual(['csv_bad_date', 'csv_bad_rating', 'csv_no_text']);
    expect(parseReviewCsv('a;b\n1;2').errors[0].code).toBe('csv_review_header');
  });
});
