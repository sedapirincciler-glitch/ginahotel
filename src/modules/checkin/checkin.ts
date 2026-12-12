/**
 * Self check-in (ADR-013). Rules:
 *  C-01 A guest link is a random token; only its hash is stored. It works until the departure day.
 *  C-02 Every adult verifies separately, after reading the KBS notice and giving explicit consent for face matching.
 *  C-03 A verification result is accepted only from the provider's SIGNED webhook, re-read from the provider.
 *  C-04 Verified = document authentic, liveness passed, face match high, 18 or older, document not expired, and for the
 *       first guest the family name matches the booking. Low face match: the guest may try again, 3 attempts in all;
 *       then, and for a fake document, a minor or an expired document: the owner decides (manual review).
 *  C-05 Media (document photo, selfie) are deleted at the provider right after the decision; we keep only the result,
 *       and the identity fields KBS needs, encrypted.
 *  C-06 The door code is made only when every guest is verified or approved by hand, on the arrival day from the hotel's
 *       check-in time (Tesisim, default 14:00) until its check-out time (default 11:00) on the departure day (K-34).
 *       A room is assigned automatically if none is.
 *  C-07 The first unlock with the code is the check-in: the reservation is checked in and KBS is reported for each guest.
 *  C-08 At check-out the code is revoked and KBS check-out is reported.
 *  C-09 Manual decisions record who, when and why.
 */
import { randomBytes, randomInt, createHash } from 'node:crypto';
import { tx, type Db, type Tx } from '../../db.js';
import { decrypt, encrypt } from '../../integration/encryption.js';
import { get as getProvider } from '../../integration/registry.js';
import { call, credentials } from '../../integration/connections.js';
import { enqueue, registerHandler, type Job } from '../../integration/jobs.js';
import { IntegrationError } from '../../integration/errors.js';
import type { IdentityVerifier } from '../../integration/contracts/identity.js';
import type { AccessControl } from '../../integration/contracts/access.js';
import type { KbsReporter, KbsGuest } from '../../integration/contracts/legal.js';
import type { MessagingProvider } from '../../integration/contracts/messaging.js';
import type { AdapterContext } from '../channel/types.js';
import { openAlert } from '../pms/reservations.js';
import { autoAssign, checkIn } from '../pms/operations.js';
import { guestInfo } from '../property/property.js';
import { queueCheckinLinkEmail } from '../notify/guest-mail.js';

export class CheckinError extends Error {
  constructor(public code: 'not_found' | 'invalid_state' | 'consent_required' | 'not_configured' | 'too_many_attempts', message: string, public params: Record<string, unknown> = {}) { super(message); }
}

/** C-06 (K-34): the code works from the hotel's check-in time to its check-out time (Tesisim); these are the defaults */
export const PIN_FROM = '14:00';
export const PIN_TO = '11:00';
const PIN_TIMES = `coalesce((select p.check_in_from from property_profile p where p.hotel_id = h.id), '${PIN_FROM}'::time)`;
const PIN_UNTIL = `coalesce((select p.check_out_until from property_profile p where p.hotel_id = h.id), '${PIN_TO}'::time)`;
export const MAX_ATTEMPTS = 3;

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const norm = (s: string) => s.toLocaleLowerCase('tr').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ı/g, 'i').replace(/[^a-z ]/g, ' ').trim();

type Conn = { id: string; hotel_id: string; domain: string; provider: string; settings: Record<string, unknown> };
async function connection(db: Db, hotelId: string, domain: string): Promise<Conn | null> {
  const r = await db.query(`select id, hotel_id, domain, provider, settings from integration_connection where hotel_id = $1 and domain = $2 and status <> 'paused' order by created_at limit 1`, [hotelId, domain]);
  return r.rows[0] ?? null;
}
async function ctxFor(db: Db, conn: Conn, key: string): Promise<AdapterContext> {
  return { connectionId: conn.id, hotelId: conn.hotel_id, settings: conn.settings, credentials: await credentials(db, conn.id), idempotencyKey: key };
}
async function logEvent(c: Tx, hotelId: string, checkinId: string, kind: string, params: Record<string, unknown> = {}, userId?: string) {
  await c.query('insert into checkin_event (hotel_id, checkin_id, kind, params, user_id) values ($1,$2,$3,$4,$5)', [hotelId, checkinId, kind, params, userId ?? null]);
}

// ---------------------------------------------------------------- staff side
/** Creates the check-in (one per reservation, one guest row per adult) */
export async function ensureCheckin(c: Tx, hotelId: string, reservationId: string) {
  const ex = (await c.query('select id from checkin where reservation_id = $1', [reservationId])).rows[0];
  if (ex) return ex.id as string;
  const r = (await c.query(`select r.status, coalesce(sum(rr.adults), 1)::int adults from reservation r left join reservation_room rr on rr.reservation_id = r.id
    where r.id = $1 and r.hotel_id = $2 group by r.status`, [reservationId, hotelId])).rows[0];
  if (!r) throw new CheckinError('not_found', 'Reservation not found');
  if (r.status !== 'confirmed') throw new CheckinError('invalid_state', `The reservation is ${r.status}`, { status: r.status });
  const id = (await c.query('insert into checkin (hotel_id, reservation_id) values ($1,$2) returning id', [hotelId, reservationId])).rows[0].id;
  for (let i = 1; i <= Math.max(1, r.adults); i++) await c.query('insert into checkin_guest (hotel_id, checkin_id, ordinal) values ($1,$2,$3)', [hotelId, id, i]);
  await logEvent(c, hotelId, id, 'created', { adults: r.adults });
  return id as string;
}

