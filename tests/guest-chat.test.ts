/** Guest chat (ADR-024, GC-01..GC-07). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createHash } from 'node:crypto';
import { tx, type Db } from '../src/db.js';
import { buildApp } from '../src/api/app.js';
import { addMembership } from '../src/modules/auth/repository.js';
import { writeReservation } from '../src/modules/pms/reservations.js';
import { register } from '../src/integration/registry.js';
import { fakeGuestAssistant } from '../src/integration/adapters/fake-guest-assistant.js';
import { purgeOldChats } from '../src/modules/guestchat/chat.js';
import { bearer, createAndLogIn, tempDb, type TestUser } from './helpers.js';

let db: Db, closeDb: () => Promise<void>, app: FastifyInstance;
let hotel: string, res: string, owner: TestUser, staff: TestUser, today: string;
const TOKEN = 'gck_' + 'C'.repeat(30);
const addDays = (d: string, n: number) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const H = (p: string) => `/v1/hotels/${hotel}${p}`;
const call = (method: 'GET' | 'PUT' | 'POST', url: string, u?: TestUser, payload?: unknown) =>
  app.inject({ method, url, headers: u ? bearer(u.token) : {}, ...(payload === undefined ? {} : { payload: payload as any }) });
const say = async (text: string, locale: 'tr' | 'en' = 'tr') => (await call('POST', `/v1/checkin/${TOKEN}/chat`, undefined, { text, locale })).json();
const last = (r: any) => r.messages[r.messages.length - 1];

beforeAll(async () => {
  ({ db, close: closeDb } = await tempDb('guestchat'));
  app = await buildApp({ db, rateLimit: { general: 10_000, login: 10_000 } });
  try { register({ domain: 'llm', provider: 'fake', name: 'Deneme asistan', credentialFields: [], hasSandbox: true, dataLocation: 'abroad' }, () => fakeGuestAssistant()); } catch { /* registered */ }
  hotel = (await db.query(`insert into hotel (name, room_count, reporting_currency) values ('Sohbet Otel', 2, 'EUR') returning id`)).rows[0].id;
  today = (await db.query(`select (now() at time zone time_zone)::date::text d from hotel where id = $1`, [hotel])).rows[0].d;
  let dlx = '';
  await tx(db, [hotel], async (c) => {
    dlx = (await c.query(`insert into room_type (hotel_id, code, name, adult_capacity) values ($1,'DLX','Deluxe',2) returning id`, [hotel])).rows[0].id;
    for (const n of ['101', '102']) await c.query(`insert into room (hotel_id, room_type_id, number) values ($1,$2,$3)`, [hotel, dlx, n]);
  });
  res = (await tx(db, [hotel], (c) => writeReservation(c, { hotelId: hotel, source: 'manual', channel: 'direct', status: 'confirmed', currency: 'EUR', taxIncluded: false, total: '200',
    checkIn: today, checkOut: addDays(today, 2), guest: { name: 'Ayla Demir' }, rooms: [{ roomTypeId: dlx, adults: 2, children: 0 }] }))).id;
  await db.query(`insert into checkin (hotel_id, reservation_id, status, token_hash) values ($1,$2,'link_sent',$3)`, [hotel, res, createHash('sha256').update(TOKEN).digest('hex')]);
  for (const m of ['self_checkin', 'guest_chat']) await db.query(`insert into hotel_module (hotel_id, module) values ($1,$2) on conflict do nothing`, [hotel, m]);
  owner = await createAndLogIn(app, db, { email: 'owner@chat.test', name: 'Owner Kaya' });
  staff = await createAndLogIn(app, db, { email: 'desk@chat.test', name: 'Deniz Desk' });
  const admin = (await db.query(`insert into app_user (email, name, is_platform_admin) values ('root@chat.test','Root',true) returning id`)).rows[0].id;
  const id = async (e: string) => (await db.query('select id from app_user where email = $1', [e])).rows[0].id;
  await addMembership(db, await id(owner.email), hotel, 'owner', admin);
  await addMembership(db, await id(staff.email), hotel, 'staff', admin);
  await call('PUT', H('/property'), owner, { address: 'Kemalpaşa Cd. 10', city: 'Alaçatı', amenities: ['wifi', 'pool', 'breakfast'], breakfast_from: '08:30', breakfast_until: '11:00',
    wifi_name: 'TasEv', wifi_password: 'deniz2026', house_manual: { tr: 'Klima kumandası komodinde.' } });
});
afterAll(async () => { await app?.close(); await closeDb?.(); });

