/**
 * Our own booking engine (ADR-002 "self booking", ADR-008): quote → 15-minute hold → payment → confirmation.
 *
 *  B-01 The price is always computed on the server, from daily rates; a price sent by the browser is never used.
 *  B-02 No overbooking in our own engine: room types are locked, availability is checked inside the same transaction,
 *       and the hold reduces availability (and is pushed to channels) at once.
 *  B-03 A hold lasts 15 minutes. An expired hold frees the room; a late payment confirms only if a room is still free,
 *       otherwise it opens an alert and a refund job.
 *  B-04 A retried request with the same idempotency key returns the same hold.
 *  B-05 Payment results count only from a signature-verified webhook AND a re-read from the provider (architecture İ5).
 *       The browser's return from the payment page proves nothing.
 *  B-06 Prepayment = rate plan prepayment ratio × total. Ratio 0: confirmed at once, paid at the hotel.
 *  B-07 Card data never touches us; money goes to the hotel's own merchant account (connection per hotel).
 *  B-08 The guest sees their reservation only with the guest token returned at hold time (hash stored).
 *  B-09 Only for hotels on our PMS (booking_source gina_pms).
 *  B-10 An expired hold's night charges are reversed on its folio (an unsold stay owes nothing).
 *  B-12 No arrival in the past (hotel time zone).
 *  B-11 A payment that cannot be honoured is refunded by a job; if the provider cannot refund, the desk gets an alert to refund by hand.
 */
import { queueBookingConfirmation } from '../notify/guest-mail.js';
import { Decimal } from 'decimal.js';
import { tx, type Db, type Tx } from '../../db.js';
import { call, credentials } from '../../integration/connections.js';
import { enqueue, registerHandler } from '../../integration/jobs.js';
import { IntegrationError } from '../../integration/errors.js';
import { get as getProvider } from '../../integration/registry.js';
import type { PaymentEvent, PaymentProvider, PaymentResult } from '../../integration/contracts/payment.js';
import type { AdapterContext } from '../channel/types.js';
import { lockRoomTypes, markAvailabilityDirty, negativeAvailability, nights, openAlert, writeReservation } from '../pms/reservations.js';
import { ensureFolio, postLine, reverseAccommodation } from '../folio/folio.js';
import { randomToken, sha256 } from '../auth/crypto.js';

export const HOLD_MINUTES = 15;

export class BookingError extends Error {
  constructor(public code: 'invalid_request' | 'not_available' | 'not_found' | 'hold_expired' | 'invalid_state' | 'payment_not_configured' | 'booking_disabled', message: string) { super(message); }
}

export interface StayRequest { checkIn: string; checkOut: string; adults: number; children: number }

