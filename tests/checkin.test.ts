/**
 * Self check-in (ADR-013, rules C-01..C-09) with the fake identity, lock, KBS and messaging providers:
 * link and token, consent, verification outcomes, retries and manual review, the door code, first entry,
 * KBS report, check-out revoking the code, signed webhooks, and hotel isolation.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { tx, type Db } from '../src/db.js';
import { buildApp } from '../src/api/app.js';
import { addMembership } from '../src/modules/auth/repository.js';
import { register } from '../src/integration/registry.js';
import { runDueJobs } from '../src/integration/jobs.js';
import * as ck from '../src/modules/checkin/checkin.js';
import {
  completeFakeIdentity, fakeIdentity, fakeKbs, fakeLock, fakeMessaging, newFakeIdentityState, newFakeKbsState, newFakeLockState,
  newFakeMessagingState, pressFakeLock, type IdentityOutcome,
} from '../src/integration/adapters/fake-checkin.js';
import { bearer, createAndLogIn, tempDb, type TestUser } from './helpers.js';

let db: Db, closeDb: () => Promise<void>, app: FastifyInstance;
let hotel: string, other: string, owner: TestUser, staff: TestUser, otherOwner: TestUser;
let dlx: string, bar: string, identityConn: string, lockConn: string, today: string;
const S = { identity: newFakeIdentityState(), lock: newFakeLockState(), kbs: newFakeKbsState(), msg: newFakeMessagingState() };

const addDays = (d: string, n: number) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const H = (p: string, h = hotel) => `/v1/hotels/${h}${p}`;
const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, u?: TestUser, payload?: unknown) =>
  app.inject({ method, url, headers: u ? bearer(u.token) : {}, ...(payload === undefined ? {} : { payload: payload as any }) });
const q = (sql: string, p: unknown[] = []) => tx(db, [hotel], (c) => c.query(sql, p));

async function reservation(name: string, adults: number, ci = 0, nights = 2) {
  const r = await call('POST', H('/reservations'), staff, { check_in: addDays(today, ci), check_out: addDays(today, ci + nights),
    room_type_id: dlx, rate_plan_id: bar, adults, children: 0, channel: 'phone', guest: { name, phone: '+90 532 111 22 33' } });
  expect(r.statusCode, r.body).toBe(201);
  return r.json().id as string;
}
const tokenOf = (link: string) => link.split('#checkin=')[1];
async function verify(token: string, ordinal: number, outcome: IdentityOutcome, given: string, family: string) {
  expect((await call('POST', `/v1/checkin/${token}/guests/${ordinal}/consent`, undefined, { privacy: true, biometric: true })).statusCode).toBe(200);
  const s = await call('POST', `/v1/checkin/${token}/guests/${ordinal}/verification`, undefined, { locale: 'en' });
  expect(s.statusCode, s.body).toBe(200);
  const w = completeFakeIdentity(S.identity, s.json().session_ref, outcome, { givenName: given, familyName: family });
  return app.inject({ method: 'POST', url: `/v1/identity-connections/${identityConn}/webhook`, headers: w.headers, payload: w.body });
}
const detail = async (id: string) => (await call('GET', H(`/checkins/${id}`), staff)).json();
const checkinOf = async (resId: string) => (await q('select id from checkin where reservation_id = $1', [resId])).rows[0].id as string;

beforeAll(async () => {
  ({ db, close: closeDb } = await tempDb('checkin'));
  const reg = (domain: string, make: () => unknown) => { try { register({ domain, provider: 'fake', name: domain, credentialFields: [], hasSandbox: true, dataLocation: 'abroad' } as any, make); } catch { /* registered */ } };
  reg('identity_verification', () => fakeIdentity(S.identity));
  reg('lock', () => fakeLock(S.lock));
  reg('kbs', () => fakeKbs(S.kbs));
  reg('messaging', () => fakeMessaging(S.msg));
  ck.registerCheckinJobs(db);
  app = await buildApp({ db, rateLimit: { general: 10_000, login: 10_000 } });
  hotel = (await db.query(`insert into hotel (name, room_count, reporting_currency) values ('Taş Konak', 12, 'EUR') returning id`)).rows[0].id;
  other = (await db.query(`insert into hotel (name, room_count, reporting_currency) values ('Other', 2, 'EUR') returning id`)).rows[0].id;
  today = (await db.query(`select (now() at time zone time_zone)::date::text d from hotel where id = $1`, [hotel])).rows[0].d;
  const admin = (await db.query(`insert into app_user (email, name, is_platform_admin) values ('root@ck.test','Root',true) returning id`)).rows[0].id;
  owner = await createAndLogIn(app, db, { email: 'owner@ck.test', name: 'Owner' });
  staff = await createAndLogIn(app, db, { email: 'desk@ck.test', name: 'Desk' });
  otherOwner = await createAndLogIn(app, db, { email: 'owner@other.test', name: 'Other' });
  const uid = async (e: string) => (await db.query('select id from app_user where email = $1', [e])).rows[0].id;
  await addMembership(db, await uid(owner.email), hotel, 'owner', admin);
  await addMembership(db, await uid(staff.email), hotel, 'staff', admin);
  await addMembership(db, await uid(otherOwner.email), other, 'owner', admin);

  dlx = (await call('POST', H('/room-types'), owner, { code: 'DLX', name: 'Deluxe', adult_capacity: 3 })).json().id;
  const rooms: string[] = [];
  for (let i = 1; i <= 12; i++) { const n = String(100 + i); rooms.push((await call('POST', H('/rooms'), owner, { room_type_id: dlx, number: n })).json().id); }
  bar = (await call('POST', H('/rate-plans'), owner, { room_type_id: dlx, code: 'BAR', name: 'Flexible', currency: 'EUR' })).json().id;
  expect((await call('PUT', H(`/rate-plans/${bar}/rates`), owner, { from: addDays(today, -1), to: addDays(today, 10), price: '100' })).statusCode).toBeLessThan(300);
  await tx(db, [hotel], async (c) => {
    const conn = async (d: string) => (await c.query(`insert into integration_connection (hotel_id, domain, provider, name) values ($1,$2,'fake',$2) returning id`, [hotel, d])).rows[0].id;
    identityConn = await conn('identity_verification');
    lockConn = await conn('lock');
    await conn('kbs');
    await conn('messaging');
    for (const [i, roomId] of rooms.entries()) {
      const ref = `lock-${101 + i}`;
      S.lock.devices.set(ref, { deviceRef: ref, kind: 'lock', brand: 'Test', online: true, batteryPercent: 90 } as any);
      await c.query('insert into lock_device (hotel_id, room_id, connection_id, device_ref) values ($1,$2,$3,$4)', [hotel, roomId, lockConn, ref]);
    }
  });
});
afterAll(async () => { await app?.close(); await closeDb?.(); });

