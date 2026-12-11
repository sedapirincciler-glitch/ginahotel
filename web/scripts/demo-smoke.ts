// Runs the demo core in Node on PGlite (same engine as the browser) and exercises the main screens' calls.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { bootDemo, addDays } from '../src/demo/boot.js';

const dir = new URL('../../db/migrations/', import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((f) => [f, readFileSync(new URL(f, dir), 'utf8')] as [string, string]);
const pg = new PGlite({ parsers: { 1700: Number, 20: Number } });
const t0 = Date.now();
const demo = await bootDemo(pg, files, (s) => console.log('step', s, Date.now() - t0, 'ms'));
const H = `/v1/hotels/${demo.ctx.hotelId}`;
const show = async (m: string, u: string, b?: unknown) => { const r = await demo.handle(m, u, b); if (r.status >= 400) console.log('!!', m, u, r.status, JSON.stringify(r.body)); return r.body; };
const cal = await show('GET', `${H}/calendar?from=${addDays(demo.today, -1)}&to=${addDays(demo.today, 13)}`);
for (const t of cal.room_types) console.log(t.code, 'avail', Object.values(t.available).join(' '), '| stays', t.rooms.map((r: any) => `${r.number}:${r.stays.length}`).join(' '), '| unassigned', t.unassigned.length);
const arr = await show('GET', `${H}/reservations?from=${demo.today}&to=${addDays(demo.today, 1)}&kind=arrival`);
console.log('arrivals', arr.reservations.map((r: any) => `${r.guest_name}/${r.channel}/${r.status}/bal ${r.balance}`));
const inh = await show('GET', `${H}/reservations?from=${demo.today}&to=${addDays(demo.today, 1)}&kind=stay`);
console.log('stay today', inh.reservations.length);
const alerts = await show('GET', `${H}/alerts`);
console.log('alerts', alerts.alerts.map((a: any) => a.rule_code));
// check-in an arrival without a room
const burak = arr.reservations.find((r: any) => r.guest_name === 'Burak Şahin');
const ci = await show('POST', `${H}/reservations/${burak.id}/check-in`);
console.log('check-in', ci.rooms?.[0]?.room, ci.checked_in_at != null);
// channel simulator: new booking, same again, bad signature, modification, cancel
const info = await show('GET', '/demo/info');
console.log('mappings', info.mappings.length);
const bk = { externalId: 'BOO-99001', revision: 1, status: 'new', channel: 'booking.com', arrival: addDays(demo.today, 1), departure: addDays(demo.today, 3), currency: 'EUR', total: '340', taxIncluded: true, commission: '51', rooms: [{ remoteRoomTypeId: 'RT-DLX', remoteRatePlanId: 'RP-DLX-FLEX', adults: 2, children: 0 }], guest: { name: 'Demo Misafir' }, payment: { collectedBy: 'hotel' } };
const s1 = await show('POST', '/demo/channel/send', { booking: bk, event_id: 'ev-demo-1' });
console.log('send', s1.http_status, s1.steps.map((s: any) => `${s.step}:${s.ok}`).join(' '), JSON.stringify(s1.steps.at(-1).detail).slice(0, 200));
const s2 = await show('POST', '/demo/channel/send', { booking: bk, event_id: 'ev-demo-1' });
console.log('again', s2.steps.map((s: any) => `${s.step}:${s.ok}:${JSON.stringify(s.detail ?? '')}`).join(' ').slice(0, 300));
const s3 = await show('POST', '/demo/channel/send', { booking: bk, event_id: 'ev-demo-x', bad_signature: true });
console.log('bad sig', s3.http_status, s3.steps.map((s: any) => `${s.step}:${s.ok}`).join(' '));
const s4 = await show('POST', '/demo/channel/send', { booking: { ...bk, revision: 2, status: 'cancelled' }, event_id: 'ev-demo-2' });
console.log('cancel', s4.steps.map((s: any) => `${s.step}:${s.ok}`).join(' '), s4.steps.find((s: any) => s.step === 'reservation')?.detail?.status);
// web booking
const q = await show('POST', `/v1/booking/hotels/${demo.ctx.hotelId}/quote`, { check_in: addDays(demo.today, 30), check_out: addDays(demo.today, 33), adults: 2 });
console.log('offers', q.offers.map((o: any) => `${o.roomTypeName}/${o.ratePlanName} ${o.total}`).join(' · '));
console.log('total ms', Date.now() - t0);

// budgets and performance (history seed)
{
  const year = Number(demo.today.slice(0, 4));
  const season = Number(demo.today.slice(5, 7)) >= 11 ? year : year - 1;
  const perf = await demo.handle('GET', `/v1/hotels/${demo.ctx.hotelId}/performance?year=${season}`);
  const aug = perf.body.months[7];
  console.log('history', season, 'aug sold', aug.actual.sold_rn, 'occ', aug.actual.occupancy, 'adr', aug.actual.adr);
  const list = await demo.handle('GET', `/v1/hotels/${demo.ctx.hotelId}/budgets`);
  const v = await demo.handle('GET', `/v1/budgets/${list.body.budgets[0].id}/variance`);
  console.log('variance ytd', JSON.stringify(v.body.year_to_date));
  const s = await demo.handle('GET', `/v1/hotels/${demo.ctx.hotelId}/budget-suggestion?year=${season + 1}`);
  console.log('suggestion', s.body.months.map((m: any) => m.occupancy).join(','), s.body.channels.map((c: any) => `${c.name}:${c.share}`).join(' '));
  const body = { year: season + 1, months: s.body.months.map((m: any) => ({ open_days: m.open_days ?? 0, closed_room_nights: m.closed_room_nights ?? 0, occupancy: m.occupancy ?? 0, adr: m.adr ?? 0 })),
    channels: s.body.channels.map((c: any) => ({ name: c.name, share: c.share, commission: c.commission })), expenses: [] };
  const c = await demo.handle('POST', `/v1/hotels/${demo.ctx.hotelId}/budgets`, body);
  console.log('create', c.status, c.body.active_version?.result?.lines?.R01?.year);
}

// self check-in
{
  const a = await demo.handle('GET', `/v1/hotels/${demo.ctx.hotelId}/checkins?date=${demo.today}`);
  console.log('checkins', a.status, a.body.arrivals.map((x: any) => `${x.guest_name}:${x.status ?? '-'}:${(x.guests ?? []).map((g: any) => g.status).join('/')}`).join(' | '));
  const can = a.body.arrivals.find((x: any) => x.guest_name === 'Can Öztürk');
  const pin = await demo.handle('POST', `/v1/hotels/${demo.ctx.hotelId}/checkins/${can.checkin_id}/pin`, {});
  console.log('pin', pin.status, pin.body.status, pin.body.has_pin);
  const phone = await demo.handle('GET', '/demo/phone');
  const msg = phone.body.messages[0]?.text ?? '';
  const code = /kodunuz: (\d{6})/.exec(msg)?.[1]; const room = /Oda (\d+)/.exec(msg)?.[1];
  console.log('message', JSON.stringify(msg.slice(0, 80)), code, room);
  const wrong = await demo.handle('POST', '/demo/lock/press', { room, code: '000000' });
  const open = await demo.handle('POST', '/demo/lock/press', { room, code });
  console.log('lock', wrong.body.opened, open.body.opened);
  const after = await demo.handle('GET', `/v1/hotels/${demo.ctx.hotelId}/checkins/${can.checkin_id}`);
  console.log('after', after.body.status, after.body.guests.map((g: any) => g.kbs_status).join(','), (await demo.handle('GET', '/demo/phone')).body.kbs.length);
  // the guest's link
  const l = await demo.handle('POST', `/v1/hotels/${demo.ctx.hotelId}/reservations/${a.body.arrivals.find((x: any) => x.guest_name === 'Emma Johnson').reservation_id}/checkin-link`, {});
  const token = l.body.link.split('#checkin=')[1];
  const v = await demo.handle('GET', `/v1/checkin/${token}`);
  console.log('guest view', v.status, v.body.hotel, v.body.guests.map((g: any) => g.status).join('/'), 'balance', v.body.balance);
  const pay = await demo.handle('POST', `/v1/checkin/${token}/payment`, { return_url: 'https://app.ginahotel.com/#checkin=' + token });
  console.log('balance payment', pay.status, pay.body.amount, (pay.body.checkout_url ?? pay.body.message ?? '').slice(0, 50));
}
