/**
 * Shared channel manager layer — end to end with the fake channel manager (ADR-002).
 * Real adapters (Channex etc.) must pass the same scenarios.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tx, type Db } from '../src/db.js';
import { fakeAdapter, fakeWebhook, type FakeState } from '../src/modules/channel/adapters/fake.js';
import { getChannelConnection, processInbox, pullAndProcess, receiveWebhook, type Connection } from '../src/modules/channel/ingest.js';
import { markFullSync, mergeIntoRanges, pushAri } from '../src/modules/channel/ari.js';
import { registerAdapter } from '../src/modules/channel/registry.js';
import { buildApp } from '../src/api/app.js';
import { markRateDirty } from '../src/modules/pms/reservations.js';
import { AdapterError, type BookingEvent } from '../src/modules/channel/types.js';
import { tempDb } from './helpers.js';

let db: Db, closeDb: () => Promise<void>;

// 3 Deluxe rooms, 2 channel connections (like two different channel managers)
let hotel: string, deluxe: string, bar: string, c1: Connection, c2: Connection;
const s1: FakeState = { roomTypes: [{ id: 'RT-DLX', name: 'Deluxe' }], ratePlans: [{ id: 'RP-BAR', name: 'BAR', roomTypeId: 'RT-DLX' }], pushes: [], queue: [], acked: [] };
const s2: FakeState = { roomTypes: [{ id: 'X1', name: 'Deluxe' }], ratePlans: [], pushes: [], queue: [], acked: [] };
const a1 = fakeAdapter(s1);
const a2 = fakeAdapter(s2, { rates: false, restrictions: [] });

const booking = (over: Partial<BookingEvent> = {}): BookingEvent => ({
  externalId: 'BK-1', revision: 1, status: 'new', channel: 'booking.com', arrival: '2027-07-10', departure: '2027-07-13',
  currency: 'EUR', total: '600.00', taxIncluded: false, commission: '108.00', bookedAt: '2027-03-01T10:00:00Z',
  rooms: [{ remoteRoomTypeId: 'RT-DLX', remoteRatePlanId: 'RP-BAR', adults: 2, children: 0 }],
  guest: { name: 'Test Guest' }, payment: { collectedBy: 'ota' }, ...over,
});

async function q(sql: string, p: unknown[] = []) { return tx(db, [hotel], (c) => c.query(sql, p)); }
const available = async (day: string) => (await q('select available_rooms($1, $2) n', [deluxe, day])).rows[0].n;

beforeAll(async () => {
  ({ db, close: closeDb } = await tempDb('channel'));
  hotel = (await db.query(`insert into hotel (name, room_count, reporting_currency) values ('Channel Test', 3, 'EUR') returning id`)).rows[0].id;
  const ids: string[] = [];
  await tx(db, [hotel], async (c) => {
    deluxe = (await c.query(`insert into room_type (hotel_id, code, name) values ($1, 'DLX', 'Deluxe') returning id`, [hotel])).rows[0].id;
    for (const no of ['101', '102', '103']) await c.query(`insert into room (hotel_id, room_type_id, number) values ($1,$2,$3)`, [hotel, deluxe, no]);
    bar = (await c.query(`insert into rate_plan (hotel_id, room_type_id, code, name, currency) values ($1,$2,'BAR','Flexible','EUR') returning id`, [hotel, deluxe])).rows[0].id;
    for (const [p, name] of [['fake', 'Channel A'], ['fake', 'Channel B']]) ids.push((await c.query(`insert into integration_connection (hotel_id, domain, provider, name) values ($1,'channel_manager',$2,$3) returning id`, [hotel, p, name])).rows[0].id);
    await c.query(`insert into channel_mapping (connection_id, hotel_id, kind, internal_id, external_id) values ($1,$2,'room_type',$3,'RT-DLX'), ($1,$2,'rate_plan',$4,'RP-BAR'), ($5,$2,'room_type',$3,'X1')`, [ids[0], hotel, deluxe, bar, ids[1]]);
  });
  c1 = await getChannelConnection(db, ids[0]); c2 = await getChannelConnection(db, ids[1]);
});
afterAll(async () => { await closeDb?.(); });

describe('registry', () => {
  it('a HotelRunner adapter cannot be registered (decision)', () => {
    expect(() => registerAdapter('HotelRunner', () => a1)).toThrow(/No HotelRunner adapter/);
  });
  it('the database refuses a HotelRunner connection too', async () => {
    await expect(q(`insert into integration_connection (hotel_id, domain, provider, name) values ($1,'pms','HotelRunner','x')`, [hotel])).rejects.toThrow();
  });
});

describe('incoming bookings', () => {
  it('an unsigned webhook is refused', async () => {
    const { body } = fakeWebhook('e0', booking());
    await expect(receiveWebhook(db, a1, c1, body, { 'x-signature': 'beef' })).rejects.toThrow(/signature/);
  });

  it('new booking: written to the book, split per night, availability drops, pushed to both channels', async () => {
    const w = fakeWebhook('e1', booking());
    expect(await receiveWebhook(db, a1, c1, w.body, w.headers)).toBe(1);
    expect(await processInbox(db, c1, a1)).toEqual({ processed: 1, ignored: 0, error: 0 });
    const r = (await q(`select status, channel, payment_status, overbooked from reservation where external_id = 'BK-1'`)).rows[0];
    expect(r).toMatchObject({ status: 'confirmed', channel: 'booking.com', payment_status: 'ota_collected', overbooked: false });
    const n = (await q(`select night::text, gross_amount, net_amount, split_method from night_revenue order by night`)).rows;
    expect(n.map((x) => [x.night, x.gross_amount])).toEqual([['2027-07-10', 200], ['2027-07-11', 200], ['2027-07-12', 200]]);
    expect(n[0]).toMatchObject({ net_amount: 200, split_method: 'equal_split' });
    expect(await available('2027-07-11')).toBe(2);
    expect(s1.acked).toContain('e1');

    await pushAri(db, a1, c1);
    await pushAri(db, a2, c2);
    expect(s1.pushes.at(-1)).toEqual([{ remoteRoomTypeId: 'RT-DLX', availability: 2, dateFrom: '2027-07-10', dateTo: '2027-07-12' }]);
    expect(s2.pushes.at(-1)).toEqual([{ remoteRoomTypeId: 'X1', availability: 2, dateFrom: '2027-07-10', dateTo: '2027-07-12' }]);
  });

  it('the same event twice leaves one record', async () => {
    const w = fakeWebhook('e1', booking());
    expect(await receiveWebhook(db, a1, c1, w.body, w.headers)).toBe(0);
    expect((await q(`select count(*)::int n from reservation`)).rows[0].n).toBe(1);
  });

  it('modification: dates shift, old and new days are updated; an older revision is ignored', async () => {
    const w = fakeWebhook('e2', booking({ revision: 3, status: 'modified', arrival: '2027-07-11', departure: '2027-07-14',
      rooms: [{ remoteRoomTypeId: 'RT-DLX', remoteRatePlanId: 'RP-BAR', adults: 2, children: 0,
        nightly: [{ date: '2027-07-11', amount: '180.00' }, { date: '2027-07-12', amount: '200.00' }, { date: '2027-07-13', amount: '220.00' }] }] }));
    await receiveWebhook(db, a1, c1, w.body, w.headers);
    const old = fakeWebhook('e-old', booking({ revision: 2, status: 'modified' }));
    await receiveWebhook(db, a1, c1, old.body, old.headers);
    expect(await processInbox(db, c1, a1)).toEqual({ processed: 1, ignored: 1, error: 0 });
    const n = (await q(`select night::text, gross_amount, split_method from night_revenue order by night`)).rows;
    expect(n.map((x) => [x.night, x.gross_amount])).toEqual([['2027-07-11', 180], ['2027-07-12', 200], ['2027-07-13', 220]]);
    expect(n[0].split_method).toBe('source_nightly');
    expect(await available('2027-07-10')).toBe(3);
    await pushAri(db, a1, c1);
    expect(s1.pushes.at(-1)).toEqual([
      { remoteRoomTypeId: 'RT-DLX', availability: 3, dateFrom: '2027-07-10', dateTo: '2027-07-10' },
      { remoteRoomTypeId: 'RT-DLX', availability: 2, dateFrom: '2027-07-11', dateTo: '2027-07-13' },
    ]);
  });

  it('unmapped room type: the booking is not lost, an alert opens', async () => {
    const w = fakeWebhook('e3', booking({ externalId: 'BK-2', rooms: [{ remoteRoomTypeId: 'UNKNOWN', adults: 1, children: 0 }] }));
    await receiveWebhook(db, a1, c1, w.body, w.headers);
    await processInbox(db, c1, a1);
    expect((await q(`select unmapped from reservation where external_id = 'BK-2'`)).rows[0].unmapped).toBe(true);
    expect((await q(`select count(*)::int n from alert where rule_code = 'CHN-UNMAPPED'`)).rows[0].n).toBe(1);
  });

  it('overbooking: accepted, flagged, 0 goes to all channels (bookings from a pull)', async () => {
    for (let i = 0; i < 3; i++) s1.queue.push({ externalEventId: `p${i}`, booking: booking({ externalId: `OB-${i}`, arrival: '2027-08-01', departure: '2027-08-02', total: '150.00' }) });
    expect(await pullAndProcess(db, a1, c1)).toEqual({ processed: 3, ignored: 0, error: 0 });
    s2.queue.push({ externalEventId: 'x1', booking: booking({ externalId: 'EX-1', channel: 'expedia', arrival: '2027-08-01', departure: '2027-08-02',
      total: '150.00', rooms: [{ remoteRoomTypeId: 'X1', adults: 2, children: 0 }] }) });
    await pullAndProcess(db, a2, c2);
    expect((await q(`select overbooked from reservation where external_id = 'EX-1'`)).rows[0].overbooked).toBe(true);
    expect((await q(`select priority from alert where rule_code = 'CHN-OVERBOOKING'`)).rows[0].priority).toBe('high');
    await pushAri(db, a1, c1);
    expect(s1.pushes.at(-1)).toEqual([{ remoteRoomTypeId: 'RT-DLX', availability: 0, dateFrom: '2027-08-01', dateTo: '2027-08-01' }]);
  });

  it('cancellation: leaves revenue but is not deleted, availability comes back', async () => {
    const w = fakeWebhook('e4', booking({ revision: 9, status: 'cancelled', arrival: '2027-07-11', departure: '2027-07-14', cancelledAt: '2027-04-01T00:00:00Z' }));
    await receiveWebhook(db, a1, c1, w.body, w.headers);
    await processInbox(db, c1, a1);
    expect((await q(`select status, cancelled_at is not null as t from reservation where external_id = 'BK-1'`)).rows[0]).toEqual({ status: 'cancelled', t: true });
    expect((await q(`select bool_or(counts) s from night_revenue n join reservation_room rr on rr.id = n.reservation_room_id join reservation r on r.id = rr.reservation_id where r.external_id = 'BK-1'`)).rows[0].s).toBe(false);
    expect(await available('2027-07-12')).toBe(3);
  });
});

describe('rate and restriction pushes', () => {
  it('consecutive equal days merge and are split by the provider day limit', () => {
    const rows = Array.from({ length: 5 }, (_, i) => ({ remoteRoomTypeId: 'A', availability: 1, day: `2027-01-0${i + 1}` }));
    expect(mergeIntoRanges(rows, 3).map((u) => [u.dateFrom, u.dateTo])).toEqual([['2027-01-01', '2027-01-03'], ['2027-01-04', '2027-01-05']]);
  });

  it('rates + restrictions go only to the channel that supports them', async () => {
    await pushAri(db, a1, c1); await pushAri(db, a2, c2); // availability left over from earlier tests
    s1.pushes.length = 0; s2.pushes.length = 0;
    await tx(db, [hotel], async (c) => {
      for (const day of ['2027-09-01', '2027-09-02', '2027-09-03'])
        await c.query(`insert into daily_rate (hotel_id, rate_plan_id, day, price, min_stay, closed_to_arrival) values ($1,$2,$3,$4,2,$5)`,
          [hotel, bar, day, day === '2027-09-03' ? 190 : 175, day === '2027-09-01']);
      await markRateDirty(c, hotel, bar, ['2027-09-01', '2027-09-02', '2027-09-03']);
    });
    await pushAri(db, a1, c1);
    await pushAri(db, a2, c2);
    const base = { remoteRoomTypeId: 'RT-DLX', remoteRatePlanId: 'RP-BAR', currency: 'EUR', minStay: 2, closedToDeparture: false, stopSell: false };
    expect(s1.pushes[0]).toEqual([
      { ...base, rate: '175.00', closedToArrival: true, dateFrom: '2027-09-01', dateTo: '2027-09-01' },
      { ...base, rate: '175.00', closedToArrival: false, dateFrom: '2027-09-02', dateTo: '2027-09-02' },
      { ...base, rate: '190.00', closedToArrival: false, dateFrom: '2027-09-03', dateTo: '2027-09-03' },
    ]);
    expect(s2.pushes).toEqual([]); // B has no rate plan mapping and does not support rates
  });

  it('a channel wanting tax-included rates: not sent without tax rates (alert), multiplied once they are set', async () => {
    const taxIncl = fakeAdapter(s1, { ratesTaxIncluded: true });
    await tx(db, [hotel], (c) => markRateDirty(c, hotel, bar, ['2027-09-02']));
    await expect(pushAri(db, taxIncl, c1)).rejects.toThrow(/tax/);
    expect((await q(`select count(*)::int n from alert where rule_code = 'CHN-PUSH'`)).rows[0].n).toBe(1);
    await db.query(`update hotel set vat_rate = 0.10, accommodation_tax_rate = 0.02 where id = $1`, [hotel]);
    s1.pushes.length = 0;
    await pushAri(db, taxIncl, c1);
    expect(s1.pushes[0][0].rate).toBe('196.00'); // 175 × 1.12
  });

  it('transient error: the outbox is kept and sent in the next round', async () => {
    await tx(db, [hotel], (c) => markRateDirty(c, hotel, bar, ['2027-09-03']));
    s1.failNext = new AdapterError('transient', 'timeout');
    await expect(pushAri(db, a1, c1)).rejects.toThrow(/timeout/);
    expect((await q(`select attempts from channel_outbox where connection_id = $1`, [c1.id])).rows[0].attempts).toBe(1);
    await pushAri(db, a1, c1);
    expect((await q(`select count(*)::int n from channel_outbox where connection_id = $1`, [c1.id])).rows[0].n).toBe(0);
  });

  it('auth error: the connection becomes "broken"', async () => {
    await tx(db, [hotel], (c) => markRateDirty(c, hotel, bar, ['2027-09-03']));
    s1.failNext = new AdapterError('auth', 'invalid API key');
    await expect(pushAri(db, a1, c1)).rejects.toThrow();
    expect((await q(`select status from integration_connection where id = $1`, [c1.id])).rows[0].status).toBe('broken');
  });

  it('full sync: 30 days × (availability + rates), sent as merged ranges', async () => {
    s2.pushes.length = 0;
    await markFullSync(db, c2, 30);
    const r = await pushAri(db, a2, c2);
    expect(r.calls).toBe(1);
    expect(s2.pushes[0]).toEqual([expect.objectContaining({ remoteRoomTypeId: 'X1', availability: 3 })]);
  });
});

describe('webhook endpoint (HTTP)', () => {
  it('signed event 200, unsigned 401, unknown connection 404; the event goes to the inbox', async () => {
    registerAdapter('fake', () => a1);
    await db.query(`update integration_connection set status = 'active' where id = $1`, [c1.id]);
    const app = await buildApp({ db });
    const w = fakeWebhook('http-1', booking({ externalId: 'HTTP-1', arrival: '2027-10-01', departure: '2027-10-02', total: '100.00' }));
    const ok = await app.inject({ method: 'POST', url: `/v1/channel-connections/${c1.id}/webhook`, payload: w.body, headers: { ...w.headers, 'content-type': 'application/json' } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ received: true, new_events: 1 });
    const bad = await app.inject({ method: 'POST', url: `/v1/channel-connections/${c1.id}/webhook`, payload: w.body, headers: { 'x-signature': '00', 'content-type': 'application/json' } });
    expect(bad.statusCode).toBe(401);
    const nf = await app.inject({ method: 'POST', url: '/v1/channel-connections/00000000-0000-0000-0000-000000000000/webhook', payload: '{}', headers: { 'content-type': 'application/json' } });
    expect(nf.statusCode).toBe(404);
    expect((await processInbox(db, c1, a1)).processed).toBe(1);
    // Other APIs' JSON bodies must not be affected
    const calc = await app.inject({ method: 'GET', url: '/v1/budget-keys' });
    expect(calc.statusCode).toBe(200);
    await app.close();
  });
});