describe('link and guest page (C-01, C-02)', () => {
  it('staff send the link by message; only the hash of the token is stored; a new link voids the old one', async () => {
    const res = await reservation('Emma Johnson', 2);
    const r1 = await call('POST', H(`/reservations/${res}/checkin-link`), staff);
    expect(r1.statusCode, r1.body).toBe(201);
    const t1 = tokenOf(r1.json().link);
    expect(t1).toMatch(/^gck_/);
    expect(S.msg.sent.at(-1)?.template).toBe('checkin_link');
    const stored = (await q('select token_hash from checkin where reservation_id = $1', [res])).rows[0].token_hash;
    expect(stored).not.toContain(t1);
    expect((await call('GET', `/v1/checkin/${t1}`)).statusCode).toBe(200);
    const t2 = tokenOf((await call('POST', H(`/reservations/${res}/checkin-link`), staff)).json().link);
    expect((await call('GET', `/v1/checkin/${t1}`)).statusCode).toBe(404);
    const v = (await call('GET', `/v1/checkin/${t2}`)).json();
    expect(v.guests.map((g: any) => g.status)).toEqual(['pending', 'pending']);
    expect(JSON.stringify(v)).not.toMatch(/phone|email|token_hash/);
  });

  it('verification needs both consents (C-03)', async () => {
    const res = await reservation('No Consent', 1);
    const t = tokenOf((await call('POST', H(`/reservations/${res}/checkin-link`), staff)).json().link);
    expect((await call('POST', `/v1/checkin/${t}/guests/1/consent`, undefined, { privacy: true, biometric: false })).json().error).toBe('consent_required');
    expect((await call('POST', `/v1/checkin/${t}/guests/1/verification`, undefined, {})).json().error).toBe('consent_required');
  });
});

