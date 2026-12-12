/**
 * Guest chat (ADR-024). The guest writes from the check-in link; the assistant answers from the hotel's own facts
 * (Tesisim), turns requests and problems into tasks, and hands over to the team when it cannot answer. Rules:
 *  GC-01 The assistant only uses the facts it is given (Tesisim); it never invents. No answer → handover to staff.
 *  GC-02 A request or a problem becomes a task (T-05) at once; the guest is told it was passed on.
 *  GC-03 Wi-Fi password and the house manual are facts only after the door code was sent (P-04).
 *  GC-04 Once staff have replied, the conversation is theirs: the assistant stays quiet until staff hand it back.
 *  GC-05 At most 30 guest messages an hour per conversation; the link works until the day after check-out.
 *  GC-06 With no assistant provider connected, or the hotel's assistant turned off, every message goes to staff with
 *        a short automatic acknowledgement.
 *  GC-07 Messages are personal data: deleted 90 days after check-out (KVKK); never sent to the provider beyond the
 *        last 10 turns of this conversation.
 */
import { createHash } from 'node:crypto';
import { tx, type Db, type Tx } from '../../db.js';
import { get as getProvider } from '../../integration/registry.js';
import type { AssistantReply, AssistantTurn, GuestAssistant, GuestFacts } from '../../integration/contracts/guest-assistant.js';
import { guestInfo } from '../property/property.js';
import { guestRequest } from '../tasks/tasks.js';
import { openAlert } from '../pms/reservations.js';

export class ChatError extends Error {
  constructor(public code: 'not_found' | 'rate_limited' | 'invalid_request', message: string) { super(message); }
}
const MAX_PER_HOUR = 30, HISTORY = 10, KEEP_DAYS = 90;

async function byToken(db: Db, token: string) {
  const r = (await db.query(`select ck.id, ck.hotel_id, ck.reservation_id, ck.pin_sent_at is not null stay, r.guest_name from checkin ck join reservation r on r.id = ck.reservation_id
    where ck.token_hash = $1 and r.check_out >= (now() at time zone 'UTC')::date - 1`, [createHash('sha256').update(token ?? '').digest('hex')])).rows[0];
  if (!r) throw new ChatError('not_found', 'The link is not valid or has expired');
  return r as { id: string; hotel_id: string; reservation_id: string; stay: boolean; guest_name: string | null };
}

