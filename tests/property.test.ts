/** Property profile "Tesisim" (ADR-016, P-01..P-05). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { tx, type Db } from '../src/db.js';
import { buildApp } from '../src/api/app.js';
import { addMembership } from '../src/modules/auth/repository.js';
import { guestInfo } from '../src/modules/property/property.js';
import { bearer, createAndLogIn, tempDb, type TestUser } from './helpers.js';

let db: Db, closeDb: () => Promise<void>, app: FastifyInstance;
let hotel: string, owner: TestUser, staff: TestUser, other: TestUser, dlx: string;
const H = (p: string) => `/v1/hotels/${hotel}${p}`;
const call = (method: 'GET' | 'PUT' | 'POST', url: string, u?: TestUser, payload?: unknown) =>
  app.inject({ method, url, headers: u ? bearer(u.token) : {}, ...(payload === undefined ? {} : { payload: payload as any }) });

beforeAll(async () => {
  ({ db, close: closeDb } = await tempDb('property'));
  app = await buildApp({ db, rateLimit: { general: 10_000, login: 10_000 } });
  hotel = (await db.query(`insert into hotel (name, room_count, reporting_currency) values ('Taş Ev', 3, 'EUR') returning id`)).rows[0].id;
  const otherHotel = (await db.query(`insert into hotel (name, room_count, reporting_currency) values ('Other', 3, 'EUR') returning id`)).rows[0].id;
  const admin = (await db.query(`insert into app_user (email, name, is_platform_admin) values ('root@pr.test','Root',true) returning id`)).rows[0].id;
  owner = await createAndLogIn(app, db, { email: 'owner@pr.test', name: 'Owner' });
  staff = await createAndLogIn(app, db, { email: 'desk@pr.test', name: 'Desk' });
  other = await createAndLogIn(app, db, { email: 'o@other-pr.test', name: 'Other' });
  const uid = async (e: string) => (await db.query('select id from app_user where email = $1', [e])).rows[0].id;
  await addMembership(db, await uid(owner.email), hotel, 'owner', admin);
  await addMembership(db, await uid(staff.email), hotel, 'staff', admin);
  await addMembership(db, await uid(other.email), otherHotel, 'owner', admin);
  dlx = (await call('POST', H('/room-types'), owner, { code: 'DLX', name: 'Deluxe', adult_capacity: 2 })).json().id;
});
afterAll(async () => { await app?.close(); await closeDb?.(); });

describe('Tesisim', () => {
  it('starts empty with defaults and a list of what is missing (P-05)', async () => {
    const r = (await call('GET', H('/property'), staff)).json();
    expect([r.profile.check_in_from, r.profile.check_out_until, r.profile.wifi_password]).toEqual(['14:00', '11:00', null]);
    expect(r.missing).toContain('address');
    expect(r.score).toBeLessThan(30);
    expect((await call('GET', H('/property'), other)).statusCode).toBe(404);
  });

  it('only owners and consultants change it; only the fields sent change; amenities from the list (P-03)', async () => {
    expect((await call('PUT', H('/property'), staff, { city: 'Alaçatı' })).statusCode).toBe(403);
    expect((await call('PUT', H('/property'), owner, { amenities: ['wifi', 'jacuzzi'] })).statusCode).toBe(422);
    expect((await call('PUT', H('/property'), owner, { latitude: 38.2 })).statusCode).toBe(422);
    const r = await call('PUT', H('/property'), owner, { address: 'Kemalpaşa Cd. 10', city: 'Alaçatı', amenities: ['wifi', 'pool', 'breakfast'],
      breakfast_from: '08:30', breakfast_until: '11:00', wifi_name: 'TasEv', wifi_password: 'deniz2026', house_manual: { tr: 'Klima kumandası komodinde.' } });
    expect(r.statusCode, r.body).toBe(200);
    const again = (await call('PUT', H('/property'), owner, { description: { tr: 'Taş ev, bahçeli.' } })).json();
    expect([again.profile.city, again.profile.wifi_password, again.profile.description.tr, again.profile.updated_by_name]).toEqual(['Alaçatı', 'deniz2026', 'Taş ev, bahçeli.', 'Owner']);
    expect(again.missing).not.toContain('address');
  });

  it('the Wi-Fi password is stored encrypted (P-04)', async () => {
    const raw = (await db.query('select wifi_password_encrypted from property_profile where hotel_id = $1', [hotel])).rows[0].wifi_password_encrypted;
    expect(raw).toMatch(/^v1:/);
    expect(raw).not.toContain('deniz2026');
  });

  it('room type features; unknown room amenity refused', async () => {
    expect((await call('PUT', H(`/property/room-types/${dlx}`), owner, { amenities: ['jacuzzi'] })).statusCode).toBe(422);
    const r = (await call('PUT', H(`/property/room-types/${dlx}`), owner, { size_m2: 28, beds: '1 çift kişilik', amenities: ['air_conditioning', 'safe'], view: 'Bahçe' })).json();
    expect(r.room_types[0]).toMatchObject({ code: 'DLX', size_m2: 28, beds: '1 çift kişilik', amenities: ['air_conditioning', 'safe'] });
    expect(r.missing).not.toContain('room_types');
  });

  it('a guest sees Wi-Fi and the house manual only during the stay; a missing language falls back (P-02, P-04)', async () => {
    const before = await tx(db, [hotel], (c) => guestInfo(c, hotel, 'en', false));
    expect(before).not.toHaveProperty('wifi');
    expect(before!.breakfast).toBe('08:30–11:00');
    const during = await tx(db, [hotel], (c) => guestInfo(c, hotel, 'en', true));
    expect(during!.wifi).toEqual({ name: 'TasEv', password: 'deniz2026' });
    expect(during!.house_manual).toBe('Klima kumandası komodinde.');
  });
});
