/**
 * Starts the demo: migrations, adapters (fake channel manager, fake payment provider) and a sample hotel.
 * Everything below is sample data, made up for the demo.
 */
import type { PGlite } from '@electric-sql/pglite';
import { tx } from '../../../src/db.js';
import { register } from '../../../src/integration/registry.js';
import { registerAdapter } from '../../../src/modules/channel/registry.js';
import { fakeAdapter, type FakeState } from '../../../src/modules/channel/adapters/fake.js';
import { fakePaymentProvider, newFakePaymentState } from '../../../src/integration/adapters/fake-payment.js';
import * as setup from '../../../src/modules/pms/setup.js';
import * as ops from '../../../src/modules/pms/operations.js';
import { ensureFolio, postLine } from '../../../src/modules/folio/folio.js';
import { hold, startPayment } from '../../../src/modules/booking/engine.js';
import { completeFakePayment } from '../../../src/integration/adapters/fake-payment.js';
import { receivePaymentWebhook } from '../../../src/modules/booking/engine.js';
import { pgliteDb, migrateInBrowser } from './pglite-db.js';
import { handle, type DemoContext } from './server.js';
import { seedHistory } from './history.js';
import * as ck from '../../../src/modules/checkin/checkin.js';
import * as tk from '../../../src/modules/tasks/tasks.js';
import * as fin from '../../../src/modules/finance/finance.js';
import * as falerts from '../../../src/modules/finance/alerts.js';
import * as rev from '../../../src/modules/revenue/revenue.js';
import { fakeRateShopper } from '../../../src/integration/adapters/fake-rate-shopper.js';
import { fakeLlm } from '../../../src/integration/adapters/fake-guest-assistant.js';
import * as rv from '../../../src/modules/reviews/reviews.js';
import * as chat from '../../../src/modules/guestchat/chat.js';
import { runDueJobs } from '../../../src/integration/jobs.js';
import { fakeEmailProvider, newFakeEmailState } from '../../../src/integration/adapters/fake-email.js';
import { registerEmailJobs, setEmailOn } from '../../../src/modules/notify/email.js';
import * as prop from '../../../src/modules/property/property.js';
import * as ws from '../../../src/modules/website/website.js';
import { fakeIdentity, fakeKbs, fakeLock, fakeMessaging, newFakeIdentityState, newFakeKbsState, newFakeLockState, newFakeMessagingState, completeFakeIdentity } from '../../../src/integration/adapters/fake-checkin.js';
import type { BookingEvent } from '../../../src/modules/channel/types.js';

export const addDays = (d: string, n: number) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

