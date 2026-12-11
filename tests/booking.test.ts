/**
 * Own booking engine + folio, end to end through the API with the fake payment provider (ADR-008).
 * A real payment adapter (iyzico) must pass the same payment scenarios.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { tx, type Db } from '../src/db.js';
import { buildApp } from '../src/api/app.js';
import { register } from '../src/integration/registry.js';
import { completeFakePayment, fakePaymentProvider, fakePaymentWebhook, newFakePaymentState } from '../src/integration/adapters/fake-payment.js';
import { expireHolds, registerPaymentJobs } from '../src/modules/booking/engine.js';
import { runDueJobs } from '../src/integration/jobs.js';
import { addMembership } from '../src/modules/auth/repository.js';
import { bearer, createAndLogIn, tempDb, type TestUser } from './helpers.js';

let db: Db, closeDb: () => Promise<void>, app: FastifyInstance;
let hotel: string, otherHotel: string, dlx: string, nr: string, flex: string, pah: string, payConn: string;
let staff: TestUser, otherStaff: TestUser;
const pay = newFakePaymentState();
register({ domain: 'payment', provider: 'fake', name: 'Fake Pay', credentialFields: [], hasSandbox: true, dataLocation: 'TR' }, () => fakePaymentProvider(pay));

const q = (sql: string, p: unknown[] = []) => tx(db, [hotel], (c) => c.query(sql, p));
const available = async (day: string) => (await q('select available_rooms($1, $2) n', [dlx, day])).rows[0].n as number;
let seq = 0;
const holdBody = (over: Record<string, unknown> = {}) => ({
  check_in: '2027-07-10', check_out: '2027-07-12', adults: 2, room_type_id: dlx, rate_plan_id: flex,
  guest: { name: 'Ayşe Yılmaz', email: 'ayse@example.com' }, idempotency_key: `key-${++seq}-abcdef`, ...over,
});
const post = (url: string, payload: unknown, headers: Record<string, string> = {}) => app.inject({ method: 'POST', url, payload: payload as any, headers });
const holdRoom = (over: Record<string, unknown> = {}) => post(`/v1/booking/hotels/${hotel}/holds`, holdBody(over));
const webhook = (w: { body: Buffer; headers: Record<string, string> }) =>
  app.inject({ method: 'POST', url: `/v1/payment-connections/${payConn}/webhook`, payload: w.body, headers: { ...w.headers, 'content-type': 'application/json' } });
const folio = (res: string, u = staff) => app.inject({ method: 'GET', url: `/v1/hotels/${hotel}/reservations/${res}/folio`, headers: bearer(u.token) });

beforeAll(async () => {
  ({ db, close: closeDb } = await tempDb('booking'));
  registerPaymentJobs(db);
  app = await buildApp({ db, rateLimit: { general: 10_000, login: 10_000, booking: 10_000 } });
  hotel = (await db.query(`insert into hotel (name, room_count, reporting_currency, vat_rate, accommodation_tax_rate) values ('Booking Test', 2, 'EUR', 0.10, 0.02) returning id`)).rows[0].id;
  otherHotel = (await db.query(`insert into hotel (name, room_count, reporting_currency) values ('Other', 5, 'EUR') returning id`)).rows[0].id;
  await tx(db, [hotel], async (c) => {
    dlx = (await c.query(`insert into room_type (hotel_id, code, name, adult_capacity, child_capacity) values ($1,'DLX','Deluxe',2,1) returning id`, [hotel])).rows[0].id;
    for (const no of ['101', '102']) await c.query(`insert into room (hotel_id, room_type_id, number) values ($1,$2,$3)`, [hotel, dlx, no]);
    const plan = async (code: string, ratio: number, refundable: boolean) => (await c.query(
      `insert into rate_plan (hotel_id, room_type_id, code, name, currency, prepayment_ratio, refundable) values ($1,$2,$3,$3,'EUR',$4,$5) returning id`,
      [hotel, dlx, code, ratio, refundable])).rows[0].id;
    nr = await plan('NR', 1, false); flex = await plan('FLEX', 0.3, true); pah = await plan('PAH', 0, true);
    for (const p of [nr, flex, pah]) {
      await c.query(`insert into daily_rate (hotel_id, rate_plan_id, day, price) select $1, $2, d::date, 100 from generate_series('2027-07-01'::date, '2027-07-31'::date, '1 day') d`, [hotel, p]);
    }
    payConn = (await c.query(`insert into integration_connection (hotel_id, domain, provider, name) values ($1,'payment','fake','Fake Pay') returning id`, [hotel])).rows[0].id;
  });
  const admin = (await db.query(`insert into app_user (email, name, is_platform_admin) values ('root@gina.test','Root',true) returning id`)).rows[0].id;
  staff = await createAndLogIn(app, db, { email: 'desk@hotel.test', name: 'Desk' });
  otherStaff = await createAndLogIn(app, db, { email: 'desk@other.test', name: 'Other Desk' });
  const id = async (email: string) => (await db.query('select id from app_user where email = $1', [email])).rows[0].id;
  await addMembership(db, await id(staff.email), hotel, 'staff', admin);
  await addMembership(db, await id(otherStaff.email), otherHotel, 'staff', admin);
});
afterAll(async () => { await app?.close(); await closeDb?.(); });

describe('quote', () => {
  it('prices are computed on the server: net 100 + VAT 10% + accommodation tax 2% = 112 per night', async () => {
    const r = await post(`/v1/booking/hotels/${hotel}/quote`, { check_in: '2027-07-10', check_out: '2027-07-12', adults: 2 });
    expect(r.statusCode).toBe(200);
    const flexOffer = r.json().offers.find((o: any) => o.ratePlanId === flex);
    expect(flexOffer).toMatchObject({ total: '224.00', taxIncluded: true, available: 2, prepaymentAmount: '67.20' });
    expect(flexOffer.nights).toEqual([{ day: '2027-07-10', net: '100.00', gross: '112.00' }, { day: '2027-07-11', net: '100.00', gross: '112.00' }]);
    expect(r.json().offers).toHaveLength(3);
  });

  it('restrictions: stop-sell, closed to arrival, minimum stay, capacity, missing price', async () => {
    await q(`update daily_rate set stop_sell = true where rate_plan_id = $1 and day = '2027-07-20'`, [nr]);
    await q(`update daily_rate set closed_to_arrival = true where rate_plan_id = $1 and day = '2027-07-20'`, [flex]);
    await q(`update daily_rate set min_stay = 3 where rate_plan_id = $1 and day = '2027-07-20'`, [pah]);
    const r = await post(`/v1/booking/hotels/${hotel}/quote`, { check_in: '2027-07-20', check_out: '2027-07-22', adults: 2 });
    expect(r.json().offers).toEqual([]);
    const r3 = await post(`/v1/booking/hotels/${hotel}/quote`, { check_in: '2027-07-20', check_out: '2027-07-23', adults: 2 });
    expect(r3.json().offers.map((o: any) => o.ratePlanId)).toEqual([pah]);
    const big = await post(`/v1/booking/hotels/${hotel}/quote`, { check_in: '2027-07-10', check_out: '2027-07-12', adults: 3 });
    expect(big.json().offers).toEqual([]);
    const noPrice = await post(`/v1/booking/hotels/${hotel}/quote`, { check_in: '2027-07-30', check_out: '2027-08-02', adults: 1 });
    expect(noPrice.json().offers).toEqual([]);
  });

  it('bad dates → invalid_request; an external-PMS hotel → booking_disabled', async () => {
    const bad = await post(`/v1/booking/hotels/${hotel}/quote`, { check_in: '2027-07-12', check_out: '2027-07-10', adults: 2 });
    expect(bad.json()).toMatchObject({ error: 'invalid_request' });
    await db.query(`update hotel set booking_source = 'external_pms' where id = $1`, [otherHotel]);
    const ext = await post(`/v1/booking/hotels/${otherHotel}/quote`, { check_in: '2027-07-10', check_out: '2027-07-12', adults: 2 });
    expect(ext.json()).toMatchObject({ error: 'booking_disabled' });
    const past = await post(`/v1/booking/hotels/${hotel}/quote`, { check_in: '2020-01-01', check_out: '2020-01-02', adults: 1 });
    expect(past.json()).toMatchObject({ error: 'invalid_request' }); // B-12
  });
});

describe('hold → payment → confirmation', () => {
  let resId: string, token: string, providerId: string;

  it('a hold takes the room for 15 minutes and writes the nights to the folio', async () => {
    const h = await holdRoom({ total: '1.00' }); // a price sent by the browser is dropped; the server computes it (B-01)
    expect(h.statusCode).toBe(201);
    expect(h.json()).toMatchObject({ status: 'hold', total: '224.00', prepayment_amount: '67.20', payment_status: 'unknown' });
    resId = h.json().id; token = h.json().guest_token;
    expect(token).toMatch(/^ght_/);
    expect(await available('2027-07-10')).toBe(1);
    const f = await folio(resId);
    expect(f.json()).toMatchObject({ charges: '224.00', payments: '0.00', balance: '224.00', status: 'open' });
    expect(f.json().lines[0]).toMatchObject({ kind: 'charge', amount: 112, net_amount: 100, service_date: '2027-07-10' });
    // ADR-007: system lines carry a text code + parameters for the screens
    expect(f.json().lines[0]).toMatchObject({ text_code: 'accommodation', text_params: { night: '2027-07-10' } });
    // night revenue does not count while it is only a hold
    expect((await q('select bool_or(counts) c from night_revenue nr join reservation_room rr on rr.id = nr.reservation_room_id where rr.reservation_id = $1', [resId])).rows[0].c).toBe(false);
  });

  it('the same idempotency key returns the same hold (no second room, no token again)', async () => {
    const key = (await q('select idempotency_key from reservation where id = $1', [resId])).rows[0].idempotency_key;
    const again = await holdRoom({ idempotency_key: key });
    expect(again.statusCode).toBe(200);
    expect(again.json().id).toBe(resId);
    expect(again.json().guest_token).toBeUndefined();
    expect(await available('2027-07-10')).toBe(1);
  });

  it('the guest sees the reservation only with their token', async () => {
    expect((await app.inject({ method: 'GET', url: `/v1/booking/reservations/${resId}`, headers: { 'x-guest-token': 'ght_wrong' } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/v1/booking/reservations/${resId}` })).statusCode).toBe(404);
    const ok = await app.inject({ method: 'GET', url: `/v1/booking/reservations/${resId}`, headers: { 'x-guest-token': token } });
    expect(ok.json()).toMatchObject({ id: resId, status: 'hold' });
    expect(ok.json().guest_token).toBeUndefined();
  });

  it('payment start: checkout URL for the prepayment; asked again → the same URL', async () => {
    const p = await post(`/v1/booking/reservations/${resId}/payment`, { return_url: 'https://hotel.test/thanks' }, { 'x-guest-token': token });
    expect(p.statusCode).toBe(200);
    expect(p.json()).toMatchObject({ amount: '67.20', currency: 'EUR' });
    expect(p.json().checkout_url).toMatch(/^https:\/\/pay\.fake\.test\//);
    const again = await post(`/v1/booking/reservations/${resId}/payment`, { return_url: 'https://hotel.test/thanks' }, { 'x-guest-token': token });
    expect(again.json().checkout_url).toBe(p.json().checkout_url);
    providerId = (await q('select provider_payment_id from payment where reservation_id = $1', [resId])).rows[0].provider_payment_id;
    expect(pay.payments.get(providerId)?.reference).toBe(`res:${resId}:prepayment:1`);
  });

  it('an unsigned or forged webhook is refused and changes nothing', async () => {
    const w = fakePaymentWebhook([{ externalEventId: 'forged', providerPaymentId: providerId, reference: 'x', type: 'captured' }]);
    const r = await webhook({ body: w.body, headers: { 'x-signature': '00'.repeat(32) } });
    expect(r.statusCode).toBe(401);
    expect((await q('select status from reservation where id = $1', [resId])).rows[0].status).toBe('hold');
  });

  it('a signed "captured" whose re-read from the provider says otherwise is not believed', async () => {
    // signed by the provider key, but the provider itself still says pending (e.g. a replayed or forged event)
    const w = fakePaymentWebhook([{ externalEventId: 'early', providerPaymentId: providerId, reference: `res:${resId}:prepayment:1`, type: 'captured' }]);
    expect((await webhook(w)).statusCode).toBe(200);
    expect((await q('select status from reservation where id = $1', [resId])).rows[0].status).toBe('hold');
  });

  it('captured: reservation confirmed, deposit paid, payment on the folio, night revenue counts', async () => {
    const w = completeFakePayment(pay, providerId, 'captured');
    const r = await webhook(w);
    expect(r.json()).toEqual({ applied: 1 });
    const res = (await q('select status, payment_status, hold_expires_at, payment_ref from reservation where id = $1', [resId])).rows[0];
    expect(res).toMatchObject({ status: 'confirmed', payment_status: 'deposit_paid', hold_expires_at: null, payment_ref: providerId });
    const f = (await folio(resId)).json();
    expect(f).toMatchObject({ charges: '224.00', payments: '67.20', balance: '156.80' });
    expect(f.lines.at(-1)).toMatchObject({ kind: 'payment', method: 'online', amount: -67.2, text_code: 'online_payment', text_params: { purpose: 'prepayment' } });
    expect((await q('select bool_and(counts) c from night_revenue nr join reservation_room rr on rr.id = nr.reservation_room_id where rr.reservation_id = $1', [resId])).rows[0].c).toBe(true);
    expect(await available('2027-07-10')).toBe(1);

    // the provider sends the same event again → nothing posted twice
    expect((await webhook(w)).json()).toEqual({ applied: 0 });
    expect((await folio(resId)).json().payments).toBe('67.20');
  });

  it('a non-refundable plan takes the full amount → paid', async () => {
    const h = (await holdRoom({ rate_plan_id: nr, check_in: '2027-07-14', check_out: '2027-07-15' })).json();
    const p = await post(`/v1/booking/reservations/${h.id}/payment`, { return_url: 'https://hotel.test/thanks' }, { 'x-guest-token': h.guest_token });
    expect(p.json().amount).toBe('112.00');
    const pid = (await q('select provider_payment_id, purpose from payment where reservation_id = $1', [h.id])).rows[0];
    expect(pid.purpose).toBe('full');
    await webhook(completeFakePayment(pay, pid.provider_payment_id, 'captured'));
    expect((await q('select payment_status from reservation where id = $1', [h.id])).rows[0].payment_status).toBe('paid');
    expect((await folio(h.id)).json().balance).toBe('0.00');
  });

  it('a failed payment does not confirm; the room stays on hold until it expires', async () => {
    const h = (await holdRoom({ check_in: '2027-07-16', check_out: '2027-07-17' })).json();
    await post(`/v1/booking/reservations/${h.id}/payment`, { return_url: 'https://hotel.test/thanks' }, { 'x-guest-token': h.guest_token });
    const pid = (await q('select provider_payment_id from payment where reservation_id = $1', [h.id])).rows[0].provider_payment_id;
    await webhook(completeFakePayment(pay, pid, 'failed'));
    expect((await q('select status from reservation where id = $1', [h.id])).rows[0].status).toBe('hold');
    expect((await q('select status from payment where reservation_id = $1', [h.id])).rows[0].status).toBe('failed');
    expect((await folio(h.id)).json().payments).toBe('0.00');
  });
});

describe('no overbooking in our own engine', () => {
  it('5 guests try to hold the last 2 rooms at the same moment → exactly 2 succeed', async () => {
    const rs = await Promise.all([1, 2, 3, 4, 5].map(() => holdRoom({ check_in: '2027-07-25', check_out: '2027-07-27' })));
    const codes = rs.map((r) => r.statusCode).sort();
    expect(codes).toEqual([201, 201, 409, 409, 409]);
    expect(rs.find((r) => r.statusCode === 409)!.json().error).toBe('not_available');
    expect(await available('2027-07-25')).toBe(0);
  });

  it('expired holds free the room; payment start after expiry → hold_expired', async () => {
    const h = (await holdRoom({ check_in: '2027-07-05', check_out: '2027-07-06' })).json();
    await post(`/v1/booking/reservations/${h.id}/payment`, { return_url: 'https://hotel.test/thanks' }, { 'x-guest-token': h.guest_token });
    await q(`update reservation set hold_expires_at = now() - interval '1 minute' where id = $1`, [h.id]);
    expect(await available('2027-07-05')).toBe(2); // an expired hold no longer counts, even before the sweep
    expect(await expireHolds(db)).toBeGreaterThanOrEqual(1);
    expect((await q('select status from reservation where id = $1', [h.id])).rows[0].status).toBe('expired');
    expect((await q('select status from payment where reservation_id = $1', [h.id])).rows[0].status).toBe('expired');
    const p = await post(`/v1/booking/reservations/${h.id}/payment`, { return_url: 'https://hotel.test/thanks' }, { 'x-guest-token': h.guest_token });
    expect(p.json().error).toBe('invalid_state');
    // B-10: the unsold nights are reversed; the guest owes nothing
    expect((await folio(h.id)).json()).toMatchObject({ charges: '0.00', balance: '0.00' });
  });

  it('payment arrives after the hold expired and the room was sold → not confirmed, alert + refund job', async () => {
    const h = (await holdRoom({ check_in: '2027-07-07', check_out: '2027-07-08' })).json();
    await post(`/v1/booking/reservations/${h.id}/payment`, { return_url: 'https://hotel.test/thanks' }, { 'x-guest-token': h.guest_token });
    const pid = (await q('select id, provider_payment_id from payment where reservation_id = $1', [h.id])).rows[0];
    await q(`update reservation set hold_expires_at = now() - interval '1 minute' where id = $1`, [h.id]);
    await holdRoom({ rate_plan_id: pah, check_in: '2027-07-07', check_out: '2027-07-08' });
    await holdRoom({ rate_plan_id: pah, check_in: '2027-07-07', check_out: '2027-07-08' });
    expect(await available('2027-07-07')).toBe(0);
    await webhook(completeFakePayment(pay, pid.provider_payment_id, 'captured'));
    expect((await q('select status from reservation where id = $1', [h.id])).rows[0].status).not.toBe('confirmed');
    expect((await q(`select rule_code from alert where dedupe_key = $1`, [`paid_no_room:${pid.id}`])).rows[0].rule_code).toBe('BKG-PAID-NO-ROOM');
    expect((await db.query(`select kind from integration_job where idempotency_key = $1`, [`refund:${pid.id}`])).rows[0].kind).toBe('payment.refund');
    // the money it did receive is on the folio, so the refund is visible to the desk
    expect((await folio(h.id)).json().payments).toBe('33.60'); // 30% of 112

    // B-10 + B-11: the worker expires the hold and refunds the payment → the folio is square, nothing owed either way
    await expireHolds(db);
    expect((await runDueJobs(db)).done).toBeGreaterThanOrEqual(1);
    expect((await q('select status from payment where id = $1', [pid.id])).rows[0].status).toBe('refunded');
    expect((await q('select status, payment_status from reservation where id = $1', [h.id])).rows[0]).toEqual({ status: 'expired', payment_status: 'refunded' });
    expect((await folio(h.id)).json()).toMatchObject({ charges: '0.00', payments: '33.60', refunds: '33.60', balance: '0.00' });
    expect(pay.payments.get(pid.provider_payment_id)?.status).toBe('refunded');
  });

  it('pay-at-hotel plan: confirmed at once, nothing online', async () => {
    const h = await holdRoom({ rate_plan_id: pah, check_in: '2027-07-18', check_out: '2027-07-19' });
    expect(h.json()).toMatchObject({ status: 'confirmed', payment_status: 'hotel_to_collect', prepayment_amount: '0.00' });
    const p = await post(`/v1/booking/reservations/${h.json().id}/payment`, { return_url: 'https://hotel.test/thanks' }, { 'x-guest-token': h.json().guest_token });
    expect(p.json().error).toBe('invalid_state');
  });
});

describe('folio (staff)', () => {
  let resId: string;
  const line = (payload: unknown, u = staff) => post(`/v1/hotels/${hotel}/reservations/${resId}/folio/lines`, payload, bearer(u.token));

  beforeAll(async () => {
    resId = (await holdRoom({ rate_plan_id: pah, check_in: '2027-07-28', check_out: '2027-07-29' })).json().id;
  });

  it('extra charge and POS payment; the same POS receipt twice is one line', async () => {
    expect((await line({ kind: 'charge', description: 'Minibar', amount: '18.00', vat_rate: 0.2 })).statusCode).toBe(201);
    const pos = { kind: 'payment', description: 'POS', amount: '100.00', method: 'pos', idempotency_key: 'pos-receipt-0001' };
    await line(pos);
    const again = await line(pos);
    expect(again.json().folio).toMatchObject({ charges: '130.00', payments: '100.00', balance: '30.00' });
    expect((await line({ kind: 'payment', description: 'x', amount: '5.00' })).statusCode).toBe(422); // a payment needs a method
    expect((await line({ kind: 'charge', description: 'x', amount: '-5' })).statusCode).toBe(400);
  });

  it('a line is never deleted: reversal line, only once; closes only at zero', async () => {
    const f = (await folio(resId)).json();
    const minibar = f.lines.find((l: any) => l.description === 'Minibar').id;
    const rev = await post(`/v1/hotels/${hotel}/reservations/${resId}/folio/lines/${minibar}/reverse`, { reason: 'Guest did not use it' }, bearer(staff.token));
    expect(rev.statusCode).toBe(201);
    expect(rev.json().folio).toMatchObject({ charges: '112.00', balance: '12.00' });
    expect(rev.json().folio.lines).toHaveLength(4);
    expect(rev.json().folio.lines.at(-1)).toMatchObject({ text_code: 'reversal', text_params: { reason: 'Guest did not use it', of: { code: null, description: 'Minibar' } } });
    const twice = await post(`/v1/hotels/${hotel}/reservations/${resId}/folio/lines/${minibar}/reverse`, { reason: 'again' }, bearer(staff.token));
    expect(twice.json().error).toBe('already_reversed');

    const close = () => post(`/v1/hotels/${hotel}/reservations/${resId}/folio/close`, {}, bearer(staff.token));
    expect((await close()).json().error).toBe('balance_not_zero');
    await line({ kind: 'payment', description: 'Cash', amount: '12.00', method: 'cash' });
    const closed = await close();
    expect(closed.json()).toMatchObject({ status: 'closed', balance: '0.00' });
    expect((await line({ kind: 'charge', description: 'Late', amount: '1.00' })).json().error).toBe('folio_closed');
  });

  it('another hotel\'s staff cannot see or write the folio; no login → 401', async () => {
    expect((await folio(resId, otherStaff)).statusCode).toBe(404);
    expect((await line({ kind: 'charge', description: 'x', amount: '1.00' }, otherStaff)).statusCode).toBe(404);
    const viaOwnHotel = await app.inject({ method: 'GET', url: `/v1/hotels/${otherHotel}/reservations/${resId}/folio`, headers: bearer(otherStaff.token) });
    expect(viaOwnHotel.statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/v1/hotels/${hotel}/reservations/${resId}/folio` })).statusCode).toBe(401);
  });
});