/** C-01: a new link (an earlier one stops working). Sent by message when possible; returned to the desk in any case. */
export async function sendLink(db: Db, hotelId: string, reservationId: string, baseUrl: string, userId?: string) {
  const token = 'gck_' + randomBytes(24).toString('base64url');
  const r = await tx(db, [hotelId], async (c) => {
    const id = await ensureCheckin(c, hotelId, reservationId);
    const res = (await c.query(`select r.guest_name, r.guest_phone, r.guest_email, r.check_out::text, h.name hotel, h.time_zone from reservation r join hotel h on h.id = r.hotel_id where r.id = $1`, [reservationId])).rows[0];
    const ck = (await c.query('select status from checkin where id = $1', [id])).rows[0];
    if (['in_house', 'checked_out', 'rejected'].includes(ck.status)) throw new CheckinError('invalid_state', `Check-in is ${ck.status}`, { status: ck.status });
    await c.query(`update checkin set token_hash = $2, token_expires_at = (($3::date + time '23:59') at time zone $4), link_sent_at = now(),
      status = case when status = 'new' then 'link_sent' else status end, updated_at = now() where id = $1`, [id, sha(token), res.check_out, res.time_zone]);
    await logEvent(c, hotelId, id, 'link_sent', {}, userId);
    return { id, res };
  });
  const link = `${baseUrl.replace(/\/+$/, '')}/#checkin=${token}`;
  await tx(db, [hotelId], (c) => queueCheckinLinkEmail(c, hotelId, reservationId, link, String(Date.now())));
  if (r.res.guest_phone) await sendMessage(db, hotelId, reservationId, 'checkin_link', { name: r.res.guest_name ?? '', hotel: r.res.hotel, link });
  return { checkinId: r.id, link };
}

export async function listArrivals(c: Tx, hotelId: string, date: string) {
  const rows = (await c.query(
    `select r.id reservation_id, r.guest_name, r.channel, r.check_in::text, r.check_out::text, r.checked_in_at, r.checked_out_at, r.payment_status,
            (select string_agg(ro.number, ', ') from reservation_room rr left join room ro on ro.id = rr.room_id where rr.reservation_id = r.id) rooms,
            (select coalesce(sum(adults),0)::int from reservation_room where reservation_id = r.id) adults,
            ck.id checkin_id, ck.status, ck.link_sent_at, ck.pin_sent_at, ck.pin_valid_from, ck.first_entry_at,
            (select json_agg(json_build_object('id', g.id, 'ordinal', g.ordinal, 'status', g.status, 'name', g.display_name, 'kbs', g.kbs_status, 'attempts', g.attempts) order by g.ordinal)
               from checkin_guest g where g.checkin_id = ck.id) guests,
            (select coalesce(sum(fl.amount), 0) from folio f join folio_line fl on fl.folio_id = f.id where f.reservation_id = r.id) balance
     from reservation r left join checkin ck on ck.reservation_id = r.id
     where r.hotel_id = $1 and r.status = 'confirmed' and r.check_in <= $2::date and r.check_out > $2::date and (r.check_in = $2::date or ck.id is not null)
     order by r.check_in, r.guest_name`, [hotelId, date])).rows;
  return rows;
}

export async function checkinDetail(c: Tx, hotelId: string, checkinId: string) {
  const ck = (await c.query(`select ck.*, r.guest_name, r.check_in::text, r.check_out::text, r.channel from checkin ck join reservation r on r.id = ck.reservation_id where ck.id = $1 and ck.hotel_id = $2`, [checkinId, hotelId])).rows[0];
  if (!ck) throw new CheckinError('not_found', 'Check-in not found');
  const guests = (await c.query(`select id, ordinal, status, display_name name, attempts, checks, verified_at, decided_reason, kbs_status, kbs_sent_at, privacy_ack_at is not null consent
    from checkin_guest where checkin_id = $1 order by ordinal`, [checkinId])).rows;
  const events = (await c.query(`select e.at, e.kind, e.params, u.name by_name from checkin_event e left join app_user u on u.id = e.user_id where e.checkin_id = $1 order by e.at desc, e.id desc limit 50`, [checkinId])).rows;
  const { token_hash, pin_code_encrypted, pin_code_ref, ...rest } = ck;
  return { ...rest, has_pin: !!pin_code_encrypted, guests, events };
}

