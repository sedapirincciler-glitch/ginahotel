/** Guest and team emails (ADR-012, E-05, E-06): booking confirmation, check-in link, consulting request. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../src/db.js';
import { buildApp } from '../src/api/app.js';
import { addMembership } from '../src/modules/auth/repository.js';
import { hold } from '../src/modules/booking/engine.js';
import { guestLocale, render, setEmailOn } from '../src/modules/notify/email.js';
import { bearer, createAndLogIn, tempDb, type TestUser } from './helpers.js';

const CFG = { provider: 'fake', from: 'GinaHotel <no-reply@ginahotel.test>', appUrl: 'https://app.ginahotel.test' };
let db: Db, closeDb: () => Promise<void>, app: FastifyInstance;
let hotel: string, owner: TestUser, std: string, plan: string, today: string;
const addDays = (d: string, n: number) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const H = (p: string) => `/v1/hotels/${hotel}${p}`;
const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => app.inject({ method, url, headers: bearer(owner.token), ...(payload === undefined ? {} : { payload: payload as any }) });
const mails = async (template: string) => (await db.query(`select payload from integration_job where kind = 'email.send' and payload->>'template' = $1 order by id`, [template])).rows.map((r) => r.payload);

beforeAll(async () => {
  process.env.TEAM_EMAIL = 'ekip@ginahotel.test';
  ({ db, close: closeDb } = await tempDb('guestmail'));
  app = await buildApp({ db, email: CFG, rateLimit: { general: 10_000, login: 10_000 } });
  hotel = (await db.query(`insert into hotel (name, room_count, reporting_currency) values ('Taş Konak', 2, 'EUR') returning id`)).rows[0].id;
  today = (await db.query(`select (now() at time zone time_zone)::date::text d from hotel where id = $1`, [hotel])).rows[0].d;
  const admin = (await db.query(`insert into app_user (email, name, is_platform_admin) values ('root@gm.test','Root',true) returning id`)).rows[0].id;
  owner = await createAndLogIn(app, db, { email: 'owner@gm.test', name: 'Seda' });
  await addMembership(db, (await db.query(`select id from app_user where email = 'owner@gm.test'`)).rows[0].id, hotel, 'owner', admin);
  std = (await call('POST', H('/room-types'), { code: 'STD', name: 'Standart', adult_capacity: 2 })).json().id;
  for (const n of ['101', '102']) await call('POST', H('/rooms'), { room_type_id: std, number: n });
  plan = (await call('POST', H('/rate-plans'), { room_type_id: std, code: 'BAR', name: 'Esnek', currency: 'EUR', prepayment_ratio: 0 })).json().id;
  await call('PUT', H(`/rate-plans/${plan}/rates`), { from: today, to: addDays(today, 30), price: '100' });
  await call('PUT', H('/property'), { address: 'Kemalpaşa Cd. 48', city: 'Alaçatı', check_in_from: '15:00' });
});
afterAll(async () => { delete process.env.TEAM_EMAIL; await app?.close(); await closeDb?.(); });

describe('guest language (E-06)', () => {
  it('Turkish for +90 or .tr, else English', () => {
    expect([guestLocale('+90 532 111 22 33'), guestLocale(null, 'a@b.com.tr'), guestLocale('+44 20', 'a@b.com')]).toEqual(['tr', 'tr', 'en']);
  });
});

describe('booking confirmation', () => {
  it('pay-at-hotel booking: a confirmation with dates, times from Tesisim and the address; none without an address', async () => {
    await hold(db, hotel, { checkIn: addDays(today, 5), checkOut: addDays(today, 7), adults: 2, children: 0, roomTypeId: std, ratePlanId: plan,
      guest: { name: 'Ayşe Kaya', email: 'ayse@example.com', phone: '+90 532 000 00 00' }, idempotencyKey: 'mail-test-1' });
    await hold(db, hotel, { checkIn: addDays(today, 5), checkOut: addDays(today, 6), adults: 1, children: 0, roomTypeId: std, ratePlanId: plan,
      guest: { name: 'No Mail' }, idempotencyKey: 'mail-test-2' });
    const m = await mails('booking_confirmation');
    expect(m).toHaveLength(1);
    expect([m[0].locale, m[0].to.email]).toEqual(['tr', 'ayse@example.com']);
    const r = render('booking_confirmation', 'tr', m[0].params);
    expect(r.subject).toContain('Taş Konak');
    expect(r.text).toContain('15:00');
    expect(r.text).toContain('Kemalpaşa Cd. 48');
    expect(r.text).toContain('Ödeme otelde');
    expect(r.text).toContain('resepsiyon yok'); // self check-in is on for new hotels
    expect(render('booking_confirmation', 'en', m[0].params).text).toContain('Your booking at Taş Konak is confirmed');
  });
});

describe('check-in link and consulting', () => {
  it('the check-in link goes by email too, stored encrypted; a guest without a phone still gets it by email', async () => {
    const r = await call('POST', H('/reservations'), { check_in: addDays(today, 10), check_out: addDays(today, 11), room_type_id: std, rate_plan_id: plan, adults: 1, children: 0,
      channel: 'phone', guest: { name: 'Mail Only', email: 'mail.only@example.com' } });
    const link = (await call('POST', H(`/reservations/${r.json().id}/checkin-link`))).json().link as string;
    const m = await mails('checkin_link');
    expect(m).toHaveLength(1);
    expect(JSON.stringify(m[0])).not.toContain(link.split('#checkin=')[1]);
    expect(m[0].secret).toMatch(/^v1:/);
  });

  it('a consulting request reaches TEAM_EMAIL; off when email is off', async () => {
    expect((await call('POST', H('/consulting-requests'), { topic: 'budget', phone: '+90 555 000 00 00' })).statusCode).toBe(201);
    const m = await mails('consulting_request');
    expect([m.length, m[0].to.email]).toEqual([1, 'ekip@ginahotel.test']);
    expect(render('consulting_request', 'tr', m[0].params).text).toContain('Seda');
    setEmailOn(null);
    await call('POST', H('/consulting-requests'), { topic: 'revenue' });
    expect(await mails('consulting_request')).toHaveLength(1);
    setEmailOn(CFG);
  });
});
