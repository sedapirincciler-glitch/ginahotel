/** Hotel website and embedded booking engine (ADR-019, W-01..W-05). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Db } from '../src/db.js';
import { buildApp } from '../src/api/app.js';
import { addMembership } from '../src/modules/auth/repository.js';
import { slugify } from '../src/modules/website/website.js';
import { bearer, createAndLogIn, tempDb, type TestUser } from './helpers.js';

let db: Db, closeDb: () => Promise<void>, app: FastifyInstance;
let hotel: string, other: string, owner: TestUser, staff: TestUser, otherOwner: TestUser;
const H = (p: string, h = hotel) => `/v1/hotels/${h}${p}`;
const call = (method: 'GET' | 'PUT' | 'POST', url: string, u?: TestUser, payload?: unknown) =>
  app.inject({ method, url, headers: u ? bearer(u.token) : {}, ...(payload === undefined ? {} : { payload: payload as any }) });

beforeAll(async () => {
  ({ db, close: closeDb } = await tempDb('website'));
  const web = mkdtempSync(join(tmpdir(), 'web-'));
  writeFileSync(join(web, 'index.html'), '<!doctype html><title>app</title>');
  app = await buildApp({ db, webDir: web, rateLimit: { general: 10_000, login: 10_000 } });
  hotel = (await db.query(`insert into hotel (name, room_count, reporting_currency) values ('Alaçatı Taş Konak', 3, 'EUR') returning id`)).rows[0].id;
  other = (await db.query(`insert into hotel (name, room_count, reporting_currency) values ('Alaçatı Taş Konak', 3, 'EUR') returning id`)).rows[0].id;
  const admin = (await db.query(`insert into app_user (email, name, is_platform_admin) values ('root@ws.test','Root',true) returning id`)).rows[0].id;
  owner = await createAndLogIn(app, db, { email: 'owner@ws.test', name: 'Owner' });
  staff = await createAndLogIn(app, db, { email: 'desk@ws.test', name: 'Desk' });
  otherOwner = await createAndLogIn(app, db, { email: 'o@other-ws.test', name: 'Other' });
  const uid = async (e: string) => (await db.query('select id from app_user where email = $1', [e])).rows[0].id;
  await addMembership(db, await uid(owner.email), hotel, 'owner', admin);
  await addMembership(db, await uid(staff.email), hotel, 'staff', admin);
  await addMembership(db, await uid(otherOwner.email), other, 'owner', admin);
  await call('PUT', H('/property'), owner, { description: { tr: 'Taş ev.' }, city: 'Alaçatı', wifi_name: 'Net', wifi_password: 'secret-wifi', house_manual: { tr: 'Gizli kılavuz' } });
  await call('POST', H('/room-types'), owner, { code: 'STD', name: 'Standart', adult_capacity: 2 });
});
afterAll(async () => { await app?.close(); await closeDb?.(); });

describe('settings (W-01, W-04)', () => {
  it('a slug from the name, unique across hotels', async () => {
    expect(slugify('Alaçatı Taş Konak')).toBe('alacati-tas-konak');
    expect((await call('GET', H('/website'), staff)).json().slug).toBe('alacati-tas-konak');
    expect((await call('GET', H('/website', other), otherOwner)).json().slug).toBe('alacati-tas-konak-2');
    expect((await call('PUT', H('/website', other), otherOwner, { slug: 'alacati-tas-konak' })).json().error).toBe('slug_taken');
  });
  it('only owners change it; embed sites must be https origins', async () => {
    expect((await call('PUT', H('/website'), staff, { published: true })).statusCode).toBe(403);
    expect((await call('PUT', H('/website'), owner, { allowed_domains: ['http://otelim.com'] })).statusCode).toBe(422);
    expect((await call('PUT', H('/website'), owner, { allowed_domains: ['https://www.otelim.com'], headline: { tr: 'Taş evde huzur' } })).json().allowed_domains).toEqual(['https://www.otelim.com']);
  });
});

describe('public site (W-02, W-03, W-05)', () => {
  it('unpublished and without the website module: only the booking engine data; never the stay-only fields', async () => {
    const r = await call('GET', '/v1/public/sites/alacati-tas-konak');
    expect(r.statusCode).toBe(200);
    const s = r.json();
    expect([s.site_enabled, s.booking_enabled, s.name, s.description]).toEqual([false, true, 'Alaçatı Taş Konak', 'Taş ev.']);
    expect(JSON.stringify(s)).not.toMatch(/secret-wifi|Gizli kılavuz/);
  });
  it('published with the module on: the site is on; with neither the site nor the engine: 404', async () => {
    await call('PUT', H('/modules/website'), owner, { enabled: true });
    await call('PUT', H('/website'), owner, { published: true });
    expect((await call('GET', '/v1/public/sites/alacati-tas-konak')).json()).toMatchObject({ site_enabled: true, headline: 'Taş evde huzur' });
    for (const m of ['self_checkin', 'tasks', 'distribution', 'website']) await call('PUT', H(`/modules/${m}`), owner, { enabled: false });
    expect((await call('GET', '/v1/public/sites/alacati-tas-konak')).statusCode).toBe(404);
    expect((await call('GET', '/v1/public/sites/nope-nope')).statusCode).toBe(404);
  });
});

describe('embedding (W-04)', () => {
  it('embed.js is served; the booking page may be framed only by the listed sites; the app itself never', async () => {
    const js = await call('GET', '/embed.js');
    expect([js.statusCode, js.headers['content-type']]).toEqual([200, 'text/javascript; charset=utf-8']);
    expect(js.body).toContain('/book/');
    const book = await call('GET', '/book/alacati-tas-konak');
    expect(book.headers['content-security-policy']).toContain("frame-ancestors 'self' https://www.otelim.com");
    expect(book.headers['x-frame-options']).toBeUndefined();
    const appPage = await call('GET', '/');
    expect([appPage.headers['x-frame-options'], String(appPage.headers['content-security-policy'])]).toEqual(['DENY', expect.stringContaining("frame-ancestors 'none'")]);
  });
});