/** C-09: the owner or staff decides a guest in manual review */
export async function decideGuest(db: Db, hotelId: string, checkinId: string, guestId: string, decision: 'approve' | 'reject' | 'retry', reason: string, userId: string) {
  await tx(db, [hotelId], async (c) => {
    const g = (await c.query('select g.status from checkin_guest g where g.id = $1 and g.checkin_id = $2 for update', [guestId, checkinId])).rows[0];
    if (!g) throw new CheckinError('not_found', 'Guest not found');
    if (decision === 'retry') {
      await c.query(`update checkin_guest set status = 'pending', attempts = 0, decided_by_user_id = $2, decided_reason = $3 where id = $1`, [guestId, userId, reason]);
    } else {
      await c.query(`update checkin_guest set status = $2, decided_by_user_id = $3, decided_reason = $4, verified_at = case when $2 = 'approved_manually' then now() else verified_at end where id = $1`,
        [guestId, decision === 'approve' ? 'approved_manually' : 'rejected', userId, reason]);
      if (decision === 'reject') await c.query(`update checkin set status = 'rejected', updated_at = now() where id = $1`, [checkinId]);
    }
    await logEvent(c, hotelId, checkinId, `guest_${decision}`, { guestId, reason }, userId);
    if (decision === 'approve') await refreshStatus(c, hotelId, checkinId);
  });
  if (decision === 'approve') await issuePinIfDue(db, hotelId, checkinId);
}

// ---------------------------------------------------------------- guest side (link)
async function byToken(db: Db, token: string) {
  const r = await db.query(`select id, hotel_id, reservation_id from checkin where token_hash = $1 and token_expires_at > now()`, [sha(token ?? '')]).catch(() => ({ rows: [] as any[] }));
  if (!r.rows[0]) throw new CheckinError('not_found', 'The link is not valid or has expired');
  return r.rows[0] as { id: string; hotel_id: string; reservation_id: string };
}

export async function guestView(db: Db, token: string) {
  const k = await byToken(db, token);
  return tx(db, [k.hotel_id], async (c) => {
    const v = (await c.query(
      `select h.name hotel, r.check_in::text, r.check_out::text, r.guest_name, r.currency, r.total, ck.status, ck.arrival_window, ck.pay_choice, ck.pin_sent_at, ck.pin_valid_from, ck.pin_valid_to, to_char(${PIN_TIMES}, 'HH24:MI') pin_from,
              (select string_agg(distinct rt.name, ', ') from reservation_room rr join room_type rt on rt.id = rr.room_type_id where rr.reservation_id = r.id) room_type,
              (select string_agg(ro.number, ', ') from reservation_room rr join room ro on ro.id = rr.room_id where rr.reservation_id = r.id) room,
              (select coalesce(sum(fl.amount), 0) from folio f join folio_line fl on fl.folio_id = f.id where f.reservation_id = r.id) balance,
              exists (select 1 from folio where reservation_id = r.id) has_folio
       from checkin ck join reservation r on r.id = ck.reservation_id join hotel h on h.id = r.hotel_id where ck.id = $1`, [k.id])).rows[0];
    const guests = (await c.query(`select ordinal, status, attempts, privacy_ack_at is not null and biometric_consent_at is not null consent from checkin_guest where checkin_id = $1 order by ordinal`, [k.id])).rows;
    const first = (v.guest_name ?? '').split(' ')[0];
    // balance: the folio if it exists, else the reservation total minus payments made online
    let balance = Number(v.balance);
    if (!v.has_folio) {
      const paid = (await c.query(`select coalesce(sum(amount),0) s from payment where reservation_id = $1 and status in ('captured','authorized')`, [k.reservation_id])).rows[0].s;
      balance = Number(v.total) - Number(paid);
    }
    const ota = (await c.query(`select payment_status from reservation where id = $1`, [k.reservation_id])).rows[0].payment_status === 'ota_collected';
    return {
      hotel: v.hotel, check_in: v.check_in, check_out: v.check_out, first_name: first, room_type: v.room_type, room: v.pin_sent_at ? v.room : null,
      status: v.status, arrival_window: v.arrival_window, pay_choice: v.pay_choice, currency: v.currency, total: Number(v.total),
      balance: ota ? 0 : Math.max(0, Math.round(balance * 100) / 100), paid_by_ota: ota,
      door: v.pin_sent_at ? { valid_from: v.pin_valid_from, valid_to: v.pin_valid_to } : null,
      pin_from: v.pin_from, guests,
      // P-01, P-04: hotel information; Wi-Fi and the house manual only once the door code is sent
      info: { tr: await guestInfo(c, k.hotel_id, 'tr', !!v.pin_sent_at), en: await guestInfo(c, k.hotel_id, 'en', !!v.pin_sent_at) },
    };
  });
}

export async function giveConsent(db: Db, token: string, ordinal: number, c: { privacy: boolean; biometric: boolean }) {
  if (!c.privacy || !c.biometric) throw new CheckinError('consent_required', 'Both the notice and the consent are needed');
  const k = await byToken(db, token);
  await tx(db, [k.hotel_id], async (t) => {
    const r = await t.query(`update checkin_guest set privacy_ack_at = coalesce(privacy_ack_at, now()), biometric_consent_at = coalesce(biometric_consent_at, now()) where checkin_id = $1 and ordinal = $2`, [k.id, ordinal]);
    if (!r.rowCount) throw new CheckinError('not_found', 'Guest not found');
    await logEvent(t, k.hotel_id, k.id, 'consent', { ordinal });
  });
}