describe('verification rules (C-04, C-05)', () => {
  it('everyone verified → approved; the provider deletes the media; identity stored encrypted', async () => {
    // arrival tomorrow: on an arrival day past check-in time the door code goes at once (C-06) and the status is pin_ready, not approved
    const res = await reservation('Can Öztürk', 2, 1);
    const t = tokenOf((await call('POST', H(`/reservations/${res}/checkin-link`), staff)).json().link);
    expect((await verify(t, 1, 'approved', 'Can', 'Öztürk')).statusCode).toBe(200);
    expect((await detail(await checkinOf(res))).status).toBe('verifying');
    await verify(t, 2, 'approved', 'Deniz', 'Öztürk');
    expect((await detail(await checkinOf(res))).status).toBe('approved');
    expect([...S.identity.sessions.values()].every((s) => s.result === undefined || s.mediaDeleted)).toBe(true);
    const enc = (await q(`select identity_encrypted from checkin_guest g join checkin c on c.id = g.checkin_id where c.reservation_id = $1`, [res])).rows;
    expect(enc.every((r) => /^v1:/.test(r.identity_encrypted) && !r.identity_encrypted.includes('Öztürk'))).toBe(true);
  });

  it('low face match: may retry; after 3 attempts → manual review with an alert; the owner decides with a reason', async () => {
    // arrival tomorrow: on an arrival day past check-in time the door code goes at once (C-06) and the status is pin_ready, not approved
    const res = await reservation('Olivia Brown', 1, 1);
    const t = tokenOf((await call('POST', H(`/reservations/${res}/checkin-link`), staff)).json().link);
    await verify(t, 1, 'low_face_match', 'Olivia', 'Brown');
    const id = await checkinOf(res);
    expect((await detail(id)).guests[0].status).toBe('pending');
    await verify(t, 1, 'low_face_match', 'Olivia', 'Brown');
    await verify(t, 1, 'low_face_match', 'Olivia', 'Brown');
    const d = await detail(id);
    expect([d.status, d.guests[0].status]).toEqual(['manual_review', 'manual_review']);
    expect((await call('POST', `/v1/checkin/${t}/guests/1/verification`, undefined, {})).json().error).toBe('too_many_attempts');
    expect((await q(`select count(*)::int n from alert where rule_code = 'CHK-MANUAL-REVIEW' and status = 'open'`)).rows[0].n).toBeGreaterThan(0);
    const url = H(`/checkins/${id}/guests/${d.guests[0].id}/decision`);
    expect((await call('POST', url, staff, { decision: 'approve', reason: '' })).statusCode).toBe(400);
    expect((await call('POST', url, staff, { decision: 'approve', reason: 'Saw the passport on a video call' })).statusCode).toBe(200);
    expect((await detail(id)).status).toBe('approved');
  });

  it('a fake document, a minor or an expired document never pass on their own', async () => {
    for (const [i, outcome] of (['fake_document', 'minor', 'expired_document'] as const).entries()) {
      const res = await reservation(`Guest Case${i}`, 1, 0, 1);
      const t = tokenOf((await call('POST', H(`/reservations/${res}/checkin-link`), staff)).json().link);
      await verify(t, 1, outcome, 'Guest', `Case${i}`);
      expect((await detail(await checkinOf(res))).guests[0].status, outcome).toBe('manual_review');
    }
  });

  it('a webhook with a bad signature is refused; a replayed event is applied once', async () => {
    const res = await reservation('Replay Test', 1, 1);
    const t = tokenOf((await call('POST', H(`/reservations/${res}/checkin-link`), staff)).json().link);
    await call('POST', `/v1/checkin/${t}/guests/1/consent`, undefined, { privacy: true, biometric: true });
    const s = (await call('POST', `/v1/checkin/${t}/guests/1/verification`, undefined, {})).json();
    const w = completeFakeIdentity(S.identity, s.session_ref, 'low_face_match', { givenName: 'Replay', familyName: 'Test' });
    const bad = await app.inject({ method: 'POST', url: `/v1/identity-connections/${identityConn}/webhook`, headers: { ...w.headers, 'x-signature': 'nope' }, payload: w.body });
    expect(bad.statusCode).toBeGreaterThanOrEqual(400);
    for (let i = 0; i < 2; i++) await app.inject({ method: 'POST', url: `/v1/identity-connections/${identityConn}/webhook`, headers: w.headers, payload: w.body });
    const ev = (await q(`select count(*)::int n from checkin_event e join checkin c on c.id = e.checkin_id where c.reservation_id = $1 and e.kind like 'verification_%' and e.kind <> 'verification_started'`, [res])).rows[0].n;
    expect(ev).toBe(1);
  });
});

