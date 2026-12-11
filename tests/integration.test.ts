/**
 * Shared integration layer (ADR-003): encryption, registry, connections + health, job queue.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { decrypt, encrypt, mask } from '../src/integration/encryption.js';
import { catalog, get, register } from '../src/integration/registry.js';
import { BROKEN_THRESHOLD, call, createConnection, credentials, credentialsSummary, getConnection, health } from '../src/integration/connections.js';
import { backoff, enqueue, registerHandler, requeue, runDueJobs } from '../src/integration/jobs.js';
import { IntegrationError } from '../src/integration/errors.js';
import { tempDb } from './helpers.js';

let db: Db, closeDb: () => Promise<void>;
let hotel: string;

beforeAll(async () => {
  ({ db, close: closeDb } = await tempDb('integration'));
  hotel = (await db.query(`insert into hotel (name, room_count, reporting_currency) values ('Integration Test', 10, 'EUR') returning id`)).rows[0].id;
  register({ domain: 'payment', provider: 'testpay', name: 'Test Pay', credentialFields: ['apiKey', 'secretKey'], hasSandbox: true, dataLocation: 'TR' }, () => ({ name: 'testpay' }));
});
afterAll(async () => { await closeDb?.(); });

describe('encryption', () => {
  it('encrypt → decrypt; the ciphertext does not contain the key; different every time', () => {
    const k = { apiKey: 'sk_live_1234567890abcdef', secretKey: 'secret-value' };
    const e1 = encrypt(k), e2 = encrypt(k);
    expect(e1).not.toBe(e2);
    expect(e1).not.toContain('sk_live');
    expect(e1.startsWith('v1:')).toBe(true);
    expect(decrypt(e1)).toEqual(k);
  });
  it('a tampered ciphertext is refused (integrity)', () => {
    const s = encrypt({ a: 'b' }).split(':');
    s[3] = Buffer.from('tampered').toString('base64');
    expect(() => decrypt(s.join(':'))).toThrow();
  });
  it('mask', () => expect(mask('sk_live_1234567890abcdef')).toBe('sk_l…cdef'));
});

describe('registry', () => {
  it('HotelRunner cannot be registered in any domain', () => {
    expect(() => register({ domain: 'pms', provider: 'HotelRunner', name: 'x', credentialFields: [], hasSandbox: false, dataLocation: 'TR' }, () => ({}))).toThrow(/No HotelRunner integration/);
  });
  it('creates an adapter by domain + provider and lists it in the catalog', () => {
    expect(get<{ name: string }>('payment', 'TestPay').name).toBe('testpay');
    expect(catalog().some((p) => p.provider === 'testpay' && p.domain === 'payment')).toBe(true);
    expect(() => get('payment', 'none')).toThrow(/No adapter registered/);
  });
});

describe('connections and health', () => {
  let id: string;
  it('no connection with missing credentials', async () => {
    await expect(createConnection(db, { hotelId: hotel, domain: 'payment', provider: 'testpay', name: 'iyzico test', credentials: { apiKey: 'x' } })).rejects.toThrow(/secretKey/);
  });
  it('credentials are stored encrypted; only a masked summary is shown', async () => {
    id = await createConnection(db, { hotelId: hotel, domain: 'payment', provider: 'TestPay', name: 'iyzico test', sandbox: true, credentials: { apiKey: 'sandbox-key-123456', secretKey: 'sandbox-secret-987654' } });
    const raw = (await db.query('select credentials_encrypted from integration_connection where id = $1', [id])).rows[0].credentials_encrypted;
    expect(raw).not.toContain('sandbox-key');
    expect(await credentials(db, id)).toEqual({ apiKey: 'sandbox-key-123456', secretKey: 'sandbox-secret-987654' });
    expect(await credentialsSummary(db, id)).toEqual({ apiKey: 'sand…3456', secretKey: 'sand…7654' });
    expect((await getConnection(db, id)).provider).toBe('testpay');
  });
  it('call log: duration and result are recorded, no payload', async () => {
    expect(await call(db, { id, hotel_id: hotel, domain: 'payment' }, 'createCheckout', async () => 'done')).toBe('done');
    const row = (await db.query('select * from integration_call_log where connection_id = $1', [id])).rows[0];
    expect(row).toMatchObject({ operation: 'createCheckout', success: true, error_class: null });
    expect(Object.keys(row)).not.toContain('payload');
  });
  it(`${BROKEN_THRESHOLD} consecutive transient errors → connection "broken" + alert; a successful call repairs it`, async () => {
    for (let i = 0; i < BROKEN_THRESHOLD; i++)
      await expect(call(db, { id, hotel_id: hotel, domain: 'payment' }, 'getPayment', async () => { throw new Error('ECONNRESET'); })).rejects.toThrow();
    let c = (await db.query('select status, consecutive_errors from integration_connection where id = $1', [id])).rows[0];
    expect(c).toEqual({ status: 'broken', consecutive_errors: BROKEN_THRESHOLD });
    expect((await db.query(`select count(*)::int n from alert where rule_code = 'INT-BROKEN'`)).rows[0].n).toBe(1);
    await call(db, { id, hotel_id: hotel, domain: 'payment' }, 'getPayment', async () => 1);
    c = (await db.query('select status, consecutive_errors from integration_connection where id = $1', [id])).rows[0];
    expect(c).toEqual({ status: 'active', consecutive_errors: 0 });
  });
  it('an auth error makes it "broken" at once', async () => {
    await expect(call(db, { id, hotel_id: hotel, domain: 'payment' }, 'x', async () => { throw new IntegrationError('auth', 'invalid key'); })).rejects.toThrow();
    expect((await db.query('select status from integration_connection where id = $1', [id])).rows[0].status).toBe('broken');
  });
  it('health summary per hotel', async () => {
    const h = await health(db, hotel);
    expect(h.find((x) => x.id === id)).toMatchObject({ domain: 'payment', status: 'broken', sandbox: true });
  });
});

describe('job queue', () => {
  const ran: string[] = [];
  beforeAll(() => {
    registerHandler('test.ok', async (job) => { ran.push(job.payload.name); });
    registerHandler('test.transient', async () => { throw new IntegrationError('transient', 'timeout'); });
    registerHandler('test.permanent', async () => { throw new IntegrationError('permanent', 'invalid data'); });
    registerHandler('test.slow', async () => { await new Promise((r) => setTimeout(r, 150)); ran.push('slow'); });
  });

  it('a second job with the same idempotency key is not added', async () => {
    expect(await enqueue(db, { kind: 'test.ok', idempotencyKey: 't:1', hotelId: hotel, payload: { name: 'one' } })).not.toBeNull();
    expect(await enqueue(db, { kind: 'test.ok', idempotencyKey: 't:1', hotelId: hotel, payload: { name: 'two' } })).toBeNull();
    expect(await runDueJobs(db)).toMatchObject({ done: 1 });
    expect(ran).toEqual(['one']);
  });

  it('transient error: retries after waiting, fails at the limit + alert', async () => {
    await enqueue(db, { kind: 'test.transient', idempotencyKey: 't:2', hotelId: hotel, maxAttempts: 2 });
    expect(await runDueJobs(db)).toMatchObject({ retry: 1 });
    let r = (await db.query(`select status, attempts, last_error_class, next_attempt_at > now() as later from integration_job where idempotency_key = 't:2'`)).rows[0];
    expect(r).toEqual({ status: 'pending', attempts: 1, last_error_class: 'transient', later: true });
    await db.query(`update integration_job set next_attempt_at = now() where idempotency_key = 't:2'`);
    expect(await runDueJobs(db)).toMatchObject({ failed: 1 });
    r = (await db.query(`select status, attempts from integration_job where idempotency_key = 't:2'`)).rows[0];
    expect(r).toEqual({ status: 'failed', attempts: 2 });
    expect((await db.query(`select count(*)::int n from alert where rule_code = 'INT-JOB-FAILED'`)).rows[0].n).toBe(1);
  });

  it('a permanent error is not retried; it can be re-queued by hand', async () => {
    const id = (await enqueue(db, { kind: 'test.permanent', idempotencyKey: 't:3', hotelId: hotel }))!;
    expect(await runDueJobs(db)).toMatchObject({ failed: 1, retry: 0 });
    await requeue(db, id);
    expect((await db.query('select status, attempts from integration_job where id = $1', [id])).rows[0]).toEqual({ status: 'pending', attempts: 0 });
    await db.query(`update integration_job set status = 'cancelled' where id = $1`, [id]);
  });

  it('a job with no handler fails (never silently lost)', async () => {
    await enqueue(db, { kind: 'test.unknown', idempotencyKey: 't:4', hotelId: hotel });
    expect(await runDueJobs(db)).toMatchObject({ failed: 1 });
    expect((await db.query(`select last_error_class from integration_job where idempotency_key = 't:4'`)).rows[0].last_error_class).toBe('not_supported');
  });

  it('with two workers at once, a job runs only once', async () => {
    ran.length = 0;
    for (let i = 0; i < 6; i++) await enqueue(db, { kind: 'test.slow', idempotencyKey: `t:slow:${i}`, hotelId: hotel });
    const [a, b] = await Promise.all([runDueJobs(db, 3), runDueJobs(db, 3)]);
    expect(a.done + b.done).toBe(6);
    expect(ran.length).toBe(6);
    expect((await db.query(`select count(*)::int n from integration_job where kind = 'test.slow' and attempts = 1 and status = 'done'`)).rows[0].n).toBe(6);
  });

  it('backoff: grows exponentially, never exceeds the cap, rate_limited uses the provider\'s time', () => {
    const fixed = () => 0.5;
    expect(backoff(1, undefined, fixed)).toBe(30);
    expect(backoff(3, undefined, fixed)).toBe(120);
    expect(backoff(20, undefined, fixed)).toBe(3600);
    expect(backoff(1, new IntegrationError('rate_limited', 'slow down', 42))).toBe(42);
  });
});