/** GC-01, GC-03: the sentences the assistant may use. */
export async function facts(c: Tx, hotelId: string, locale: 'tr' | 'en', stay: boolean): Promise<GuestFacts> {
  const hotel = (await c.query(`select name from hotel where id = $1`, [hotelId])).rows[0].name as string;
  const i = await guestInfo(c, hotelId, locale, stay);
  const tr = locale === 'tr';
  const f: Record<string, string> = {};
  if (i) {
    const a: string[] = i.amenities ?? [];
    if (i.breakfast) f.breakfast = tr ? `Kahvaltı her gün ${i.breakfast} arasında.` : `Breakfast is served ${i.breakfast} every day.`;
    else if (!a.includes('breakfast')) f.breakfast = tr ? 'Otelimizde kahvaltı servisi yok.' : 'We do not serve breakfast.';
    if (i.check_out_until) f.check_out = tr ? `Çıkış saati en geç ${i.check_out_until}.` : `Check-out is by ${i.check_out_until}.`;
    if (i.check_in_from) f.check_in = tr ? `Giriş ${i.check_in_from}'den itibaren.` : `Check-in is from ${i.check_in_from}.`;
    f.parking = a.includes('parking') ? (tr ? 'Otelde otopark var.' : 'There is parking at the hotel.') : (tr ? 'Otelde otopark yok.' : 'The hotel has no parking.');
    f.pool = a.includes('pool') ? (tr ? 'Otelde havuz var.' : 'There is a pool.') : (tr ? 'Otelde havuz yok.' : 'There is no pool.');
    if (i.quiet) f.quiet = tr ? `Sessiz saatler ${i.quiet}.` : `Quiet hours are ${i.quiet}.`;
    f.pets = i.rules.pets_allowed ? (tr ? 'Evcil hayvan kabul ediyoruz.' : 'Pets are welcome.') : (tr ? 'Evcil hayvan kabul edilmiyor.' : 'Pets are not allowed.');
    f.smoking = i.rules.smoking_allowed ? (tr ? 'Belirli alanlarda sigara içilebilir.' : 'Smoking is allowed in some areas.') : (tr ? 'Otelin kapalı alanlarında sigara içilmiyor.' : 'Smoking is not allowed indoors.');
    if (i.address) f.address = (tr ? `Adresimiz: ${i.address}${i.city ? ', ' + i.city : ''}.` : `Our address: ${i.address}${i.city ? ', ' + i.city : ''}.`) + (i.directions ? ' ' + i.directions : '');
    if (i.phone) f.phone = tr ? `Otelin telefonu: ${i.phone}.` : `The hotel's phone: ${i.phone}.`;
    if (a.length) f.amenities = (tr ? 'Otel olanakları: ' : 'Facilities: ') + a.map((k) => AMENITY[locale][k] ?? k).join(', ') + '.';
    if (stay && i.wifi) f.wifi = tr ? `Wi-Fi ağı: ${i.wifi.name}${i.wifi.password ? `, şifre: ${i.wifi.password}` : ''}.` : `Wi-Fi network: ${i.wifi.name}${i.wifi.password ? `, password: ${i.wifi.password}` : ''}.`;
    else if (!stay && a.includes('wifi')) f.wifi = tr ? 'Wi-Fi bilgisi kapı kodunuzla birlikte bu sayfada görünecek.' : 'The Wi-Fi details appear on this page together with your door code.';
    if (stay && i.house_manual) f.house_manual = i.house_manual;
  }
  return { hotel, locale, facts: f };
}
const AMENITY: Record<'tr' | 'en', Record<string, string>> = {
  tr: { wifi: 'Wi-Fi', parking: 'otopark', pool: 'havuz', breakfast: 'kahvaltı', air_conditioning: 'klima', garden: 'bahçe', terrace: 'teras', bar: 'bar', restaurant: 'restoran', spa: 'spa', gym: 'spor salonu',
    beach_access: 'plaj erişimi', sea_view: 'deniz manzarası', airport_shuttle: 'havalimanı transferi', bike_rental: 'bisiklet kiralama', ev_charging: 'elektrikli araç şarjı', laundry: 'çamaşırhane', elevator: 'asansör',
    accessible: 'engelli erişimi', family_rooms: 'aile odaları', luggage_storage: 'bagaj saklama', non_smoking: 'sigarasız alanlar' },
  en: { air_conditioning: 'air conditioning', beach_access: 'beach access', sea_view: 'sea view', airport_shuttle: 'airport shuttle', bike_rental: 'bike rental', ev_charging: 'EV charging',
    family_rooms: 'family rooms', luggage_storage: 'luggage storage', non_smoking: 'non-smoking areas', gym: 'gym' },
};

async function assistant(c: Tx, hotelId: string): Promise<GuestAssistant | null> {
  const on = (await c.query(`select chat_assistant from hotel where id = $1`, [hotelId])).rows[0]?.chat_assistant;
  if (!on) return null;
  const conn = (await c.query(`select provider from integration_connection where hotel_id = $1 and domain = 'llm' and status = 'active' order by created_at desc limit 1`, [hotelId])).rows[0];
  if (!conn) return null;
  try { return getProvider<GuestAssistant>('llm', conn.provider); } catch { return null; }
}

async function conversationFor(c: Tx, k: { id: string; hotel_id: string; reservation_id: string }, locale: 'tr' | 'en') {
  return (await c.query(`insert into conversation (hotel_id, checkin_id, reservation_id, locale) values ($1,$2,$3,$4)
    on conflict (checkin_id) do update set locale = excluded.locale returning id, status`, [k.hotel_id, k.id, k.reservation_id, locale])).rows[0] as { id: string; status: 'assistant' | 'staff' };
}

const thread = async (c: Tx, conversationId: string) =>
  (await c.query(`select m.id, m.sender, m.text, m.intent, m.used, m.task_id, m.created_at, u.name staff_name from chat_message m left join app_user u on u.id = m.user_id
    where m.conversation_id = $1 order by m.id`, [conversationId])).rows;