/** C-02: starts the provider session for one guest; the provider's camera screens run on the guest's phone */
export async function startVerification(db: Db, token: string, ordinal: number, locale: 'tr' | 'en') {
  const k = await byToken(db, token);
  const conn = await connection(db, k.hotel_id, 'identity_verification');
  if (!conn) throw new CheckinError('not_configured', 'Identity verification is not set up for this hotel');
  const g = await tx(db, [k.hotel_id], async (c) => {
    const g = (await c.query('select id, status, attempts, privacy_ack_at, biometric_consent_at from checkin_guest where checkin_id = $1 and ordinal = $2 for update', [k.id, ordinal])).rows[0];
    if (!g) throw new CheckinError('not_found', 'Guest not found');
    if (!g.privacy_ack_at || !g.biometric_consent_at) throw new CheckinError('consent_required', 'Consent first');
    if (['verified', 'approved_manually'].includes(g.status)) throw new CheckinError('invalid_state', 'Already verified', { status: g.status });
    if (g.status === 'manual_review' || g.status === 'rejected' || g.attempts >= MAX_ATTEMPTS) throw new CheckinError('too_many_attempts', 'The hotel will check this guest', { status: g.status });
    return g;
  });
  const provider = getProvider<IdentityVerifier>('identity_verification', conn.provider);
  const s = await call(db, conn as any, 'startSession', async () => provider.startSession(await ctxFor(db, conn, `idv:${g.id}:${g.attempts + 1}`), { guestRef: g.id, locale, documentTypes: ['tr_national_id', 'passport'] }));
  await tx(db, [k.hotel_id], async (c) => {
    await c.query(`update checkin_guest set status = 'verifying', provider_session_ref = $2, attempts = attempts + 1 where id = $1`, [g.id, s.sessionRef]);
    await c.query(`update checkin set status = case when status in ('new','link_sent') then 'verifying' else status end, updated_at = now() where id = $1`, [k.id]);
    await logEvent(c, k.hotel_id, k.id, 'verification_started', { ordinal, attempt: g.attempts + 1 });
  });
  return { session_ref: s.sessionRef, client_token: s.clientToken, provider: conn.provider };
}

export async function setArrival(db: Db, token: string, a: { arrival_window?: string; pay_choice?: 'now' | 'later' }) {
  const k = await byToken(db, token);
  await tx(db, [k.hotel_id], async (c) => {
    await c.query('update checkin set arrival_window = coalesce($2, arrival_window), pay_choice = coalesce($3, pay_choice), updated_at = now() where id = $1', [k.id, a.arrival_window ?? null, a.pay_choice ?? null]);
    await logEvent(c, k.hotel_id, k.id, 'arrival', { arrival_window: a.arrival_window, pay_choice: a.pay_choice });
  });
}

export async function reservationForToken(db: Db, token: string) { return byToken(db, token); }

// ---------------------------------------------------------------- provider webhooks
/** C-03, C-04, C-05 */
export async function receiveIdentityWebhook(db: Db, connectionId: string, raw: Buffer, headers: Record<string, string>) {
  const conn = (await db.query(`select id, hotel_id, domain, provider, settings from integration_connection where id = $1 and domain = 'identity_verification'`, [connectionId])).rows[0] as Conn | undefined;
  if (!conn?.hotel_id) throw new CheckinError('not_found', 'Connection not found');
  const provider = getProvider<IdentityVerifier>('identity_verification', conn.provider);
  const events = provider.parseWebhook(await ctxFor(db, conn, `wh:${Date.now()}`), raw, headers); // throws on a bad signature
  let applied = 0;
  for (const e of events) {
    const fresh = await tx(db, [conn.hotel_id], async (c) => (await c.query(
      `insert into integration_inbox (connection_id, hotel_id, external_event_id, event_type, payload) values ($1,$2,$3,'identity',$4) on conflict do nothing returning 1`,
      [conn.id, conn.hotel_id, e.externalEventId, { sessionRef: e.sessionRef, type: e.type }])).rowCount);
    if (!fresh) continue;
    const res = await call(db, conn as any, 'fetchResult', async () => provider.fetchResult(await ctxFor(db, conn, `get:${e.sessionRef}`), e.sessionRef));
    const checkinId = await tx(db, [conn.hotel_id], async (c) => {
      const g = (await c.query(`select g.id, g.ordinal, g.attempts, g.checkin_id, r.guest_name from checkin_guest g join checkin ck on ck.id = g.checkin_id join reservation r on r.id = ck.reservation_id
        where g.provider_session_ref = $1 for update of g`, [e.sessionRef])).rows[0];
      if (!g) return null;
      const doc = res.document;
      const today = new Date().toISOString().slice(0, 10);
      const adult = !!doc?.birthDate && new Date(doc.birthDate) <= new Date(new Date().setUTCFullYear(new Date().getUTCFullYear() - 18));
      const validDoc = !doc?.expiryDate || doc.expiryDate >= today;
      const nameMatch = g.ordinal !== 1 || !doc || !g.guest_name ? null : norm(g.guest_name).split(' ').includes(norm(doc.familyName).split(' ').at(-1)!);
      const checks = { ...res.checks, adult, valid_document: validDoc, name_match: nameMatch, decision: res.decision, reasons: res.rejectReasons };
      const clean = res.decision === 'approved' && res.checks.documentAuthentic === 'pass' && res.checks.liveness === 'pass' && res.checks.faceMatch === 'high' && adult && validDoc && nameMatch !== false;
      const retryable = !clean && res.checks.faceMatch === 'low' && res.checks.documentAuthentic !== 'fail' && g.attempts < MAX_ATTEMPTS;
      const status = clean ? 'verified' : retryable ? 'pending' : 'manual_review';
      const identity = doc ? encrypt({ givenName: doc.givenName, familyName: doc.familyName, documentType: doc.documentType, documentNumber: doc.documentNumber, nationality: doc.nationality, birthDate: doc.birthDate }) : null;
      await c.query(`update checkin_guest set status = $2, checks = $3, identity_encrypted = coalesce($4, identity_encrypted), display_name = coalesce($5, display_name),
        verified_at = case when $2 = 'verified' then now() else verified_at end where id = $1`,
        [g.id, status, checks, identity, doc ? `${doc.givenName} ${doc.familyName}` : null]);
      await logEvent(c, conn.hotel_id, g.checkin_id, `verification_${status}`, { ordinal: g.ordinal, attempt: g.attempts, faceMatch: res.checks.faceMatch, adult, validDoc, nameMatch });
      if (status === 'manual_review') await openAlert(c, { hotelId: conn.hotel_id, rule: 'CHK-MANUAL-REVIEW', priority: 'high', key: `chk_review:${g.id}`,
        message: 'A guest needs your decision for self check-in.', reason: { checkinId: g.checkin_id, guestId: g.id } });
      await refreshStatus(c, conn.hotel_id, g.checkin_id);
      return g.checkin_id as string;
    });
    // C-05: media deleted at the provider right after the decision
    await call(db, conn as any, 'deleteMedia', async () => provider.deleteMedia(await ctxFor(db, conn, `del:${e.sessionRef}`), e.sessionRef)).catch(() => undefined);
    if (checkinId) { await issuePinIfDue(db, conn.hotel_id, checkinId); applied++; }
  }
  return applied;
}