describe('guest chat', () => {
  it('with no assistant connected every message goes to the team (GC-06)', async () => {
    const r = await say('Kahvaltı kaçta?');
    expect(r.status).toBe('staff');
    expect(last(r)).toMatchObject({ sender: 'assistant', text: expect.stringContaining('ekibimize') });
    expect((await db.query(`select rule_code from alert where hotel_id = $1 and status = 'open'`, [hotel])).rows.map((x) => x.rule_code)).toContain('CHT-HANDOFF');
    const list = (await call('GET', H('/conversations'), staff)).json();
    expect(list.conversations[0]).toMatchObject({ status: 'staff', unread: 1, guest_name: 'Ayla Demir' });
    expect(list.settings).toEqual({ assistant: true, provider: null });
  });

  it('staff reply; then hand back to the assistant (GC-04)', async () => {
    const cv = (await call('GET', H('/conversations'), staff)).json().conversations[0].id;
    const r = (await call('POST', H(`/conversations/${cv}/messages`), staff, { text: 'Günaydın! Kahvaltı 08:30–11:00 arası.' })).json();
    expect(r.status).toBe('staff');
    expect((await db.query(`select count(*)::int n from alert where hotel_id = $1 and rule_code = 'CHT-HANDOFF' and status = 'open'`, [hotel])).rows[0].n).toBe(0);
    const g = await say('Teşekkürler');                       // the team owns it: no assistant answer
    expect(last(g)).toMatchObject({ sender: 'guest' });
    expect(g.messages.find((m: any) => m.sender === 'staff').staff_name).toBe('Deniz');
    await db.query(`insert into integration_connection (hotel_id, domain, provider, name) values ($1, 'llm', 'fake', 'Deneme asistan')`, [hotel]);
    expect((await call('POST', H(`/conversations/${cv}/hand-back`), staff)).json().status).toBe('assistant');
  });

  it('answers only from the hotel’s facts; the Wi-Fi password only after the door code (GC-01, GC-03)', async () => {
    let r = await say('Kahvaltı saat kaçta?');
    expect(last(r)).toMatchObject({ sender: 'assistant', text: 'Kahvaltı her gün 08:30–11:00 arasında.' });
    r = await say('Wifi şifresi nedir?');
    expect(last(r).text).toContain('kapı kodunuzla');
    expect(last(r).text).not.toContain('deniz2026');
    await db.query(`update checkin set pin_sent_at = now() where reservation_id = $1`, [res]);
    r = await say('Wifi şifresi nedir?');
    expect(last(r).text).toBe('Wi-Fi ağı: TasEv, şifre: deniz2026.');
    r = await say('Is there a pool?', 'en');
    expect(last(r).text).toBe('There is a pool.');
    const stored = (await db.query(`select used from chat_message where hotel_id = $1 and sender = 'assistant' order by id desc limit 1`, [hotel])).rows[0].used;
    expect(stored).toEqual(['pool']);
    r = await say('Yakında iyi bir balık restoranı var mı?');   // not in the facts → the team
    expect(r.status).toBe('staff');
  });

  it('requests and problems become tasks (GC-02)', async () => {
    const cv = (await call('GET', H('/conversations'), staff)).json().conversations[0].id;
    await call('POST', H(`/conversations/${cv}/hand-back`), staff);
    let r = await say('İki havlu daha getirebilir misiniz?');
    expect(last(r).text).toContain('Talebinizi');
    r = await say('Klima çalışmıyor');
    expect(last(r).text).toContain('Üzgünüz');
    const tasks = (await db.query(`select kind, note, source, priority from task where hotel_id = $1 order by created_at`, [hotel])).rows;
    expect(tasks).toEqual([
      { kind: 'guest_request', note: 'İki havlu daha getirebilir misiniz?', source: 'guest', priority: 'high' },
      { kind: 'maintenance', note: 'Klima çalışmıyor', source: 'guest', priority: 'high' }]);
    const thread = (await call('GET', H(`/conversations/${cv}`), staff)).json();
    expect(thread.messages.filter((m: any) => m.task_id).length).toBe(2);
  });

  it('limits, permissions, the hotel switch and the link', async () => {
    expect((await call('PUT', H('/chat-settings'), staff, { assistant: false })).statusCode).toBe(403);
    expect((await call('PUT', H('/chat-settings'), owner, { assistant: false })).json()).toEqual({ assistant: false, provider: 'Deneme asistan' });
    const cv = (await call('GET', H('/conversations'), staff)).json().conversations[0].id;
    await call('POST', H(`/conversations/${cv}/hand-back`), staff);
    expect((await say('Kahvaltı kaçta?')).status).toBe('staff');          // the hotel turned the assistant off
    await call('PUT', H('/chat-settings'), owner, { assistant: true });
    expect((await call('POST', `/v1/checkin/gck_${'D'.repeat(30)}/chat`, undefined, { text: 'merhaba' })).statusCode).toBe(404);
    expect((await call('POST', `/v1/checkin/${TOKEN}/chat`, undefined, { text: '' })).statusCode).toBe(400);
    await db.query(`insert into chat_message (hotel_id, conversation_id, sender, text) select $1, $2, 'guest', 'x' from generate_series(1, 30)`, [hotel, cv]);
    expect((await call('POST', `/v1/checkin/${TOKEN}/chat`, undefined, { text: 'merhaba' })).json().error).toBe('chat_rate_limited');
    await db.query(`delete from hotel_module where hotel_id = $1 and module = 'guest_chat'`, [hotel]);
    expect((await call('GET', `/v1/checkin/${TOKEN}/chat`)).statusCode).toBe(404);            // module off: the guest route does not exist
    expect((await call('GET', H('/conversations'), staff)).json().error).toBe('module_disabled');
    await db.query(`insert into hotel_module (hotel_id, module) values ($1, 'guest_chat')`, [hotel]);
  });

  it('messages are deleted 90 days after check-out (GC-07)', async () => {
    expect(await purgeOldChats(db)).toBe(0);
    await db.query(`update reservation set check_in = check_in - 100, check_out = check_out - 100 where id = $1`, [res]);
    expect(await purgeOldChats(db)).toBe(1);
    expect((await db.query(`select count(*)::int n from chat_message where hotel_id = $1`, [hotel])).rows[0].n).toBe(0);
  });
});
