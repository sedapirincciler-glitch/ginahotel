/** Emails to guests and to the GinaHotel team (ADR-012, E-05, E-06). Queued in the caller's transaction. */
import type { Tx } from '../../db.js';
import { guestLocale, isEmailOn, queueEmail, teamEmail } from './email.js';

/** Booking engine: the guest's confirmation once the reservation is confirmed (paid, or pay at the hotel) */
export async function queueBookingConfirmation(c: Tx, hotelId: string, reservationId: string) {
  if (!isEmailOn()) return false;
  const r = (await c.query(`select r.id, r.guest_name, r.guest_email, r.guest_phone, r.check_in::text, r.check_out::text, r.total::text, r.currency, h.name hotel,
      coalesce(to_char(p.check_in_from, 'HH24:MI'), '14:00') cin, coalesce(to_char(p.check_out_until, 'HH24:MI'), '11:00') cout, concat_ws(', ', p.address, p.city) address,
      (select string_agg(distinct rt.name, ', ') from reservation_room rr join room_type rt on rt.id = rr.room_type_id where rr.reservation_id = r.id) room_type,
      (select sum(rr.adults + rr.children)::int from reservation_room rr where rr.reservation_id = r.id) guests,
      (select coalesce(sum(amount), 0)::text from payment where reservation_id = r.id and status in ('captured', 'authorized')) paid,
      exists (select 1 from hotel_module m where m.hotel_id = h.id and m.module = 'self_checkin') self_checkin
    from reservation r join hotel h on h.id = r.hotel_id left join property_profile p on p.hotel_id = h.id where r.id = $1`, [reservationId])).rows[0];
  if (!r?.guest_email) return false;
  await queueEmail(c, { template: 'booking_confirmation', locale: guestLocale(r.guest_phone, r.guest_email), to: { email: r.guest_email, name: r.guest_name ?? undefined },
    params: { name: r.guest_name ?? '', hotel: r.hotel, check_in: r.check_in, check_out: r.check_out, check_in_from: r.cin, check_out_until: r.cout, room_type: r.room_type ?? '',
      guests: String(r.guests ?? 1), total: r.total, paid: r.paid, currency: r.currency, address: r.address ?? '', self_checkin: r.self_checkin ? '1' : '0', ref: r.id.slice(0, 8).toUpperCase() },
    idempotencyKey: `booking-confirmed:${reservationId}`, hotelId });
  return true;
}

/** Self check-in: the link also by email when the guest gave an address (the link is stored encrypted, E-02) */
export async function queueCheckinLinkEmail(c: Tx, hotelId: string, reservationId: string, link: string, sentAt: string) {
  if (!isEmailOn()) return false;
  const r = (await c.query(`select r.guest_name, r.guest_email, r.guest_phone, h.name hotel from reservation r join hotel h on h.id = r.hotel_id where r.id = $1`, [reservationId])).rows[0];
  if (!r?.guest_email) return false;
  await queueEmail(c, { template: 'checkin_link', locale: guestLocale(r.guest_phone, r.guest_email), to: { email: r.guest_email, name: r.guest_name ?? undefined },
    params: { name: r.guest_name ?? '', hotel: r.hotel }, secretParams: { link }, idempotencyKey: `checkin-link:${reservationId}:${sentAt}`, hotelId });
  return true;
}

/** K-21 / K-36: a consulting request reaches the GinaHotel team (TEAM_EMAIL) */
export async function queueConsultingEmail(c: Tx, hotelId: string, requestId: string) {
  const to = teamEmail();
  if (!isEmailOn() || !to) return false;
  const r = (await c.query(`select q.topic, q.phone, q.preferred_time, q.message, h.name hotel, u.name, u.email from consulting_request q join hotel h on h.id = q.hotel_id
    left join app_user u on u.id = q.created_by where q.id = $1`, [requestId])).rows[0];
  await queueEmail(c, { template: 'consulting_request', locale: 'tr', to: { email: to, name: 'GinaHotel' },
    params: { hotel: r.hotel, topic: r.topic, user: [r.name, r.email].filter(Boolean).join(' · '), phone: r.phone ?? '', when: r.preferred_time ?? '', message: r.message ?? '' },
    idempotencyKey: `consulting:${requestId}`, hotelId });
  return true;
}