async function refreshStatus(c: Tx, hotelId: string, checkinId: string) {
  const gs = (await c.query('select status from checkin_guest where checkin_id = $1', [checkinId])).rows.map((r) => r.status);
  const ck = (await c.query('select status from checkin where id = $1', [checkinId])).rows[0];
  if (['pin_ready', 'in_house', 'checked_out', 'rejected'].includes(ck.status)) return;
  const next = gs.every((s) => s === 'verified' || s === 'approved_manually') ? 'approved' : gs.some((s) => s === 'manual_review') ? 'manual_review' : gs.some((s) => s !== 'pending') ? 'verifying' : ck.status;
  if (next !== ck.status) await c.query('update checkin set status = $2, updated_at = now() where id = $1', [checkinId, next]);
}

// ---------------------------------------------------------------- door code
/** C-06: makes the code when everyone is approved and it is the arrival day from the hotel's check-in time. `force` = the desk sends it now. */
export async function issuePinIfDue(db: Db, hotelId: string, checkinId: string, opts: { force?: boolean; userId?: string } = {}) {
  const lock = await connection(db, hotelId, 'lock');
  const prep = await tx(db, [hotelId], async (c) => {
    const ck = (await c.query(
      `select ck.id, ck.status, ck.reservation_id, ck.pin_code_ref, r.check_in::text, r.check_out::text, h.time_zone,
              ((r.check_in + ${PIN_TIMES}) at time zone h.time_zone) valid_from, ((r.check_out + ${PIN_UNTIL}) at time zone h.time_zone) valid_to,
              (now() >= ((r.check_in + ${PIN_TIMES}) at time zone h.time_zone)) due, ((now() at time zone h.time_zone)::date = r.check_in) arrival_day
       from checkin ck join reservation r on r.id = ck.reservation_id join hotel h on h.id = r.hotel_id where ck.id = $1 for update of ck`, [checkinId])).rows[0];
    if (!ck || ck.status !== 'approved' || ck.pin_code_ref) return null;
    if (!ck.due && !(opts.force && ck.arrival_day)) return null;
    await autoAssign(c, hotelId, ck.reservation_id);
    const room = (await c.query(`select rr.room_id, ro.number, ld.device_ref from reservation_room rr left join room ro on ro.id = rr.room_id
      left join lock_device ld on ld.room_id = rr.room_id where rr.reservation_id = $1 order by rr.id limit 1`, [ck.reservation_id])).rows[0];
    if (!room?.room_id) { await openAlert(c, { hotelId, rule: 'CHK-NO-ROOM', priority: 'high', key: `chk_noroom:${checkinId}`, message: 'No free room to assign for a self check-in guest.', reason: { checkinId } }); return null; }
    // T-06 (K-26 proposal): no code for a room that is not ready, unless the desk sends it anyway
    const hk = (await c.query(`select ro.hk_status, h.pin_requires_clean, exists (select 1 from hotel_module m where m.hotel_id = h.id and m.module = 'tasks') tasks
      from room ro join hotel h on h.id = ro.hotel_id where ro.id = $1`, [room.room_id])).rows[0];
    if (!opts.force && hk.tasks && hk.pin_requires_clean && hk.hk_status !== 'clean' && hk.hk_status !== 'inspected') {
      await openAlert(c, { hotelId, rule: 'CHK-ROOM-NOT-READY', priority: 'high', key: `chk_notready:${checkinId}`,
        message: 'The door code waits: the room is not clean yet. It goes once the room is clean.', reason: { checkinId, room: room.number, hk: hk.hk_status } });
      return null;
    }
    if (!lock || !room.device_ref) { await openAlert(c, { hotelId, rule: 'CHK-NO-LOCK', priority: 'high', key: `chk_nolock:${checkinId}`, message: 'The room has no door lock connected; give the guest a key.', reason: { checkinId, room: room.number } }); return null; }
    return { ...ck, room };
  });
  if (!prep || !lock) return false;
  const code = String(randomInt(100000, 1000000));
  const provider = getProvider<AccessControl>('lock', lock.provider);
  try {
    const set = await call(db, lock as any, 'createTimeBoundCode', async () => provider.createTimeBoundCode(await ctxFor(db, lock, `pin:${checkinId}`),
      { deviceRef: prep.room.device_ref, code, validFrom: new Date(prep.valid_from), validTo: new Date(prep.valid_to), label: `Room ${prep.room.number}` }));
    const info = await tx(db, [hotelId], async (c) => {
      await c.query(`update checkin set status = 'pin_ready', pin_code_encrypted = $2, pin_code_ref = $3, pin_device_ref = $4, pin_valid_from = $5, pin_valid_to = $6, pin_sent_at = now(), updated_at = now() where id = $1`,
        [checkinId, encrypt({ code }), set.codeRef, prep.room.device_ref, prep.valid_from, prep.valid_to]);
      await logEvent(c, hotelId, checkinId, 'pin_ready', { room: prep.room.number, forced: !!opts.force }, opts.userId);
      return (await c.query(`select r.guest_name, h.name hotel from reservation r join hotel h on h.id = r.hotel_id where r.id = $1`, [prep.reservation_id])).rows[0];
    });
    await sendMessage(db, hotelId, prep.reservation_id, 'door_code', { name: info.guest_name ?? '', hotel: info.hotel, room: prep.room.number, code,
      from: local(prep.valid_from, prep.time_zone), to: local(prep.valid_to, prep.time_zone) });
    return true;
  } catch (e) {
    const err = e instanceof IntegrationError ? e : new IntegrationError('transient', String(e));
    await tx(db, [hotelId], async (c) => {
      await openAlert(c, { hotelId, rule: 'CHK-LOCK-FAILED', priority: 'high', key: `chk_lock:${checkinId}`,
        message: 'The door code could not be set on the lock. Send the backup code or give the guest a key.', reason: { checkinId, room: prep.room.number, kind: err.kind } });
      await logEvent(c, hotelId, checkinId, 'pin_failed', { room: prep.room.number, kind: err.kind });
    });
    return false;
  }
}