export async function bootDemo(pg: PGlite, migrations: [string, string][], onStep: (s: string) => void = () => {}) {
  onStep('schema');
  await migrateInBrowser(pg, migrations);
  const db = pgliteDb(pg);

  const channelState: FakeState = { roomTypes: [], ratePlans: [], pushes: [], queue: [], acked: [] };
  const paymentState = newFakePaymentState();
  try { registerAdapter('fake', () => fakeAdapter(channelState)); } catch { /* already registered (reset) */ }
  const ci = { identity: newFakeIdentityState(), lock: newFakeLockState(), kbs: newFakeKbsState(), messaging: newFakeMessagingState(), email: newFakeEmailState() };
  // email (ADR-012): the demo's outbox is shown on the "Guest phone" page
  const mailCfg = { provider: 'fake', from: 'Alaçatı Taş Konak <rezervasyon@ginahotel.com>', appUrl: 'https://app.ginahotel.com' };
  setEmailOn(mailCfg, { TEAM_EMAIL: 'ekip@ginahotel.com' } as any);
  registerEmailJobs(fakeEmailProvider(ci.email), mailCfg);
  const reg = (domain: string, name: string, make: () => unknown) => { try { register({ domain, provider: 'fake', name, credentialFields: [], hasSandbox: true, dataLocation: 'abroad' } as any, make); } catch { /* already registered */ } };
  reg('competitor_rates', 'Örnek fiyat sağlayıcısı (demo)', () => fakeRateShopper());
  reg('llm', 'Örnek yapay zekâ (demo)', () => fakeLlm());
  reg('identity_verification', 'Kimlik doğrulama (Sumsub gibi)', () => fakeIdentity(ci.identity));
  reg('lock', 'Kilit (Seam gibi)', () => fakeLock(ci.lock));
  reg('kbs', 'KBS (Bulut KBS gibi)', () => fakeKbs(ci.kbs));
  reg('messaging', 'WhatsApp / SMS', () => fakeMessaging(ci.messaging));
  try { register({ domain: 'payment', provider: 'fake', name: 'Demo payment', credentialFields: [], hasSandbox: true, dataLocation: 'TR' } as any, () => fakePaymentProvider(paymentState)); } catch { /* idem */ }

  onStep('hotel');
  const hotelId = (await db.query(
    `insert into hotel (name, room_count, reporting_currency, vat_rate, accommodation_tax_rate, time_zone) values ('Alaçatı Taş Konak', 12, 'EUR', 0.10, 0.02, 'Europe/Istanbul') returning id`)).rows[0].id as string;
  const userId = (await db.query(`insert into app_user (email, name, totp_enabled) values ('demo@ginahotel.com', 'Cenk', true) returning id`)).rows[0].id as string;
  await db.query(`insert into membership (user_id, hotel_id, role) values ($1, $2, 'owner')`, [userId, hotelId]);
  const today = (await db.query(`select (now() at time zone 'Europe/Istanbul')::date::text d`)).rows[0].d as string;

  const ids = await tx(db, [hotelId], async (c) => {
    const types = [
      { code: 'STD', name: 'Standart Oda', a: 2, ch: 0, rooms: ['101', '102', '103', '104', '105'], base: 110 },
      { code: 'DLX', name: 'Deluxe Bahçe', a: 2, ch: 1, rooms: ['201', '202', '203', '204'], base: 155 },
      { code: 'SUI', name: 'Taş Suit', a: 3, ch: 1, rooms: ['301', '302', '303'], base: 235 },
    ];
    const out: Record<string, { type: string; flex: string; nr: string; rooms: string[] }> = {};
    for (const t of types) {
      const type = await setup.createRoomType(c, hotelId, { code: t.code, name: t.name, adultCapacity: t.a, childCapacity: t.ch });
      const rooms: string[] = [];
      for (const n of t.rooms) rooms.push(await setup.createRoom(c, hotelId, { roomTypeId: type, number: n }));
      const flex = await setup.createRatePlan(c, hotelId, { roomTypeId: type, code: `${t.code}-FLEX`, name: 'Esnek', currency: 'EUR', refundable: true, prepaymentRatio: 0.3 });
      const nr = await setup.createRatePlan(c, hotelId, { roomTypeId: type, code: `${t.code}-NR`, name: 'İade edilmez', currency: 'EUR', refundable: false, prepaymentRatio: 1 });
      const from = addDays(today, -40), to = addDays(today, 180);
      await setup.setRates(c, hotelId, flex, { from, to, price: String(t.base) });
      await setup.setRates(c, hotelId, flex, { from, to, weekdays: [5, 6], price: String(Math.round(t.base * 1.2)) });
      await setup.setRates(c, hotelId, nr, { from, to, price: String(Math.round(t.base * 0.9)) });
      await setup.setRates(c, hotelId, nr, { from, to, weekdays: [5, 6], price: String(Math.round(t.base * 1.2 * 0.9)) });
      out[t.code] = { type, flex, nr, rooms };
    }
    // New Year's Eve: minimum 2 nights
    await setup.setRates(c, hotelId, out.SUI.flex, { from: addDays(today, 19), to: addDays(today, 20), minStay: 2 });

    const channel = (await c.query(`insert into integration_connection (hotel_id, domain, provider, name) values ($1,'channel_manager','fake','Kanal yöneticisi (simülatör)') returning id`, [hotelId])).rows[0].id;
    const payment = (await c.query(`insert into integration_connection (hotel_id, domain, provider, name) values ($1,'payment','fake','Demo ödeme') returning id`, [hotelId])).rows[0].id;
    for (const [code, v] of Object.entries(out)) {
      await c.query(`insert into channel_mapping (connection_id, hotel_id, kind, internal_id, external_id) values ($1,$2,'room_type',$3,$4), ($1,$2,'rate_plan',$5,$6), ($1,$2,'rate_plan',$7,$8)`,
        [channel, hotelId, v.type, `RT-${code}`, v.flex, `RP-${code}-FLEX`, v.nr, `RP-${code}-NR`]);
    }
    const conn = async (domain: string, name: string) => (await c.query(`insert into integration_connection (hotel_id, domain, provider, name) values ($1,$2,'fake',$3) returning id`, [hotelId, domain, name])).rows[0].id as string;
    const identity = await conn('identity_verification', 'Kimlik doğrulama (demo)');
    const lock = await conn('lock', 'Kapı kilitleri (demo)');
    await conn('kbs', 'KBS (demo)');
    await conn('messaging', 'WhatsApp (demo)');
    for (const v of Object.values(out)) for (const roomId of v.rooms) {
      const no = (await c.query('select number from room where id = $1', [roomId])).rows[0].number;
      const device = `lock-${no}`;
      ci.lock.devices.set(device, { deviceRef: device, kind: 'lock', brand: 'Demo', online: true, batteryPercent: 80 });
      await c.query('insert into lock_device (hotel_id, room_id, connection_id, device_ref) values ($1,$2,$3,$4)', [hotelId, roomId, lock, device]);
    }
    return { types: out, channel, payment, identity, lock };
  });

  const ctx: DemoContext = { db, hotelId, channelConnectionId: ids.channel, paymentConnectionId: ids.payment, channelState, paymentState,
    user: { id: userId, name: 'Cenk', email: 'demo@ginahotel.com' }, locale: 'tr',
    ci: { ...ci, identityConnectionId: ids.identity, lockConnectionId: ids.lock, baseUrl: 'https://app.ginahotel.com' } };
  ck.registerCheckinJobs(db);

  onStep('reservations');
  const T = ids.types;
  // OTA reservations: through the real channel ingest path, like a channel manager webhook
  let n = 0;
  const ota = async (channel: string, code: string, plan: 'FLEX' | 'NR', ci: number, co: number, guest: string, perNight: number, adults = 2) => {
    const nights = co - ci;
    const b: BookingEvent = { externalId: `${channel.slice(0, 3).toUpperCase()}-${48210 + ++n}`, revision: 1, status: 'new', channel,
      arrival: addDays(today, ci), departure: addDays(today, co), currency: 'EUR', total: String(perNight * nights), taxIncluded: true,
      commission: String(Math.round(perNight * nights * (channel === 'booking.com' ? 0.15 : channel === 'expedia' ? 0.18 : 0.03))),
      bookedAt: new Date(Date.now() - (20 + n) * 86400000).toISOString(),
      rooms: [{ remoteRoomTypeId: `RT-${code}`, remoteRatePlanId: `RP-${code}-${plan}`, adults, children: 0 }],
      guest: { name: guest }, payment: { collectedBy: channel === 'airbnb' || plan === 'NR' ? 'ota' : 'hotel' } };
    const r = await handle(ctx, 'POST', '/demo/channel/send', { booking: b, event_id: `ev-seed-${n}` });
    return r.body.reservation_id as string;
  };
  const manual = async (code: string, ci: number, co: number, guest: string, channel: string, adults = 2) => {
    const r = await handle(ctx, 'POST', `/v1/hotels/${hotelId}/reservations`, { check_in: addDays(today, ci), check_out: addDays(today, co),
      room_type_id: T[code].type, rate_plan_id: T[code].flex, adults, children: 0, channel, guest: { name: guest } });
    if (r.status !== 201) throw new Error(`seed manual: ${JSON.stringify(r.body)}`);
    return r.body.id as string;
  };
  const web = async (code: string, ci: number, co: number, guest: string, plan: 'flex' | 'nr' = 'flex') => {
    const h = await hold(db, hotelId, { checkIn: addDays(today, ci), checkOut: addDays(today, co), adults: 2, children: 0, roomTypeId: T[code].type,
      ratePlanId: T[code][plan], guest: { name: guest, email: 'guest@example.com' }, idempotencyKey: `seed-web-${ci}-${guest}` });
    const p = await startPayment(db, h.id, h.guestToken!, 'https://demo.ginahotel.com/thanks');
    const pid = (await db.query('select provider_payment_id from payment where id = $1', [p.paymentId])).rows[0].provider_payment_id;
    const w = completeFakePayment(paymentState, pid, 'captured');
    await receivePaymentWebhook(db, ids.payment, w.body, w.headers);
    return h.id;
  };
  const assign = async (resId: string, roomNo: string) => tx(db, [hotelId], async (c) => {
    const line = (await c.query('select id from reservation_room where reservation_id = $1 limit 1', [resId])).rows[0].id;
    const room = (await c.query('select id from room where number = $1 and hotel_id = $2', [roomNo, hotelId])).rows[0].id;
    await ops.assignRoom(c, hotelId, resId, line, room);
  });
  /** A stay already in progress or finished: the desk did check-in (and check-out) on earlier days */
  const markStay = async (resId: string, out: boolean) => tx(db, [hotelId], async (c) => {
    await c.query(`update reservation set checked_in_at = (check_in + time '14:20') at time zone 'Europe/Istanbul' where id = $1`, [resId]);
    const folio = await ensureFolio(c, hotelId, resId);
    if (out) {
      const bal = (await c.query('select coalesce(sum(amount),0) b from folio_line where folio_id = $1', [folio])).rows[0].b;
      if (Number(bal) > 0) await postLine(c, { hotelId, folioId: folio, kind: 'payment', description: 'POS', amount: Number(bal).toFixed(2), currency: 'EUR', method: 'pos' });
      await c.query(`update reservation set checked_out_at = (check_out + time '11:05') at time zone 'Europe/Istanbul' where id = $1`, [resId]);
      await c.query(`update folio set status = 'closed', closed_at = now() where id = $1`, [folio]);
    }
  });

  // finished stays
  for (const [code, ci, co, g, room] of [['STD', -9, -6, 'Lena Fischer', '101'], ['DLX', -7, -4, 'Ahmet Yıldız', '201'], ['SUI', -6, -3, 'Sophie Martin', '301']] as const) {
    const id = await ota(code === 'SUI' ? 'expedia' : 'booking.com', code, 'FLEX', ci, co, g, code === 'SUI' ? 260 : 150);
    await assign(id, room); await markStay(id, true);
  }
  // in house (checked in), leaving today, leaving later
  const inHouse: [string, number, number, string, string, () => Promise<string>][] = [
    ['STD', -2, 0, 'Jonas Weber', '102', () => ota('booking.com', 'STD', 'FLEX', -2, 0, 'Jonas Weber', 125)],
    ['DLX', -1, 2, 'Elif Arslan', '202', () => manual('DLX', -1, 2, 'Elif Arslan', 'phone')],
    ['SUI', -3, 1, 'Marco Rossi', '302', () => ota('airbnb', 'SUI', 'NR', -3, 1, 'Marco Rossi', 240, 3)],
    ['STD', -1, 3, 'Ayşe Demir', '103', () => ota('booking.com', 'STD', 'FLEX', -1, 3, 'Ayşe Demir', 120)],
  ];
  for (const [, , , , room, make] of inHouse) { const id = await make(); await assign(id, room); await markStay(id, false); }
  // arrivals today (not yet checked in): one assigned, one waiting for a room
  const a1 = await ota('booking.com', 'DLX', 'FLEX', 0, 3, 'Emma Johnson', 175); await assign(a1, '203');
  await web('SUI', 0, 2, 'Can Öztürk', 'nr');
  await manual('STD', 0, 1, 'Burak Şahin', 'walk_in', 1);
  // coming days
  const future: [() => Promise<string>, string | null][] = [
    [() => ota('expedia', 'STD', 'NR', 1, 4, 'Olivia Brown', 105), '104'],
    [() => ota('booking.com', 'DLX', 'NR', 2, 5, 'Mustafa Koç', 150), '201'],
    [() => web('DLX', 3, 6, 'Zeynep Aydın'), '204'],
    [() => ota('booking.com', 'SUI', 'FLEX', 3, 7, 'Thomas Müller', 265), '301'],
    [() => manual('STD', 4, 6, 'Selin Kara', 'phone'), '101'],
    [() => ota('airbnb', 'STD', 'NR', 5, 9, 'Hannah Schmidt', 115), null],
    [() => ota('booking.com', 'DLX', 'FLEX', 6, 8, 'Kerem Polat', 170), '202'],
    [() => web('SUI', 8, 11, 'Deniz Yılmaz'), '303'],
    [() => ota('expedia', 'STD', 'FLEX', 9, 12, 'Lucas Dubois', 120), '102'],
    [() => ota('booking.com', 'SUI', 'FLEX', 19, 21, 'Murat Ateş', 320), '302'],
    [() => ota('booking.com', 'DLX', 'FLEX', 19, 22, 'Anna Kowalski', 210), '203'],
    [() => manual('STD', 19, 21, 'Gizem Er', 'phone'), '103'],
  ];
  for (const [make, room] of future) { const id = await make(); if (room) await assign(id, room); }
  // one cancellation and a room under maintenance
  const cx = await manual('STD', 6, 8, 'İptal Örneği', 'phone');
  await tx(db, [hotelId], (c) => ops.cancelReservation(c, hotelId, cx, 'Guest changed plans', userId));
  await tx(db, [hotelId], async (c) => {
    const room = (await c.query(`select id from room where number = '105' and hotel_id = $1`, [hotelId])).rows[0].id;
    await setup.closeRoom(c, hotelId, { roomId: room, startDate: addDays(today, 2), endDate: addDays(today, 6), reason: 'Banyo tadilatı' });
  });
  // self check-in: links for today's and tomorrow's guests, in different states
  await db.query(`update reservation set guest_phone = '+90 532 000 00 00' where hotel_id = $1 and check_in >= $2::date and check_in <= $3::date`, [hotelId, today, addDays(today, 3)]);
  const byName = async (n: string) => (await tx(db, [hotelId], (c) => c.query('select id from reservation where guest_name = $1', [n]))).rows[0]?.id as string;
  const verify = async (token: string, ordinal: number, outcome: any, given: string, family: string, doc: any = 'passport', nat = 'GBR') => {
    await ck.giveConsent(db, token, ordinal, { privacy: true, biometric: true });
    const s = await ck.startVerification(db, token, ordinal, 'tr');
    const w = completeFakeIdentity(ci.identity, s.session_ref, outcome, { givenName: given, familyName: family, documentType: doc, nationality: nat });
    await ck.receiveIdentityWebhook(db, ids.identity, w.body, w.headers);
  };
  const tokenOf = (link: string) => link.split('#checkin=')[1];
  let emma = '';
  { // Emma: first guest verified, the second has not started
    const l = await ck.sendLink(db, hotelId, await byName('Emma Johnson'), ctx.ci.baseUrl);
    await verify(tokenOf(l.link), 1, 'approved', 'Emma', 'Johnson');
    emma = tokenOf(l.link);
  }
  { // Can: everyone verified: the code goes at 14:00 (or now, from the panel)
    const l = await ck.sendLink(db, hotelId, await byName('Can Öztürk'), ctx.ci.baseUrl);
    await verify(tokenOf(l.link), 1, 'approved', 'Can', 'Öztürk', 'tr_national_id', 'TUR');
    await verify(tokenOf(l.link), 2, 'approved', 'Deniz', 'Öztürk', 'tr_national_id', 'TUR');
  }
  { // Olivia (tomorrow): the face did not match three times: the owner decides
    const l = await ck.sendLink(db, hotelId, await byName('Olivia Brown'), ctx.ci.baseUrl);
    for (let i = 0; i < 3; i++) await verify(tokenOf(l.link), 1, 'low_face_match', 'Olivia', 'Brown');
  }
  // the wizard was finished when the hotel was set up (ADR-017); it can be opened again from the menu
  await db.query(`insert into onboarding (hotel_id, stage, answers, step, completed_at) values ($1, 'operating', $2, 'done', now())`, [hotelId, JSON.stringify({ has_pms: 'none', reception: 'no', uses_otas: true, wants_website: true })]);
  // the website (ADR-019): published, with the engine embedded in the hotel's old site
  await db.query(`insert into hotel_module (hotel_id, module) values ($1, 'website') on conflict do nothing`, [hotelId]);
  await tx(db, [hotelId], async (c) => { await ws.getSettings(c, hotelId); await ws.saveSettings(c, hotelId, { published: true, headline: { tr: 'Alaçatı’da taş evde sakin günler', en: 'Quiet days in a stone house in Alaçatı' }, allowed_domains: ['https://www.taskonak-alacati.com'] }, userId); });
  // the hotel information (ADR-016): mostly filled in, a few gaps to show what is missing
  await tx(db, [hotelId], async (c) => {
    await prop.saveProfile(c, hotelId, {
      description: { tr: 'Alaçatı’nın taş evlerinden birinde 12 odalı butik otel. Bahçede havuz, sabahları ev yapımı kahvaltı; çarşıya 5 dakika yürüme.', en: 'A 12-room boutique hotel in one of Alaçatı’s stone houses. A pool in the garden, home-made breakfast; a 5-minute walk to the bazaar.' },
      address: 'Kemalpaşa Caddesi No. 48', city: 'Alaçatı, Çeşme / İzmir', latitude: 38.2817, longitude: 26.3747, phone: '+90 232 000 00 00', email: 'info@tas-konak.example',
      directions: { tr: 'Çeşme yolundan Alaçatı girişine dönün; otoparkımız Kemalpaşa Caddesi’nin başında, otelin arka kapısındadır.' },
      check_in_from: '14:00', check_out_until: '11:00', breakfast_from: '08:30', breakfast_until: '11:00', quiet_from: '23:00', quiet_until: '08:00',
      children_allowed: true, child_min_age: 7, pets_allowed: false, smoking_allowed: false, events_allowed: false,
      extra_rules: { tr: 'Havuz 09:00–20:00 arası açıktır. Bahçede cam bardak kullanılmaz.', en: 'The pool is open 09:00–20:00. No glass by the pool.' },
      amenities: ['wifi', 'parking', 'pool', 'breakfast', 'air_conditioning', 'garden', 'terrace', 'non_smoking', 'luggage_storage'],
      wifi_name: 'TasKonak-Misafir', wifi_password: 'alacati2026',
      house_manual: { tr: 'Kapı kodu odanızın kilidinde çalışır; çıkışta otomatik iptal olur.\nKlima kumandası komodinin çekmecesinde.\nPlaj havluları resepsiyon dolabında, oda kodunuzla açılır.\nAcil durumda: +90 532 000 00 00 (Cenk).', en: 'Your door code works on your room lock and is cancelled at check-out.\nThe AC remote is in the bedside drawer.\nBeach towels are in the lobby locker; your room code opens it.\nEmergency: +90 532 000 00 00 (Cenk).' },
    }, userId);
    await prop.saveRoomTypeFeatures(c, hotelId, T.STD.type, { size_m2: 22, beds: '1 çift kişilik', view: 'Bahçe', amenities: ['air_conditioning', 'safe', 'kettle', 'hairdryer', 'rain_shower'] });
    await prop.saveRoomTypeFeatures(c, hotelId, T.DLX.type, { size_m2: 30, beds: '1 king ya da 2 tek', view: 'Havuz', amenities: ['air_conditioning', 'minibar', 'safe', 'coffee_machine', 'hairdryer', 'balcony', 'rain_shower'] });
  });
  // tasks and housekeeping (ADR-015): two staff members, today's work, and last week's history for the measures
  {
    const member = async (email: string, name: string) => {
      const id = (await db.query(`insert into app_user (email, name, totp_enabled) values ($1, $2, true) returning id`, [email, name])).rows[0].id as string;
      await db.query(`insert into membership (user_id, hotel_id, role) values ($1, $2, 'staff')`, [id, hotelId]);
      return id;
    };
    const ayse = await member('ayse@demo.ginahotel.com', 'Ayşe Yıldız');
    const mehmet = await member('mehmet@demo.ginahotel.com', 'Mehmet Kaya');
    await db.query('update hotel set hk_stayover_days = 2 where id = $1', [hotelId]);
    const elif = await byName('Elif Arslan');
    await tx(db, [hotelId], async (c) => {
      const rid = async (no: string) => (await c.query('select id from room where number = $1 and hotel_id = $2', [no, hotelId])).rows[0].id as string;
      const at = (days: number, hm: string) => `${addDays(today, days)} ${hm}:00+03`;
      // 203: the previous guest left early; Ayşe is cleaning it for Emma, who arrives today
      await c.query(`update room set hk_status = 'cleaning', hk_updated_at = now() where id = $1`, [await rid('203')]);
      const t1 = await tk.createTask(c, hotelId, { kind: 'checkout_clean', title: 'Oda 203', room_id: await rid('203'), priority: 'high', assigned_to: ayse, due_at: at(0, '14:00') }, null);
      await c.query(`update task set status = 'in_progress', source = 'auto', started_at = now() - interval '25 minutes' where id = $1`, [t1]);
      // 104: dusty after a quiet week; a touch-up before Olivia tomorrow
      await c.query(`update room set hk_status = 'dirty', hk_updated_at = now() where id = $1`, [await rid('104')]);
      await tk.createTask(c, hotelId, { kind: 'touch_up', title: 'Yarın giriş var, toz alınacak', room_id: await rid('104'), assigned_to: ayse, due_at: at(1, '12:00') }, null);
      // repairs: one overdue, one waiting for a person
      await tk.createTask(c, hotelId, { kind: 'maintenance', title: 'Klima su damlatıyor', note: 'Misafir sabah bildirdi; kova kondu.', room_id: await rid('202'), priority: 'urgent', assigned_to: mehmet, due_at: at(0, '09:30') }, null);
      await tk.createTask(c, hotelId, { kind: 'maintenance', title: 'Duş bataryası gevşek', room_id: await rid('302'), assigned_to: null }, null);
      await tk.guestRequest(c, hotelId, elif, 'İki havlu daha rica ediyorum, bir de ütü var mı?', 'request');
      await tk.generateDaily(c, hotelId);
      // last week: finished cleanings and repairs (for the measures)
      const rooms = ['101', '102', '103', '201', '202', '203', '204', '301', '302'];
      for (let d = 1; d <= 7; d++) for (let i = 0; i < 3; i++) {
        const no = rooms[(d * 3 + i) % rooms.length];
        const start = 9 * 60 + 40 * i + d * 3, mins = 22 + ((d * 7 + i * 11) % 18) + (no.startsWith('3') ? 12 : 0);
        const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
        await c.query(`insert into task (hotel_id, room_id, kind, title, status, source, for_date, created_at, started_at, done_at, done_by, assigned_to)
          values ($1,$2,'checkout_clean',$3,'done','auto',$4::date,$5,$6,$7,$8,$8)`,
          [hotelId, await rid(no), `Oda ${no}`, addDays(today, -d), at(-d, hm(start - 30)), at(-d, hm(start)), at(-d, hm(start + mins)), i === 2 ? mehmet : ayse]);
      }
      await c.query(`insert into task (hotel_id, room_id, kind, title, status, source, for_date, created_at, started_at, done_at, done_by, assigned_to)
        values ($1,$2,'maintenance','Duş gideri yavaş akıyor','done','staff',$3::date,$4,$5,$6,$7,$7)`, [hotelId, await rid('302'), addDays(today, -12), at(-12, '10:00'), at(-12, '10:30'), at(-12, '11:40'), mehmet]);
    });
  }
  // the phone shows only what happens from now on
  ci.messaging.sent.length = 0;
  await runDueJobs(db); ci.email.sent.length = 0;

  // last season: stays and the approved budget (performance screen, budget suggestion)
  await seedHistory(db, hotelId, today, T, { STD: 110, DLX: 155, SUI: 235 });
  // actual expenses (ADR-020): entered and closed for the season; last month started but not closed (UYR-05 shows it)
  await tx(db, [hotelId], async (c) => {
    const year = +today.slice(0, 4), lastMonth = +today.slice(5, 7) - 1;
    const plan: Record<string, number[]> = {
      G01: [0, 0, 0, 0, 4100, 5350, 5600, 5750, 5050, 4300, 0, 0], G02: [40, 30, 60, 120, 640, 980, 1240, 1310, 930, 520, 90, 40],
      G03: [640, 610, 590, 720, 1580, 2510, 3300, 3420, 2150, 1180, 640, 0], G05: [0, 0, 2800, 2900, 450, 820, 380, 1250, 600, 520, 1700, 0],
      G08: [0, 0, 650, 1300, 1250, 900, 450, 450, 600, 350, 0, 0], G07: Array(12).fill(350),
    };
    for (let m = 1; m <= lastMonth; m++) {
      const lines = Object.entries(plan).filter(([, v]) => v[m - 1] > 0).map(([code, v]) => ({ code, amount: v[m - 1], currency: 'EUR' as const }));
      if (m === lastMonth) lines.splice(2); // last month: only two lines entered so far
      if (m >= 5 && m <= 10) lines.push({ code: 'R03', amount: 300 + 40 * m, currency: 'EUR' as const });
      await fin.saveActuals(c, hotelId, year, m, lines, 'excel', userId);
      if (m < lastMonth) await fin.setComplete(c, hotelId, year, m, true, userId);
    }
    await falerts.evaluate(c, hotelId);
  });
  // revenue (ADR-021): two competitors with prices for 30 days, a floor and ceiling, today's recommendations, one decided
  await db.query(`insert into hotel_module (hotel_id, module) values ($1, 'revenue') on conflict do nothing`, [hotelId]);
  // a stand-in competitor price provider is connected in the demo, so "scan now" works (K-49: the real one is to be chosen)
  await db.query(`insert into integration_connection (hotel_id, domain, provider, name, sandbox) values ($1, 'competitor_rates', 'fake', 'Örnek fiyat sağlayıcısı (demo)', true)`, [hotelId]);
  await tx(db, [hotelId], async (c) => {
    const comp = [['Zeytinli Konak', 1.12], ['Rüzgâr Butik Otel', 0.97]] as const;
    const rows = comp.flatMap(([name, f], k) => Array.from({ length: 30 }, (_, i) => {
      const day = addDays(today, i), wd = new Date(day + 'T00:00:00Z').getUTCDay();
      return { competitor: name, day, price: Math.round(155 * f * (wd === 5 || wd === 6 ? 1.18 : 1) * (0.95 + ((i * 7 + k * 3) % 10) / 100)), currency: 'EUR' as const };
    }));
    await rev.saveCompetitorRates(c, hotelId, rows, 'csv', userId);
    await rev.setBounds(c, hotelId, T.DLX.flex, 120, 260);
    await rev.generate(c, hotelId);
    const recs = (await rev.listRecommendations(c, hotelId)).recommendations;
    const down = recs.find((r: any) => r.direction === 'decrease' && r.current_price > 130);
    if (down) await rev.decide(c, hotelId, [down.id], { action: 'reject', note: 'Hafta sonu düğün grubu bekleniyor' }, userId);
    // a few the owner agreed with, so the automatic-pricing screen has a history to show
    const agree = recs.filter((r: any) => r.direction === 'decrease' && r.id !== down?.id).slice(0, 4);
    for (const r of agree) await rev.decide(c, hotelId, [r.id], { action: 'accept', pct: -5 }, userId);
  });
  // guest chat (ADR-024), after Tesisim so the assistant has facts: Emma asked four things, the last waits for the team
  await db.query(`insert into hotel_module (hotel_id, module) values ($1, 'guest_chat') on conflict do nothing`, [hotelId]);
  await db.query(`insert into integration_connection (hotel_id, domain, provider, name, sandbox) values ($1, 'llm', 'fake', 'Örnek yapay zekâ (demo)', true)`, [hotelId]);
  for (const q of ['Hi!', 'What time is breakfast?', 'Can you bring two more towels please?', 'Is there a good fish restaurant nearby?']) await chat.guestSend(db, emma, q, 'en');
  // reviews (ADR-025): last season from several sites, TR and EN; breakfast and staff loved, noise and Wi-Fi not
  await db.query(`insert into hotel_module (hotel_id, module) values ($1, 'reviews') on conflict do nothing`, [hotelId]);
  {
    const R: Array<[string, number, number | null, string, string]> = [
      ['booking', 3, 9.6, 'Sophie Martin', 'Absolutely lovely stone house. The breakfast was delicious and the staff were so friendly and helpful. Great location, walking distance to everything.'],
      ['google', 8, 5, 'Mert Aydın', 'Harika bir otel. Kahvaltı çok lezzetli, ekip çok ilgili ve güler yüzlü. Konum mükemmel.'],
      ['booking', 15, 6.0, 'James Carter', 'Nice room but the street was very noisy at night and the wifi kept dropping. Breakfast was great though.'],
      ['tripadvisor', 22, 4, 'Anna Schmidt', 'Beautiful garden and a spotless room. The self check-in with the door code was easy. Parking was difficult.'],
      ['booking', 31, 9.2, 'Elif Şahin', 'Oda temiz ve geniş, yatak çok rahattı. Personel çok yardımcı oldu.'],
      ['airbnb', 40, 3, 'Lucas Bernard', 'Unfortunately the bathroom was not clean and the shower was broken. Disappointing for the price.'],
      ['booking', 48, 8.8, 'Can Yıldırım', 'Konum harika, kahvaltı lezzetli. Gece sokaktan biraz gürültü geliyor.'],
      ['google', 57, 5, 'Olivia Brown', 'Perfect stay! Friendly staff, delicious breakfast and a beautiful view from the terrace.'],
      ['expedia', 66, 7.0, 'Thomas Müller', 'Good location. The room was small and the wifi was slow.'],
      ['booking', 75, 9.4, 'Zeynep Kaya', 'Mükemmel bir konaklama. Temizlik, kahvaltı ve ekip harika. Kesinlikle tavsiye ederim.'],
      ['booking', 110, 8.0, 'Daniel Rossi', 'Lovely breakfast and helpful staff. The room was a bit old.'],
      ['google', 130, 4, 'Ayşe Demir', 'Konumu çok güzel, ama Wi-Fi çalışmıyordu ve oda biraz gürültülüydü.'],
      ['booking', 150, 9.0, 'Emily Clarke', 'Great value, clean room and a friendly host.'],
    ];
    const add = (d: number) => addDays(today, -d);
    await tx(db, [hotelId], async (c) => {
      const r = await rv.addReviews(c, hotelId, R.map(([source, d, rating, author, text], i) => ({ source, posted_on: add(d), rating, scale: ['google', 'tripadvisor', 'airbnb'].includes(source) ? 5 : 10, author, text, external_id: `DEMO-${i + 1}` })), userId);
      // the older ones were answered by Cenk last season
      for (const id of r.ids.slice(-4)) { const d = await rv.draft(c, hotelId, id); await rv.decide(c, hotelId, id, { action: 'replied', reply: d.reply_draft }, userId); }
    });
  }
  // the channel manager has received everything up to now
  channelState.pushes.length = 0;
  await db.query('delete from channel_outbox');
  await db.query(`delete from alert where rule_code = 'FOL-RES-CHANGED'`);

  onStep('ready');
  return { ctx, today, handle: (method: string, url: string, body?: unknown) => handle(ctx, method, url, body) };
}