/** The guest's side: send a message, get the conversation back. */
export async function guestSend(db: Db, token: string, text: string, locale: 'tr' | 'en') {
  const k = await byToken(db, token);
  const body = text.trim();
  if (!body || body.length > 1000) throw new ChatError('invalid_request', 'Write 1 to 1000 characters');
  // the provider is called inside the transaction: a stand-in answers at once; a real one is bounded by its timeout
  return tx(db, [k.hotel_id], async (c) => {
    const conv = await conversationFor(c, k, locale);
    const n = (await c.query(`select count(*)::int n from chat_message where conversation_id = $1 and sender = 'guest' and created_at > now() - interval '1 hour'`, [conv.id])).rows[0].n;
    if (n >= MAX_PER_HOUR) throw new ChatError('rate_limited', 'Too many messages; please call the hotel');
    await c.query(`insert into chat_message (hotel_id, conversation_id, sender, text) values ($1,$2,'guest',$3)`, [k.hotel_id, conv.id, body]);
    await c.query(`update conversation set last_message_at = now(), unread = unread + 1 where id = $1`, [conv.id]);
    const tr = locale === 'tr';
    if (conv.status === 'staff') return guestThread(c, conv.id);   // GC-04
    const a = await assistant(c, k.hotel_id);
    let reply: AssistantReply;
    if (!a) {
      reply = { intent: 'handoff', used: [], answer: tr ? 'Mesajınız ekibimize iletildi; buradan yanıt verecekler.' : 'Your message has been passed to our team; they will reply here.' };   // GC-06
    } else {
      const history: AssistantTurn[] = (await c.query(`select sender "from", text from (select sender, text, id from chat_message where conversation_id = $1 order by id desc limit $2) x order by id`, [conv.id, HISTORY + 1])).rows.slice(0, -1);
      try { reply = await a.reply({ facts: await facts(c, k.hotel_id, locale, k.stay), history, message: body }); }
      catch { reply = { intent: 'handoff', used: [], answer: tr ? 'Şu an yanıt veremiyorum; mesajınızı ekibe iletiyorum.' : "I can't answer right now; I'm passing your message to the team." }; }
      // GC-01: an answer must rest on given facts unless it is a handover, smalltalk or a task confirmation
      if (reply.intent === 'info' && !reply.used.length) reply = { intent: 'handoff', used: [], answer: tr ? 'Bunu ekibimize soruyorum; buradan yanıt verecekler.' : "Let me ask our team; they'll reply here." };
    }
    let taskId: string | null = null;
    if (reply.task) taskId = await guestRequest(c, k.hotel_id, k.reservation_id, reply.task.text.slice(0, 1000), reply.task.category);   // GC-02
    await c.query(`insert into chat_message (hotel_id, conversation_id, sender, text, intent, used, task_id) values ($1,$2,'assistant',$3,$4,$5,$6)`,
      [k.hotel_id, conv.id, reply.answer.slice(0, 2000), reply.intent, reply.used, taskId]);
    if (reply.intent === 'handoff') {
      await c.query(`update conversation set status = 'staff' where id = $1`, [conv.id]);
      await openAlert(c, { hotelId: k.hotel_id, rule: 'CHT-HANDOFF', priority: 'medium', key: `chat:${conv.id}`, message: 'A guest is waiting for a reply in the chat.', reason: { conversationId: conv.id, reservationId: k.reservation_id } });
    } else {
      // answered by the assistant: staff do not need to read it
      await c.query(`update conversation set unread = 0 where id = $1`, [conv.id]);
    }
    return guestThread(c, conv.id);
  });
}

async function guestThread(c: Tx, conversationId: string) {
  const conv = (await c.query(`select status from conversation where id = $1`, [conversationId])).rows[0];
  return { status: conv.status, messages: (await thread(c, conversationId)).map((m) => ({ id: m.id, sender: m.sender, text: m.text, at: m.created_at, staff_name: m.sender === 'staff' ? (m.staff_name ?? '').split(' ')[0] : undefined })) };
}

export async function guestRead(db: Db, token: string) {
  const k = await byToken(db, token);
  return tx(db, [k.hotel_id], async (c) => {
    const conv = (await c.query(`select id from conversation where checkin_id = $1`, [k.id])).rows[0];
    return conv ? guestThread(c, conv.id) : { status: 'assistant', messages: [] };
  });
}