/** T-06: a room became clean: send the codes that were waiting for it */
export async function issuePinsForRoom(db: Db, hotelId: string, roomId: string) {
  const ids = (await tx(db, [hotelId], (c) => c.query(`select ck.id from checkin ck join reservation_room rr on rr.reservation_id = ck.reservation_id
    where ck.hotel_id = $1 and rr.room_id = $2 and ck.status = 'approved' and ck.pin_code_ref is null`, [hotelId, roomId]))).rows;
  let n = 0;
  for (const r of ids) {
    if (await issuePinIfDue(db, hotelId, r.id)) {
      n++;
      await tx(db, [hotelId], (c) => c.query(`update alert set status = 'closed' where hotel_id = $1 and dedupe_key = $2`, [hotelId, `chk_notready:${r.id}`]));
    }
  }
  return n;
}

/** The desk resends the code message (the code is decrypted only for this) */
export async function resendPin(db: Db, hotelId: string, checkinId: string, userId: string) {
  const r = await tx(db, [hotelId], async (c) => {
    const ck = (await c.query(`select ck.reservation_id, ck.pin_code_encrypted, ck.pin_valid_from, ck.pin_valid_to, r.guest_name, h.name hotel, h.time_zone,
      (select ro.number from reservation_room rr join room ro on ro.id = rr.room_id where rr.reservation_id = r.id limit 1) room
      from checkin ck join reservation r on r.id = ck.reservation_id join hotel h on h.id = r.hotel_id where ck.id = $1`, [checkinId])).rows[0];
    if (!ck?.pin_code_encrypted) throw new CheckinError('invalid_state', 'No door code yet');
    await logEvent(c, hotelId, checkinId, 'pin_resent', {}, userId);
    return ck;
  });
  await sendMessage(db, hotelId, r.reservation_id, 'door_code', { name: r.guest_name ?? '', hotel: r.hotel, room: r.room, code: decrypt(r.pin_code_encrypted).code,
    from: local(r.pin_valid_from, r.time_zone), to: local(r.pin_valid_to, r.time_zone) });
}

