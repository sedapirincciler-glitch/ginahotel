/**
 * Self sign-up (ADR-026, S-01..S-07): form → email code → 2FA → owner of a new hotel with a trial, landing in the setup wizard.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../src/db.js';
import { buildApp } from '../src/api/app.js';
import { registerEmailJobs } from '../src/modules/notify/email.js';
import { fakeEmailProvider, newFakeEmailState, type FakeEmailState } from '../src/integration/adapters/fake-email.js';
import { runDueJobs } from '../src/integration/jobs.js';
import { SIGNUP } from '../src/modules/auth/repository.js';
import { bearer, createAndLogIn, setUpMfa, tempDb } from './helpers.js';

const CFG = { provider: 'fake', from: 'GinaHotel <no-reply@ginahotel.test>', appUrl: 'https://app.ginahotel.test' };
let db: Db, closeDb: () => Promise<void>, app: FastifyInstance, noMail: FastifyInstance, mail: FakeEmailState;
const form = (o: Record<string, unknown> = {}) => ({
  name: 'Ayşe Demir', email: 'ayse@zeytin.test', password: 'long-enough-password', hotel_name: 'Zeytin Ev', room_count: 9,
  reporting_currency: 'EUR', locale: 'tr', accept_terms: true, ...o,
});
const signup = (a: FastifyInstance, body: unknown) => a.inject({ method: 'POST', url: '/v1/auth/signup', payload: body as object });
const verify = (a: FastifyInstance, signup_token: string, code: string) => a.inject({ method: 'POST', url: '/v1/auth/signup/verify', payload: { signup_token, code } });
const runNow = async () => { await db.query(`update integration_job set next_attempt_at = now() where status = 'pending'`); return runDueJobs(db); };
const codeFromMail = () => /\b(\d{6})\b/.exec(mail.sent.at(-1)!.text)![1];

beforeAll(async () => {
  ({ db, close: closeDb } = await tempDb('signup'));
  app = await buildApp({ db, email: CFG, rateLimit: { general: 10_000, login: 10_000 } });
  noMail = await buildApp({ db, email: null, rateLimit: { general: 10_000, login: 10_000 } });
  mail = newFakeEmailState();
  registerEmailJobs(fakeEmailProvider(mail), CFG);
});
afterAll(async () => { await app?.close(); await noMail?.close(); await closeDb?.(); });

describe('sign-up with an email code', () => {
  it('S-01: nothing is created before the code; the code goes by email, not in the response', async () => {
    const r = await signup(app, form());
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ status: 'code_sent', email: 'ayse@zeytin.test' });
    expect(r.json().dev_code).toBeUndefined();
    expect((await db.query(`select count(*)::int n from app_user where email = 'ayse@zeytin.test'`)).rows[0].n).toBe(0);
    expect((await db.query(`select count(*)::int n from hotel where name = 'Zeytin Ev'`)).rows[0].n).toBe(0);
    expect(await runNow()).toMatchObject({ done: 1 });
    const m = mail.sent.at(-1)!;
    expect(m.to.email).toBe('ayse@zeytin.test');
    expect(m.subject).toMatch(/^GinaHotel doğrulama kodunuz: \d{6}$/);
    // the code is stored only as a hash, the password only as scrypt
    const row = (await db.query(`select code_hash, password_hash from signup_request where email = 'ayse@zeytin.test'`)).rows[0];
    expect(row.code_hash).not.toContain(codeFromMail());
    expect(row.password_hash).toMatch(/^scrypt\$/);
  });

  it('S-03..S-06: wrong code counts; the right one makes the owner of a new hotel with a trial, 2FA first, then the wizard', async () => {
    const r = await signup(app, form({ email: 'mert@bahce.test', name: 'Mert', hotel_name: 'Bahçe Otel' }));
    await runNow();
    const code = codeFromMail();
    const wrong = await verify(app, r.json().signup_token, code === '000000' ? '111111' : '000000');
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json().error).toBe('invalid_code');
    const ok = await verify(app, r.json().signup_token, code);
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().status).toBe('mfa_setup_required');
    // no full session before 2FA (A-01): the step token is not a login
    expect((await app.inject({ method: 'GET', url: '/v1/me', headers: bearer(ok.json().setup_token) })).statusCode).toBe(401);
    const s = await setUpMfa(app, ok.json().setup_token);
    const me = (await app.inject({ method: 'GET', url: '/v1/me', headers: bearer(s.token) })).json();
    expect(me).toMatchObject({ email: 'mert@bahce.test', name: 'Mert', is_platform_admin: false });
    expect(me.memberships).toEqual([{ hotel_id: expect.any(String), hotel_name: 'Bahçe Otel', role: 'owner' }]);
    const hotelId = me.memberships[0].hotel_id;
    const h = (await db.query(`select room_count, reporting_currency, data_region, trial_ends_at - now() > interval '29 days' trial from hotel where id = $1`, [hotelId])).rows[0];
    expect(h).toEqual({ room_count: 9, reporting_currency: 'EUR', data_region: 'eu', trial: true });
    // the wizard starts from the beginning
    const ob = (await app.inject({ method: 'GET', url: `/v1/hotels/${hotelId}/onboarding`, headers: bearer(s.token) })).json();
    expect(ob.completed_at).toBeNull();
    // the same token cannot be used twice
    expect((await verify(app, r.json().signup_token, code)).json().error).toBe('invalid_token');
    // and the new owner can log in like anyone else
    const l = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: 'mert@bahce.test', password: 'long-enough-password' } });
    expect(l.json().status).toBe('mfa_required');
  });

  it('S-04: after 5 wrong codes the sign-up is closed', async () => {
    const r = await signup(app, form({ email: 'try@x.test' }));
    for (let i = 0; i < SIGNUP.maxCodeAttempts; i++) await verify(app, r.json().signup_token, '000001');
    await runNow();
    const blocked = await verify(app, r.json().signup_token, codeFromMail());
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().error).toBe('too_many_attempts');
  });

  it('S-05: an address that already has an account is told so only after proving the address with the code', async () => {
    await createAndLogIn(app, db, { email: 'known@x.test', name: 'Known' });
    const r = await signup(app, form({ email: 'Known@X.test' }));
    expect(r.statusCode).toBe(200); // the form does not reveal registered addresses (A-03)
    await runNow();
    const v = await verify(app, r.json().signup_token, codeFromMail());
    expect(v.statusCode).toBe(409);
    expect(v.json().error).toBe('conflict');
    expect((await db.query(`select count(*)::int n from hotel where name = 'Zeytin Ev'`)).rows[0].n).toBe(0);
  });

  it('S-02: input is checked; terms must be accepted; too many sign-ups for one address are refused', async () => {
    expect((await signup(app, form({ password: 'short' }))).json().error).toBe('weak_password');
    expect((await signup(app, form({ email: 'not-an-email' }))).json().error).toBe('invalid_request');
    expect((await signup(app, form({ accept_terms: false }))).statusCode).toBe(400);
    expect((await signup(app, form({ room_count: 0 }))).statusCode).toBe(400);
    for (let i = 0; i < SIGNUP.maxPerEmailPerHour; i++) await signup(app, form({ email: 'flood@x.test' }));
    const r = await signup(app, form({ email: 'flood@x.test' }));
    expect(r.statusCode).toBe(429);
  });

  it('S-07: without email the code comes back (development and demo only)', async () => {
    const r = await signup(noMail, form({ email: 'dev@x.test', hotel_name: 'Dev Otel' }));
    expect(r.json().dev_code).toMatch(/^\d{6}$/);
    const ok = await verify(noMail, r.json().signup_token, r.json().dev_code);
    expect(ok.json().status).toBe('mfa_setup_required');
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const closed = await signup(noMail, form({ email: 'prod@x.test' }));
      expect(closed.statusCode).toBe(503);
      expect(closed.json().error).toBe('signup_unavailable');
    } finally { process.env.NODE_ENV = prev; }
  });
});
