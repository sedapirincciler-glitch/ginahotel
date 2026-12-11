/**
 * Outgoing email (ADR-012, rules E-01..E-04): configuration, invitation by email, encrypted link in the job,
 * templates in both languages, retries and the alert when sending finally fails.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../src/db.js';
import { buildApp } from '../src/api/app.js';
import { addMembership } from '../src/modules/auth/repository.js';
import { emailConfig, emailProvider, registerEmailJobs, render, TEMPLATES } from '../src/modules/notify/email.js';
import { fakeEmailProvider, newFakeEmailState, type FakeEmailState } from '../src/integration/adapters/fake-email.js';
import { IntegrationError } from '../src/integration/errors.js';
import { runDueJobs } from '../src/integration/jobs.js';
import { acceptInviteAndLogIn, bearer, createAndLogIn, tempDb, type TestUser } from './helpers.js';

const CFG = { provider: 'fake', from: 'GinaHotel <no-reply@ginahotel.test>', appUrl: 'https://app.ginahotel.test' };
let db: Db, closeDb: () => Promise<void>, app: FastifyInstance, mail: FakeEmailState;
let hotel: string, owner: TestUser;

const invite = (email: string, name = 'New Person') =>
  app.inject({ method: 'POST', url: `/v1/hotels/${hotel}/members`, headers: bearer(owner.token), payload: { email, name, role: 'staff' } });
const jobs = async () => (await db.query(`select status, payload::text, attempts, last_error_class from integration_job where kind = 'email.send' order by id`)).rows;
const runNow = async () => { await db.query(`update integration_job set next_attempt_at = now() where status = 'pending'`); return runDueJobs(db); };

beforeAll(async () => {
  ({ db, close: closeDb } = await tempDb('email'));
  app = await buildApp({ db, email: CFG, rateLimit: { general: 10_000, login: 10_000 } });
  mail = newFakeEmailState();
  registerEmailJobs(fakeEmailProvider(mail), CFG);
  hotel = (await db.query(`insert into hotel (name, room_count, reporting_currency) values ('Taş Konak', 8, 'EUR') returning id`)).rows[0].id;
  owner = await createAndLogIn(app, db, { email: 'owner@mail.test', name: 'Seda' });
  const admin = (await db.query(`insert into app_user (email, name, is_platform_admin) values ('root@mail.test','Root',true) returning id`)).rows[0].id;
  await addMembership(db, (await db.query(`select id from app_user where email = 'owner@mail.test'`)).rows[0].id, hotel, 'owner', admin);
});
afterAll(async () => { await app?.close(); await closeDb?.(); });

describe('configuration (E-01)', () => {
  it('off without EMAIL_PROVIDER; FROM and APP_URL required with it; https in production; fake refused in production', async () => {
    expect(emailConfig({})).toBeNull();
    expect(() => emailConfig({ EMAIL_PROVIDER: 'fake' })).toThrow(/EMAIL_FROM and APP_URL/);
    expect(emailConfig({ EMAIL_PROVIDER: 'fake', EMAIL_FROM: 'a@b.test', APP_URL: 'https://app.x.test/' })).toEqual({ provider: 'fake', from: 'a@b.test', appUrl: 'https://app.x.test' });
    expect(() => emailConfig({ EMAIL_PROVIDER: 'fake', EMAIL_FROM: 'a@b.test', APP_URL: 'http://app.x.test', NODE_ENV: 'production' })).toThrow(/https/);
    await expect(emailProvider(CFG, { NODE_ENV: 'production' })).rejects.toThrow(/not allowed in production/);
    await expect(emailProvider({ ...CFG, provider: 'postmark' }, {})).rejects.toThrow(/supported: resend/);
    await expect(emailProvider({ ...CFG, provider: 'resend' }, {})).rejects.toThrow(/RESEND_API_KEY/);
    expect((await emailProvider({ ...CFG, provider: 'resend' }, { RESEND_API_KEY: 're_test' })).provider).toBe('resend');
  });
});

describe('invitation by email', () => {
  it('the link is not in the response; it is emailed and works once', async () => {
    const r = await invite('new@mail.test', 'Ayşe');
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ invite_token: null, email_queued: true });
    expect(await runNow()).toMatchObject({ done: 1 });
    const m = mail.sent.at(-1)!;
    expect(m.to).toEqual({ email: 'new@mail.test', name: 'Ayşe' });
    expect(m.from).toBe(CFG.from);
    expect(m.subject).toBe('Taş Konak ekibine davet edildiniz'); // the inviter's language (tr)
    const link = /https:\/\/app\.ginahotel\.test\/#invite=(ghi_[A-Za-z0-9_-]+)/.exec(m.text);
    expect(link).not.toBeNull();
    expect(m.html).toContain(link![0]);
    const staff = await acceptInviteAndLogIn(app, link![1], 'new@mail.test');
    expect(staff.token).toBeTruthy();
  });

  it('the link is stored encrypted in the job, never in plain text (E-02)', async () => {
    const all = await jobs();
    const token = /#invite=(ghi_[A-Za-z0-9_-]+)/.exec(mail.sent.at(-1)!.text)![1];
    expect(all.length).toBe(1);
    expect(all[0].payload).not.toContain(token);
    expect(all[0].payload).not.toContain('#invite=');
    expect(JSON.parse(all[0].payload).secret).toMatch(/^v1:/);
  });

  it('an existing user with a password is just added: no email', async () => {
    await createAndLogIn(app, db, { email: 'known@mail.test', name: 'Known' });
    const r = await invite('known@mail.test', 'Known');
    expect(r.json()).toMatchObject({ invite_token: null, email_queued: false });
    expect((await jobs()).length).toBe(1);
  });

  it('a transient error is retried; a permanent one fails and opens an alert for the hotel', async () => {
    mail.failNext = new IntegrationError('transient', 'timeout');
    await invite('retry@mail.test');
    expect(await runNow()).toMatchObject({ retry: 1 });
    expect(await runNow()).toMatchObject({ done: 1 });
    expect(mail.sent.at(-1)!.to.email).toBe('retry@mail.test');

    mail.failNext = new IntegrationError('permanent', 'address rejected');
    await invite('bad@mail.test');
    expect(await runNow()).toMatchObject({ failed: 1 });
    const a = await db.query(`select rule_code, priority from alert where hotel_id = $1 and rule_code = 'INT-JOB-FAILED'`, [hotel]);
    expect(a.rows).toEqual([{ rule_code: 'INT-JOB-FAILED', priority: 'high' }]);
  });
});

describe('templates (E-03)', () => {
  it('every template exists in both languages and escapes HTML', () => {
    for (const [name, langs] of Object.entries(TEMPLATES)) expect(Object.keys(langs).sort(), name).toEqual(['en', 'tr']);
    const r = render('invitation', 'en', { name: '<b>X</b>', inviter: 'Seda', hotel: 'A & B', hours: '72', link: 'https://app.x.test/#invite=ghi_1' });
    expect(r.subject).toBe('You have been invited to the A & B team');
    expect(r.html).toContain('&lt;b&gt;X&lt;/b&gt;');
    expect(r.html).not.toContain('<b>X</b>');
    expect(r.text).toContain('valid for 72 hours');
  });
});

describe('Resend adapter', () => {
  const msg = { to: { email: 'a@b.test', name: 'Ayşe <x>' }, from: CFG.from, subject: 'S', text: 'T', html: '<p>T</p>', idempotencyKey: 'gina-job-7', tag: 'invitation' };
  const fakeFetch = (status: number, body: unknown, headers: Record<string, string> = {}) => {
    const calls: { url: string; init: RequestInit }[] = [];
    const f = (async (url: string, init: RequestInit) => { calls.push({ url, init }); return new Response(JSON.stringify(body), { status, headers }); }) as unknown as typeof fetch;
    return { f, calls };
  };

  it('sends the documented request and returns the message id', async () => {
    const { resendEmailProvider } = await import('../src/integration/adapters/resend-email.js');
    const { f, calls } = fakeFetch(200, { id: 'msg_1' });
    expect(await resendEmailProvider({ apiKey: 're_secret', fetch: f }).send(msg)).toEqual({ providerMessageId: 'msg_1' });
    expect(calls[0].url).toBe('https://api.resend.com/emails');
    const h = calls[0].init.headers as Record<string, string>;
    expect(h.authorization).toBe('Bearer re_secret');
    expect(h['idempotency-key']).toBe('gina-job-7');
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      from: CFG.from, to: ['Ayşe x <a@b.test>'], subject: 'S', text: 'T', html: '<p>T</p>', tags: [{ name: 'category', value: 'invitation' }],
    });
  });

  it('maps errors to the shared classes and never puts the key in the message', async () => {
    const { resendEmailProvider } = await import('../src/integration/adapters/resend-email.js');
    const cases: [number, string, string, number | undefined, Record<string, string>?][] = [
      [429, 'rate_limit_exceeded', 'rate_limited', 2, { 'retry-after': '2' }],
      [429, 'daily_quota_exceeded', 'rate_limited', 3600],
      [403, 'email_above_quota', 'rate_limited', 3600],
      [409, 'concurrent_idempotent_requests', 'transient', undefined],
      [503, 'service_unavailable', 'transient', undefined],
      [401, 'missing_api_key', 'auth', undefined],
      [403, 'validation_error', 'auth', undefined],
      [422, 'missing_required_field', 'permanent', undefined],
      [409, 'invalid_idempotent_request', 'permanent', undefined],
    ];
    for (const [status, name, kind, after, headers] of cases) {
      const { f } = fakeFetch(status, { statusCode: status, name, message: 'x' }, headers);
      const e = await resendEmailProvider({ apiKey: 're_secret', fetch: f }).send(msg).catch((x) => x);
      expect([status, name, e.kind, e.retryAfterSec]).toEqual([status, name, kind, after]);
      expect(e.message).not.toContain('re_secret');
    }
    const down = (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
    expect((await resendEmailProvider({ apiKey: 'k', fetch: down }).send(msg).catch((x) => x)).kind).toBe('transient');
  });
});