// ---------------------------------------------------------------- staff side
export async function conversations(c: Tx, hotelId: string) {
  return (await c.query(`select cv.id, cv.status, cv.unread, cv.last_message_at, cv.locale, r.guest_name, r.check_in::text check_in, r.check_out::text check_out, r.id reservation_id,
      (select string_agg(ro.number, ', ') from reservation_room rr join room ro on ro.id = rr.room_id where rr.reservation_id = r.id) room,
      (select text from chat_message m where m.conversation_id = cv.id order by id desc limit 1) last_text
    from conversation cv join reservation r on r.id = cv.reservation_id where cv.hotel_id = $1 order by (cv.status = 'staff' and cv.unread > 0) desc, cv.last_message_at desc limit 200`, [hotelId])).rows;
}
export async function staffThread(c: Tx, hotelId: string, id: string) {
  const cv = (await c.query(`select id, status, locale, reservation_id from conversation where id = $1 and hotel_id = $2`, [id, hotelId])).rows[0];
  if (!cv) throw new ChatError('not_found', 'Not found');
  await c.query(`update conversation set unread = 0 where id = $1`, [id]);
  return { ...cv, messages: await thread(c, id) };
}
/** GC-04: a staff reply takes the conversation over. */
export async function staffReply(c: Tx, hotelId: string, id: string, text: string, userId: string) {
  const body = text.trim();
  if (!body || body.length > 2000) throw new ChatError('invalid_request', 'Write 1 to 2000 characters');
  const r = await c.query(`update conversation set status = 'staff', unread = 0, last_message_at = now() where id = $1 and hotel_id = $2`, [id, hotelId]);
  if (!r.rowCount) throw new ChatError('not_found', 'Not found');
  await c.query(`insert into chat_message (hotel_id, conversation_id, sender, text, user_id) values ($1,$2,'staff',$3,$4)`, [hotelId, id, body, userId]);
  await c.query(`update alert set status = 'closed' where hotel_id = $1 and dedupe_key = $2 and status = 'open'`, [hotelId, `chat:${id}`]);
  return staffThread(c, hotelId, id);
}
export async function handBack(c: Tx, hotelId: string, id: string) {
  const r = await c.query(`update conversation set status = 'assistant', unread = 0 where id = $1 and hotel_id = $2`, [id, hotelId]);
  if (!r.rowCount) throw new ChatError('not_found', 'Not found');
  await c.query(`update alert set status = 'closed' where hotel_id = $1 and dedupe_key = $2 and status = 'open'`, [hotelId, `chat:${id}`]);
  return staffThread(c, hotelId, id);
}
export async function setAssistant(c: Tx, hotelId: string, on: boolean) {
  await c.query(`update hotel set chat_assistant = $2 where id = $1`, [hotelId, on]);
  const conn = (await c.query(`select provider, name from integration_connection where hotel_id = $1 and domain = 'llm' and status = 'active' order by created_at desc limit 1`, [hotelId])).rows[0];
  return { assistant: on, provider: conn?.name ?? null };
}
export async function chatSettings(c: Tx, hotelId: string) {
  const on = (await c.query(`select chat_assistant from hotel where id = $1`, [hotelId])).rows[0].chat_assistant;
  const conn = (await c.query(`select name from integration_connection where hotel_id = $1 and domain = 'llm' and status = 'active' order by created_at desc limit 1`, [hotelId])).rows[0];
  return { assistant: on, provider: conn?.name ?? null };
}

/** GC-07: worker, once an hour is plenty. */
export async function purgeOldChats(db: Db) {
  const hotels = (await db.query(`select distinct hotel_id from conversation`)).rows.map((r) => r.hotel_id as string);
  let n = 0;
  for (const h of hotels) n += await tx(db, [h], async (c) => (await c.query(`delete from conversation cv using reservation r where r.id = cv.reservation_id and cv.hotel_id = $1
    and r.check_out < (now() at time zone 'UTC')::date - $2::int`, [h, KEEP_DAYS])).rowCount ?? 0);
  return n;
}