export interface Offer {
  roomTypeId: string; roomTypeName: string;
  ratePlanId: string; ratePlanName: string;
  available: number;
  currency: string;
  nights: { day: string; net: string; gross: string }[];
  total: string;
  taxIncluded: boolean;
  refundable: boolean;
  prepaymentRatio: number;
  prepaymentAmount: string;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function validate(s: StayRequest) {
  if (!DATE.test(s.checkIn) || !DATE.test(s.checkOut) || s.checkOut <= s.checkIn) throw new BookingError('invalid_request', 'check_out must be after check_in (YYYY-MM-DD)');
  const n = nights(s.checkIn, s.checkOut).length;
  if (n > 30) throw new BookingError('invalid_request', 'At most 30 nights can be booked online');
  if (!(s.adults >= 1) || !(s.children >= 0)) throw new BookingError('invalid_request', 'At least one adult');
}

/** Gross = net × (1 + VAT + accommodation tax), same formula as night revenue. Rates missing → net, taxIncluded false. */
function gross(net: Decimal, vat: number | null, acc: number | null) {
  return vat != null && acc != null ? net.mul(new Decimal(1).add(vat).add(acc)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP) : net;
}

async function offersIn(c: Tx, hotelId: string, s: StayRequest, only?: { roomTypeId: string; ratePlanId: string }): Promise<Offer[]> {
  validate(s);
  const days = nights(s.checkIn, s.checkOut);
  const hotel = (await c.query('select vat_rate, accommodation_tax_rate, booking_source, (now() at time zone time_zone)::date::text as today from hotel where id = $1', [hotelId])).rows[0];
  if (!hotel) throw new BookingError('not_found', 'Hotel not found');
  if (s.checkIn < hotel.today) throw new BookingError('invalid_request', 'The arrival date is in the past'); // B-12
  // B-09: with an external PMS their system owns inventory; our engine cannot sell without write access (ADR-003, open question)
  if (hotel.booking_source !== 'gina_pms') throw new BookingError('booking_disabled', 'Online booking is not enabled for this hotel');
  const plans = (await c.query(
    `select rt.id as room_type_id, rt.name as room_type_name, rt.adult_capacity, rt.child_capacity,
            rp.id as rate_plan_id, rp.name as rate_plan_name, rp.currency, rp.refundable, rp.prepayment_ratio
     from rate_plan rp join room_type rt on rt.id = rp.room_type_id
     where rp.hotel_id = $1 and rp.active and rt.active and ($2::uuid is null or (rt.id = $2 and rp.id = $3))
     order by rt.code, rp.code`, [hotelId, only?.roomTypeId ?? null, only?.ratePlanId ?? null])).rows;
  const offers: Offer[] = [];
  for (const p of plans) {
    if (s.adults > p.adult_capacity || s.children > p.child_capacity) continue;
    const rates = (await c.query(
      `select day::text, price, min_stay, max_stay, closed_to_arrival, closed_to_departure, stop_sell
       from daily_rate where rate_plan_id = $1 and day >= $2 and day <= $3 order by day`, [p.rate_plan_id, s.checkIn, s.checkOut])).rows;
    const byDay = new Map(rates.map((r) => [r.day, r]));
    const stay = days.map((d) => byDay.get(d));
    if (stay.some((r) => !r || r.price == null || r.stop_sell)) continue;   // no price or stop-sell on a night
    const arrival = stay[0]!;
    if (arrival.closed_to_arrival) continue;
    if (byDay.get(s.checkOut)?.closed_to_departure) continue;
    if ((arrival.min_stay && days.length < arrival.min_stay) || (arrival.max_stay && days.length > arrival.max_stay)) continue;
    const available = (await c.query('select min(available_rooms($1, d::date))::int n from unnest($2::date[]) d', [p.room_type_id, days])).rows[0].n;
    if (available < 1) continue;
    const ns = stay.map((r) => { const net = new Decimal(r!.price); return { day: r!.day, net: net.toFixed(2), gross: gross(net, hotel.vat_rate, hotel.accommodation_tax_rate).toFixed(2) }; });
    const total = ns.reduce((t, n) => t.add(n.gross), new Decimal(0));
    const ratio = Number(p.prepayment_ratio);
    offers.push({
      roomTypeId: p.room_type_id, roomTypeName: p.room_type_name, ratePlanId: p.rate_plan_id, ratePlanName: p.rate_plan_name,
      available, currency: p.currency, nights: ns, total: total.toFixed(2),
      taxIncluded: hotel.vat_rate != null && hotel.accommodation_tax_rate != null,
      refundable: p.refundable, prepaymentRatio: ratio, prepaymentAmount: total.mul(ratio).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
    });
  }
  return offers;
}

export async function quote(db: Db, hotelId: string, s: StayRequest): Promise<Offer[]> {
  return tx(db, [hotelId], (c) => offersIn(c, hotelId, s));
}

export interface HoldRequest extends StayRequest {
  roomTypeId: string;
  ratePlanId: string;
  guest: { name: string; email?: string; phone?: string };
  idempotencyKey: string;
}

/** B-01, B-02, B-04, B-06. Returns the guest token only when the hold is created (it is never shown again). */
export async function hold(db: Db, hotelId: string, h: HoldRequest) {
  if (!h.idempotencyKey || h.idempotencyKey.length < 8) throw new BookingError('invalid_request', 'idempotency_key (at least 8 characters) is required');
  if (!h.guest?.name) throw new BookingError('invalid_request', 'Guest name is required');
  const guestToken = randomToken('ght');
  return tx(db, [hotelId], async (c) => {
    await lockRoomTypes(c, [h.roomTypeId]); // first: a concurrent retry with the same key waits here, then sees the first hold
    const previous = (await c.query('select id from reservation where hotel_id = $1 and idempotency_key = $2', [hotelId, h.idempotencyKey])).rows[0];
    if (previous) return { ...(await reservationView(c, previous.id)), guestToken: null as string | null, replayed: true };

    const [offer] = await offersIn(c, hotelId, h, { roomTypeId: h.roomTypeId, ratePlanId: h.ratePlanId });
    if (!offer) throw new BookingError('not_available', 'This room is no longer available for these dates');
    const payAtHotel = offer.prepaymentRatio === 0;
    const w = await writeReservation(c, {
      hotelId, source: 'booking_engine', channel: 'direct',
      status: payAtHotel ? 'confirmed' : 'hold',
      holdExpiresAt: payAtHotel ? undefined : new Date(Date.now() + HOLD_MINUTES * 60_000),
      checkIn: h.checkIn, checkOut: h.checkOut, currency: offer.currency, total: offer.total, taxIncluded: offer.taxIncluded,
      guest: h.guest, paymentStatus: payAtHotel ? 'hotel_to_collect' : 'unknown',
      rooms: [{ roomTypeId: h.roomTypeId, ratePlanId: h.ratePlanId, adults: h.adults, children: h.children,
        nightly: offer.nights.map((n) => ({ day: n.day, amount: n.gross })) }],
    });
    // B-02: re-check inside the same transaction; never sell a room we do not have
    if ((await negativeAvailability(c, w.affectedRoomTypes, w.affectedDays)).length) throw new BookingError('not_available', 'This room is no longer available for these dates');
    await c.query('update reservation set idempotency_key = $2, guest_token_hash = $3 where id = $1', [w.id, h.idempotencyKey, sha256(guestToken)]);
    if (payAtHotel) await queueBookingConfirmation(c, hotelId, w.id);

    await ensureFolio(c, hotelId, w.id); // opens with the nights as charges (F-06)
    return { ...(await reservationView(c, w.id)), guestToken, replayed: false };
  });
}

async function reservationView(c: Tx, id: string) {
  const r = (await c.query(
    `select r.id, r.hotel_id, r.status, r.check_in::text, r.check_out::text, r.currency, r.total, r.payment_status, r.hold_expires_at,
            rp.prepayment_ratio, f.id as folio_id
     from reservation r
     left join reservation_room rr on rr.reservation_id = r.id
     left join rate_plan rp on rp.id = rr.rate_plan_id
     left join folio f on f.reservation_id = r.id
     where r.id = $1 limit 1`, [id])).rows[0];
  if (!r) throw new BookingError('not_found', 'Reservation not found');
  const ratio = Number(r.prepayment_ratio ?? 0);
  return {
    id: r.id as string, hotelId: r.hotel_id as string, status: r.status as string, checkIn: r.check_in as string, checkOut: r.check_out as string,
    currency: r.currency as string, total: new Decimal(r.total).toFixed(2), paymentStatus: r.payment_status as string,
    holdExpiresAt: r.hold_expires_at as Date | null, folioId: r.folio_id as string | null,
    prepaymentRatio: ratio, prepaymentAmount: new Decimal(r.total).mul(ratio).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
  };
}

/** B-08: finds the reservation for a guest token; any mismatch is "not found" */
export async function guestReservation(db: Db, reservationId: string, guestToken: string) {
  const r = await db.query('select hotel_id from reservation where id = $1 and guest_token_hash = $2', [reservationId, sha256(guestToken ?? '')])
    .catch(() => ({ rows: [] as any[] }));
  const hotelId = r.rows[0]?.hotel_id as string | undefined;
  if (!hotelId) throw new BookingError('not_found', 'Reservation not found');
  return tx(db, [hotelId], (c) => reservationView(c, reservationId));
}

async function paymentConnection(db: Db, hotelId: string) {
  const r = await db.query(
    `select id, hotel_id, domain, provider, settings, sandbox from integration_connection
     where hotel_id = $1 and domain = 'payment' and status <> 'paused' order by created_at limit 1`, [hotelId]);
  if (!r.rowCount) throw new BookingError('payment_not_configured', 'Online payment is not set up for this hotel');
  return r.rows[0];
}

async function adapterContext(db: Db, conn: { id: string; hotel_id: string; settings: Record<string, unknown> }, key: string): Promise<AdapterContext> {
  return { connectionId: conn.id, hotelId: conn.hotel_id, settings: conn.settings, credentials: await credentials(db, conn.id), idempotencyKey: key };
}

/** Starts (or returns the open) prepayment checkout for a hold. B-05, B-06, B-07. */
export async function startPayment(db: Db, reservationId: string, guestToken: string, returnUrl: string) {
  const view = await guestReservation(db, reservationId, guestToken);
  if (view.status !== 'hold') throw new BookingError('invalid_state', `The reservation is ${view.status}; no payment is due online`);
  if (!view.holdExpiresAt || new Date(view.holdExpiresAt) <= new Date()) throw new BookingError('hold_expired', 'The hold has expired; search again');
  const conn = await paymentConnection(db, view.hotelId);
  const provider = getProvider<PaymentProvider>('payment', conn.provider);

  const p = await tx(db, [view.hotelId], async (c) => {
    const open = (await c.query(`select * from payment where reservation_id = $1 and status = 'pending' and (expires_at is null or expires_at > now()) order by created_at desc limit 1`, [reservationId])).rows[0];
    if (open?.checkout_url) return { existing: open };
    const n = (await c.query('select count(*)::int n from payment where reservation_id = $1', [reservationId])).rows[0].n + 1;
    const purpose = view.prepaymentRatio >= 1 ? 'full' : 'prepayment';
    const created = (await c.query(
      `insert into payment (hotel_id, reservation_id, connection_id, reference, purpose, mode, amount, currency, expires_at)
       values ($1,$2,$3,$4,$5,'capture',$6,$7,$8) returning *`,
      [view.hotelId, reservationId, conn.id, `res:${reservationId}:${purpose}:${n}`, purpose, view.prepaymentAmount, view.currency, view.holdExpiresAt])).rows[0];
    return { created };
  });
  if (p.existing) return { paymentId: p.existing.id as string, checkoutUrl: p.existing.checkout_url as string, amount: new Decimal(p.existing.amount).toFixed(2), currency: view.currency };

  const row = p.created;
  const checkout = await call(db, conn, 'createCheckout', async () => provider.createCheckout(await adapterContext(db, conn, row.reference), {
    reference: row.reference, amount: { amount: view.prepaymentAmount, currency: view.currency }, mode: 'capture',
    description: `Reservation ${view.checkIn} – ${view.checkOut}`, returnUrl, expiresAt: view.holdExpiresAt ?? undefined,
  }));
  await tx(db, [view.hotelId], (c) => c.query('update payment set provider_payment_id = $2, checkout_url = $3, updated_at = now() where id = $1',
    [row.id, checkout.providerPaymentId, checkout.url]));
  return { paymentId: row.id as string, checkoutUrl: checkout.url, amount: view.prepaymentAmount, currency: view.currency };
}

/**
 * Balance payment for a confirmed stay (self check-in "pay now"): the open folio balance, through the hotel's payment provider.
 * The caller has authorised the guest (check-in link). Same rules as prepayment: card data never passes through us,
 * the result is applied only from the signed webhook.
 */
export async function startBalancePayment(db: Db, hotelId: string, reservationId: string, returnUrl: string) {
  const conn = await paymentConnection(db, hotelId);
  const provider = getProvider<PaymentProvider>('payment', conn.provider);
  const p = await tx(db, [hotelId], async (c) => {
    const r = (await c.query('select status, currency, check_in::text, check_out::text from reservation where id = $1 for update', [reservationId])).rows[0];
    if (!r || r.status !== 'confirmed') throw new BookingError('invalid_state', 'No balance is due for this reservation');
    const folioId = await ensureFolio(c, hotelId, reservationId);
    const bal = new Decimal((await c.query('select coalesce(sum(amount),0) b from folio_line where folio_id = $1', [folioId])).rows[0].b);
    if (bal.lte(0)) throw new BookingError('invalid_state', 'Nothing to pay');
    const open = (await c.query(`select * from payment where reservation_id = $1 and purpose = 'balance' and status = 'pending' and expires_at > now() and amount = $2 order by created_at desc limit 1`, [reservationId, bal.toFixed(2)])).rows[0];
    if (open?.checkout_url) return { existing: open, r };
    const n = (await c.query('select count(*)::int n from payment where reservation_id = $1', [reservationId])).rows[0].n + 1;
    const created = (await c.query(
      `insert into payment (hotel_id, reservation_id, connection_id, reference, purpose, mode, amount, currency, expires_at)
       values ($1,$2,$3,$4,'balance','capture',$5,$6, now() + interval '1 hour') returning *`,
      [hotelId, reservationId, conn.id, `res:${reservationId}:balance:${n}`, bal.toFixed(2), r.currency])).rows[0];
    return { created, r };
  });
  if (p.existing) return { paymentId: p.existing.id as string, checkoutUrl: p.existing.checkout_url as string, amount: new Decimal(p.existing.amount).toFixed(2), currency: p.existing.currency as string };
  const row = p.created;
  const checkout = await call(db, conn, 'createCheckout', async () => provider.createCheckout(await adapterContext(db, conn, row.reference), {
    reference: row.reference, amount: { amount: new Decimal(row.amount).toFixed(2), currency: row.currency }, mode: 'capture',
    description: `Stay ${p.r.check_in} – ${p.r.check_out}`, returnUrl, expiresAt: new Date(row.expires_at),
  }));
  await tx(db, [hotelId], (c) => c.query('update payment set provider_payment_id = $2, checkout_url = $3, updated_at = now() where id = $1', [row.id, checkout.providerPaymentId, checkout.url]));
  return { paymentId: row.id as string, checkoutUrl: checkout.url, amount: new Decimal(row.amount).toFixed(2), currency: row.currency as string };
}

/**
 * Payment webhook (B-05). The signature is verified by the adapter; each event goes to the inbox (unique),
 * then the payment is re-read from the provider and applied. Safe to receive the same event many times.
 */
export async function receivePaymentWebhook(db: Db, connectionId: string, rawBody: Buffer, headers: Record<string, string>) {
  const r = await db.query(`select id, hotel_id, domain, provider, settings from integration_connection where id = $1 and domain = 'payment'`, [connectionId]);
  const conn = r.rows[0];
  if (!conn?.hotel_id) throw new BookingError('not_found', 'Payment connection not found');
  const provider = getProvider<PaymentProvider>('payment', conn.provider);
  const events = provider.parseWebhook(await adapterContext(db, conn, `webhook:${Date.now()}`), rawBody, headers); // throws on a bad signature
  let applied = 0;
  for (const e of events) {
    // A replayed event that was already processed is skipped; one whose processing failed earlier is tried again.
    const status = await tx(db, [conn.hotel_id], async (c) => {
      await c.query(`insert into integration_inbox (connection_id, hotel_id, external_event_id, event_type, payload) values ($1,$2,$3,'payment',$4) on conflict do nothing`,
        [conn.id, conn.hotel_id, e.externalEventId, e]);
      return (await c.query('select status from integration_inbox where connection_id = $1 and external_event_id = $2', [conn.id, e.externalEventId])).rows[0].status;
    });
    if (status === 'processed') continue;
    await applyPaymentEvent(db, conn, provider, e);
    await tx(db, [conn.hotel_id], (c) => c.query(`update integration_inbox set status = 'processed', processed_at = now() where connection_id = $1 and external_event_id = $2`, [conn.id, e.externalEventId]));
    applied++;
  }
  return applied;
}

async function applyPaymentEvent(db: Db, conn: { id: string; hotel_id: string; domain: string; settings: Record<string, unknown> }, provider: PaymentProvider, e: PaymentEvent) {
  const truth: PaymentResult = await call(db, conn as any, 'getPayment', async () => provider.getPayment(await adapterContext(db, conn, `get:${e.providerPaymentId}`), e.providerPaymentId));
  await tx(db, [conn.hotel_id], async (c) => {
    const p = (await c.query('select * from payment where connection_id = $1 and provider_payment_id = $2 for update', [conn.id, e.providerPaymentId])).rows[0];
    if (!p) return; // not ours
    if (truth.reference !== p.reference || truth.amount.currency !== p.currency || !new Decimal(truth.amount.amount).eq(p.amount)) {
      await openAlert(c, { hotelId: conn.hotel_id, rule: 'PAY-MISMATCH', priority: 'high', key: `pay_mismatch:${p.id}`,
        message: 'A payment notification does not match the payment we created; it was not applied.', reason: { paymentId: p.id } });
      return;
    }
    if (p.status === truth.status) return;
    await c.query('update payment set status = $2, failure_reason = $3, updated_at = now() where id = $1', [p.id, truth.status, truth.failureReason ?? null]);
    if (truth.status !== 'captured' && truth.status !== 'authorized') return;

    const res = (await c.query('select id, status, hold_expires_at > now() as hold_valid from reservation where id = $1 for update', [p.reservation_id])).rows[0];
    const rooms = (await c.query('select room_type_id from reservation_room where reservation_id = $1', [res.id])).rows.map((x) => x.room_type_id);
    const days = (await c.query('select check_in::text, check_out::text from reservation where id = $1', [res.id])).rows[0];
    await lockRoomTypes(c, rooms);

    let confirm = res.status === 'confirmed';
    if (res.status === 'hold' && res.hold_valid) confirm = true;
    else if (res.status === 'hold' || res.status === 'expired') {
      // B-03: late payment — confirm only if a room is still free for every night
      const free = (await c.query('select min(available_rooms(t, d::date))::int n from unnest($1::uuid[]) t cross join unnest($2::date[]) d',
        [rooms, nights(days.check_in, days.check_out)])).rows[0].n;
      confirm = free >= 1; // an expired hold no longer counts in available_rooms, so it needs a free room
    }
    const folioId = await ensureFolio(c, conn.hotel_id, res.id);
    await postLine(c, { hotelId: conn.hotel_id, folioId, kind: 'payment', description: `Online payment (${p.purpose})`, textCode: 'online_payment', textParams: { purpose: p.purpose }, amount: new Decimal(p.amount).toFixed(2),
      currency: p.currency, method: 'online', paymentId: p.id, idempotencyKey: `payment:${p.id}:${truth.status}` });
    if (confirm) {
      const full = new Decimal(p.amount).gte((await c.query('select total from reservation where id = $1', [res.id])).rows[0].total);
      await c.query(`update reservation set status = 'confirmed', hold_expires_at = null, payment_status = $2, payment_ref = $3, updated_at = now() where id = $1`,
        [res.id, truth.status === 'authorized' ? 'pre_authorized' : full || p.purpose === 'balance' ? 'paid' : 'deposit_paid', p.provider_payment_id]);
      await c.query(`update night_revenue set counts = true where reservation_room_id in (select id from reservation_room where reservation_id = $1)`, [res.id]);
      await markAvailabilityDirty(c, conn.hotel_id, rooms, nights(days.check_in, days.check_out));
      if (p.purpose !== 'balance') await queueBookingConfirmation(c, conn.hotel_id, res.id);
    } else {
      await openAlert(c, { hotelId: conn.hotel_id, rule: 'BKG-PAID-NO-ROOM', priority: 'high', key: `paid_no_room:${p.id}`,
        message: 'A payment arrived after the hold expired and the room has been sold. The payment will be refunded; contact the guest.', reason: { reservationId: res.id, paymentId: p.id } });
      await enqueue(c, { kind: 'payment.refund', idempotencyKey: `refund:${p.id}`, connectionId: conn.id, hotelId: conn.hotel_id, payload: { paymentId: p.id } });
    }
  });
}

/** B-03: expires holds past their time and frees the rooms. Run by the worker every minute (system role, then per hotel). */
export async function expireHolds(db: Db): Promise<number> {
  const hotels = (await db.query(`select distinct hotel_id from reservation where status = 'hold' and hold_expires_at <= now()`)).rows.map((r) => r.hotel_id);
  let n = 0;
  for (const hotelId of hotels) {
    n += await tx(db, [hotelId], async (c) => {
      const expired = (await c.query(
        `update reservation set status = 'expired', updated_at = now() where hotel_id = $1 and status = 'hold' and hold_expires_at <= now()
         returning id, check_in::text, check_out::text`, [hotelId])).rows;
      for (const r of expired) {
        const types = (await c.query('select room_type_id from reservation_room where reservation_id = $1 and room_type_id is not null', [r.id])).rows.map((x) => x.room_type_id);
        await markAvailabilityDirty(c, hotelId, types, nights(r.check_in, r.check_out));
        await c.query(`update payment set status = 'expired', updated_at = now() where reservation_id = $1 and status = 'pending'`, [r.id]);
        // B-10
        const f = (await c.query(`select id from folio where reservation_id = $1 and status = 'open'`, [r.id])).rows[0];
        if (f) await reverseAccommodation(c, hotelId, f.id, 'hold expired');
      }
      return expired.length;
    });
  }
  return n;
}

/** B-11: the worker registers this once. Job payload: { paymentId } */
export function registerPaymentJobs(db: Db) {
  registerHandler('payment.refund', async (job) => {
    const p = (await db.query('select * from payment where id = $1', [job.payload.paymentId])).rows[0];
    if (!p) throw new IntegrationError('permanent', 'payment not found');
    if (p.status === 'refunded') return;
    const conn = (await db.query('select id, hotel_id, domain, provider, settings from integration_connection where id = $1', [p.connection_id])).rows[0];
    const provider = getProvider<PaymentProvider>('payment', conn.provider);
    if (!provider.refund) throw new IntegrationError('not_supported', 'This payment provider cannot refund automatically; refund it by hand in the provider panel');
    const result = await call(db, conn, 'refund', async () => provider.refund!(await adapterContext(db, conn, `refund:${p.id}`), p.provider_payment_id));
    if (result.status !== 'refunded' && result.status !== 'partially_refunded') throw new IntegrationError('transient', `refund status ${result.status}`);
    await tx(db, [p.hotel_id], async (c) => {
      await c.query('update payment set status = $2, updated_at = now() where id = $1', [p.id, result.status]);
      const folioId = await ensureFolio(c, p.hotel_id, p.reservation_id);
      await postLine(c, { hotelId: p.hotel_id, folioId, kind: 'refund', description: `Refund of online payment (${p.purpose})`, textCode: 'online_refund', textParams: { purpose: p.purpose },
        amount: new Decimal(result.refundedAmount?.amount ?? p.amount).toFixed(2), currency: p.currency, paymentId: p.id, idempotencyKey: `refund:${p.id}` });
      await c.query(`update reservation set payment_status = 'refunded', updated_at = now() where id = $1 and status <> 'confirmed'`, [p.reservation_id]);
    });
  });
}