/** C-07: unlock events from the lock provider */
export async function receiveLockWebhook(db: Db, connectionId: string, raw: Buffer, headers: Record<string, string>) {
  const conn = (await db.query(`select id, hotel_id, domain, provider, settings from integration_connection where id = $1 and domain = 'lock'`, [connectionId])).rows[0] as Conn | undefined;
  if (!conn?.hotel_id) throw new CheckinError('not_found', 'Connection not found');
  const provider = getProvider<AccessControl>('lock', conn.provider);
  const events = provider.parseWebhook(await ctxFor(db, conn, `wh:${Date.now()}`), raw, headers);
  let applied = 0;
  for (const { externalEventId, event } of events) {
    await tx(db, [conn.hotel_id], async (c) => {
      const fresh = (await c.query(`insert into integration_inbox (connection_id, hotel_id, external_event_id, event_type, payload) values ($1,$2,$3,'lock',$4) on conflict do nothing returning 1`,
        [conn.id, conn.hotel_id, externalEventId, event])).rowCount;
      if (!fresh || event.type !== 'unlocked' || !event.codeRef) return;
      const ck = (await c.query(`select id, reservation_id, first_entry_at from checkin where pin_code_ref = $1 for update`, [event.codeRef])).rows[0];
      if (!ck || ck.first_entry_at) return;
      await c.query(`update checkin set first_entry_at = $2, status = 'in_house', updated_at = now() where id = $1`, [ck.id, event.occurredAt]);
      const r = (await c.query('select checked_in_at from reservation where id = $1', [ck.reservation_id])).rows[0];
      if (!r.checked_in_at) await checkIn(c, conn.hotel_id, ck.reservation_id);
      const guests = (await c.query(`select id from checkin_guest where checkin_id = $1 and status in ('verified','approved_manually')`, [ck.id])).rows;
      for (const g of guests) await enqueue(c, { kind: 'kbs.checkin', idempotencyKey: `kbs:in:${g.id}`, hotelId: conn.hotel_id, payload: { guestId: g.id } });
      await logEvent(c, conn.hotel_id, ck.id, 'first_entry', { at: event.occurredAt });
      applied++;
    });
  }
  return applied;
}

// ---------------------------------------------------------------- KBS and check-out jobs
async function kbsGuest(c: Tx, guestId: string) {
  const g = (await c.query(`select g.id, g.hotel_id, g.checkin_id, g.identity_encrypted, g.kbs_ref, r.check_out::text,
    (select ro.number from reservation_room rr join room ro on ro.id = rr.room_id where rr.reservation_id = r.id limit 1) room
    from checkin_guest g join checkin ck on ck.id = g.checkin_id join reservation r on r.id = ck.reservation_id where g.id = $1`, [guestId])).rows[0];
  const id = g?.identity_encrypted ? decrypt(g.identity_encrypted) : null;
  return { g, guest: id ? ({ givenName: id.givenName, familyName: id.familyName, documentType: id.documentType === 'tr_national_id' ? 'tr_national_id' : 'passport', documentNumber: id.documentNumber, nationality: id.nationality, birthDate: id.birthDate } as KbsGuest) : null };
}

/** Workers (and the demo) register these: KBS reports and the check-out clean-up go through the job queue (retries, alerts). */
export function registerCheckinJobs(db: Db) {
  registerHandler('kbs.checkin', async (job: Job) => {
    const hotelId = job.hotel_id!;
    const conn = await connection(db, hotelId, 'kbs');
    const { g, guest } = await tx(db, [hotelId], (c) => kbsGuest(c, job.payload.guestId));
    if (!g) return;
    if (!conn || !guest) { // no KBS connection or a manually approved guest without document data: the desk reports by hand
      await tx(db, [hotelId], async (c) => {
        await c.query(`update checkin_guest set kbs_status = 'failed' where id = $1`, [g.id]);
        await openAlert(c, { hotelId, rule: 'CHK-KBS-MANUAL', priority: 'high', key: `kbs_manual:${g.id}`, message: 'Report this guest to KBS by hand.', reason: { checkinId: g.checkin_id, guestId: g.id } });
      });
      return;
    }
    const kbs = getProvider<KbsReporter>('kbs', conn.provider);
    try {
      const r = await call(db, conn as any, 'reportCheckIn', async () => kbs.reportCheckIn(await ctxFor(db, conn, job.payload.guestId), { guest, checkInAt: new Date(), roomNo: g.room ?? '', expectedCheckOut: g.check_out }));
      await tx(db, [hotelId], async (c) => {
        await c.query(`update checkin_guest set kbs_status = 'sent', kbs_ref = $2, kbs_sent_at = now() where id = $1`, [g.id, r.submissionRef]);
        await logEvent(c, hotelId, g.checkin_id, 'kbs_sent', { guestId: g.id });
      });
    } catch (e) {
      const last = job.attempts + 1 >= job.max_attempts || (e as IntegrationError).kind === 'auth' || (e as IntegrationError).kind === 'permanent';
      if (last) await tx(db, [hotelId], async (c) => {
        await c.query(`update checkin_guest set kbs_status = 'failed' where id = $1`, [g.id]);
        await openAlert(c, { hotelId, rule: 'CHK-KBS-FAILED', priority: 'high', key: `kbs_failed:${g.id}`, message: 'The KBS report failed. Report the guest by hand.', reason: { checkinId: g.checkin_id, guestId: g.id } });
      });
      throw e;
    }
  });
  registerHandler('checkin.checkout', async (job: Job) => {
    const hotelId = job.hotel_id!;
    const ck = (await tx(db, [hotelId], (c) => c.query(`select id, pin_code_ref from checkin where reservation_id = $1`, [job.payload.reservationId]))).rows[0];
    if (!ck) return;
    const lock = await connection(db, hotelId, 'lock');
    if (lock && ck.pin_code_ref) {
      const p = getProvider<AccessControl>('lock', lock.provider);
      await call(db, lock as any, 'revokeCode', async () => p.revokeCode(await ctxFor(db, lock, `revoke:${ck.id}`), ck.pin_code_ref));
    }
    const conn = await connection(db, hotelId, 'kbs');
    const guests = (await tx(db, [hotelId], (c) => c.query(`select id from checkin_guest where checkin_id = $1 and kbs_status = 'sent' and kbs_out_at is null`, [ck.id]))).rows;
    for (const x of guests) {
      const { g, guest } = await tx(db, [hotelId], (c) => kbsGuest(c, x.id));
      if (conn && guest) {
        const kbs = getProvider<KbsReporter>('kbs', conn.provider);
        await call(db, conn as any, 'reportCheckOut', async () => kbs.reportCheckOut(await ctxFor(db, conn, `out:${g.id}`), { submissionRef: g.kbs_ref, guest, checkOutAt: new Date() }));
      }
      await tx(db, [hotelId], (c) => c.query(`update checkin_guest set kbs_out_at = now() where id = $1`, [x.id]));
    }
    await tx(db, [hotelId], async (c) => {
      await c.query(`update checkin set status = 'checked_out', pin_code_encrypted = null, updated_at = now() where id = $1`, [ck.id]);
      await logEvent(c, hotelId, ck.id, 'checked_out', { revoked: !!ck.pin_code_ref });
    });
  });
}