describe('door code, first entry and KBS (C-06..C-09)', () => {
  it('the code is made for the arrival window; the first opening checks the guest in and reports to KBS; check-out revokes it', async () => {
    const res = await reservation('Lock Test', 1, 0, 1);
    const t = tokenOf((await call('POST', H(`/reservations/${res}/checkin-link`), staff)).json().link);
    await verify(t, 1, 'approved', 'Lock', 'Test');
    const id = await checkinOf(res);
    const p = await call('POST', H(`/checkins/${id}/pin`), staff, {});
    expect(p.statusCode, p.body).toBe(200);
    const d = await detail(id);
    expect(d.status).toBe('pin_ready');
    expect(JSON.stringify(d)).not.toMatch(/"code"\s*:\s*"\d{6}"/); // the panel never shows the code
    const msg = S.msg.sent.at(-1)!;
    expect(msg.template).toBe('door_code');
    const code = /\b(\d{6})\b/.exec(msg.text)![1];
    const entry = [...S.lock.codes.values()].find((c) => c.code === code)!;
    expect(entry.validFrom.getTime()).toBeLessThan(entry.validTo.getTime());
    expect(pressFakeLock(S.lock, entry.deviceRef, code, new Date(entry.validFrom.getTime() - 60_000))).toBeNull(); // before 14:00
    expect(pressFakeLock(S.lock, entry.deviceRef, '000000', new Date(entry.validFrom.getTime() + 60_000))).toBeNull();
    const w = pressFakeLock(S.lock, entry.deviceRef, code, new Date(entry.validFrom.getTime() + 60_000))!;
    expect((await app.inject({ method: 'POST', url: `/v1/lock-connections/${lockConn}/webhook`, headers: w.headers, payload: w.body })).statusCode).toBe(200);
    await runDueJobs(db);
    expect((await detail(id)).status).toBe('in_house');
    expect((await q('select checked_in_at is not null x from reservation where id = $1', [res])).rows[0].x).toBe(true);
    expect(S.kbs.reports.filter((r) => r.kind === 'in' && r.guest.familyName === 'Test')).toHaveLength(1);
    expect((await call('POST', H(`/reservations/${res}/check-out`), staff, { force: true })).statusCode).toBeLessThan(300);
    await runDueJobs(db);
    expect(entry.state).not.toBe('set');
    expect(S.kbs.reports.filter((r) => r.kind === 'out' && r.guest.familyName === 'Test')).toHaveLength(1);
  });

  it('T-06: the code waits while the room is not clean; it goes once the room is clean', async () => {
    await q(`update room set hk_status = 'dirty' where hotel_id = $1`, [hotel]);
    const res = await reservation('Dirty Room', 1, -1, 3); // arrived yesterday: the code is due now
    const t = tokenOf((await call('POST', H(`/reservations/${res}/checkin-link`), staff)).json().link);
    const sent = S.msg.sent.length;
    await verify(t, 1, 'approved', 'Dirty', 'Room');
    const id = await checkinOf(res);
    expect((await detail(id)).status).toBe('approved');
    expect(S.msg.sent.length).toBe(sent);
    expect((await q(`select status from alert where dedupe_key = $1`, [`chk_notready:${id}`])).rows[0].status).toBe('open');
    const roomId = (await q('select room_id from reservation_room where reservation_id = $1', [res])).rows[0].room_id;
    expect((await call('PATCH', H(`/housekeeping/rooms/${roomId}`), staff, { hk_status: 'clean' })).statusCode).toBe(200);
    expect((await detail(id)).status).toBe('pin_ready');
    expect(S.msg.sent.at(-1)?.template).toBe('door_code');
    expect((await q(`select status from alert where dedupe_key = $1`, [`chk_notready:${id}`])).rows[0].status).toBe('closed');
    await q(`update room set hk_status = 'clean' where hotel_id = $1`, [hotel]);
  });

  it('K-34: the code works from the hotel’s check-in time to its check-out time (Tesisim)', async () => {
    await call('PUT', H('/property'), owner, { check_in_from: '15:30', check_out_until: '10:00' });
    const res = await reservation('Times Test', 1, 0, 2);
    const t = tokenOf((await call('POST', H(`/reservations/${res}/checkin-link`), staff)).json().link);
    expect((await call('GET', `/v1/checkin/${t}`)).json().pin_from).toBe('15:30');
    await verify(t, 1, 'approved', 'Times', 'Test');
    await call('POST', H(`/checkins/${await checkinOf(res)}/pin`), staff, {});
    const code = /\b(\d{6})\b/.exec(S.msg.sent.at(-1)!.text)![1];
    const e = [...S.lock.codes.values()].find((c) => c.code === code)!;
    const hm = (d: Date) => d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Istanbul' });
    expect([hm(e.validFrom), hm(e.validTo)]).toEqual(['15:30', '10:00']);
    expect((e.validTo.getTime() - e.validFrom.getTime()) / 3600000).toBe(2 * 24 - 5.5);
    await call('PUT', H('/property'), owner, { check_in_from: '14:00', check_out_until: '11:00' });
  });

  it('no code before everyone is approved', async () => {
    const res = await reservation('Half Done', 2, 0, 1);
    const t = tokenOf((await call('POST', H(`/reservations/${res}/checkin-link`), staff)).json().link);
    await verify(t, 1, 'approved', 'Half', 'Done');
    const r = await call('POST', H(`/checkins/${await checkinOf(res)}/pin`), staff, {});
    expect(r.json().status).toBe('verifying');
    expect(S.msg.sent.at(-1)?.template).not.toBe('door_code');
  });
});

describe('isolation', () => {
  it('another hotel sees none of it; no login → 401; tables are protected by RLS', async () => {
    const list = await call('GET', H(`/checkins?date=${today}`), staff);
    expect(list.statusCode).toBe(200);
    expect(list.json().arrivals.length).toBeGreaterThan(0);
    expect((await call('GET', H(`/checkins?date=${today}`), otherOwner)).statusCode).toBe(404);
    expect((await call('GET', H(`/checkins?date=${today}`))).statusCode).toBe(401);
    const seen = await tx(db, [other], async (c) => (await c.query('select count(*)::int n from checkin')).rows[0].n + (await c.query('select count(*)::int n from checkin_guest')).rows[0].n);
    expect(seen).toBe(0);
  });
});