/** Worker tick: door codes that became due (arrival day 14:00) */
export async function issueDuePins(db: Db) {
  const due = (await db.query(`select ck.id, ck.hotel_id from checkin ck join reservation r on r.id = ck.reservation_id join hotel h on h.id = r.hotel_id
    join hotel_module hm on hm.hotel_id = ck.hotel_id and hm.module = 'self_checkin'
    where ck.status = 'approved' and ck.pin_code_ref is null and now() >= ((r.check_in + ${PIN_TIMES}) at time zone h.time_zone) and r.check_out > (now() at time zone h.time_zone)::date`)).rows;
  let n = 0;
  for (const d of due) if (await issuePinIfDue(db, d.hotel_id, d.id)) n++;
  return n;
}

// ---------------------------------------------------------------- messages
const TEXT: Record<string, Record<'tr' | 'en', (p: Record<string, string>) => string>> = {
  checkin_link: {
    tr: (p) => `Merhaba ${p.name}, ${p.hotel} için girişinizi önceden tamamlayın: ${p.link}\nKimliğinizi doğrulayın; giriş günü kapı kodunuz bu numaraya gelecek.`,
    en: (p) => `Hello ${p.name}, complete your check-in for ${p.hotel} in advance: ${p.link}\nVerify your ID; your door code arrives here on the arrival day.`,
  },
  door_code: {
    tr: (p) => `Hoş geldiniz ${p.name}! ${p.hotel} · Oda ${p.room} kapı kodunuz: ${p.code}\nGeçerlilik: ${p.from} – ${p.to}. Kodu kilidin ekranına girin.`,
    en: (p) => `Welcome ${p.name}! ${p.hotel} · Room ${p.room} door code: ${p.code}\nValid: ${p.from} – ${p.to}. Enter the code on the lock.`,
  },
};

/** "12 Ara 14:00" in the hotel's time zone */
const local = (d: Date | string, tz: string) => new Intl.DateTimeFormat('tr-TR', { timeZone: tz, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(d));
const mask = (to: string) => (to.includes('@') ? to.replace(/^(.).*(@.*)$/, '$1•••$2') : to.replace(/.(?=.{3})/g, '•'));

/** Sends through the messaging provider; we keep the template and a masked number only (the text may hold a link or a code) */
export async function sendMessage(db: Db, hotelId: string, reservationId: string, template: keyof typeof TEXT, params: Record<string, string>) {
  const conn = await connection(db, hotelId, 'messaging');
  const r = (await tx(db, [hotelId], (c) => c.query('select guest_phone, guest_email from reservation where id = $1', [reservationId]))).rows[0];
  const to: string = r?.guest_phone ?? r?.guest_email ?? '';
  const channel = r?.guest_phone ? 'whatsapp' : r?.guest_email ? 'email' : 'whatsapp';
  const id = (await tx(db, [hotelId], (c) => c.query(`insert into guest_message (hotel_id, reservation_id, channel, template, to_masked) values ($1,$2,$3,$4,$5) returning id`,
    [hotelId, reservationId, channel, template, to ? mask(to) : '—']))).rows[0].id;
  if (!conn) return false;
  try {
    const p = getProvider<MessagingProvider>('messaging', conn.provider);
    await call(db, conn as any, 'send', async () => p.send(await ctxFor(db, conn, `msg:${id}`), { to, channel, template, locale: 'tr', text: TEXT[template].tr(params) }));
    await tx(db, [hotelId], (c) => c.query(`update guest_message set status = 'sent' where id = $1`, [id]));
    return true;
  } catch {
    await tx(db, [hotelId], (c) => c.query(`update guest_message set status = 'failed' where id = $1`, [id]));
    return false;
  }
}
