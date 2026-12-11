/**
 * Demo only: last season's stays (made-up data) so that the performance screen and the budget suggestion have history,
 * plus last season's approved budget. Written straight into the tables in bulk (the reservation book's own path is
 * exercised by the live demo reservations; going through it for ~500 past stays would slow the start).
 */
import { tx, type Db } from '../../../src/db.js';
import { approve, createBudget } from '../../../src/modules/budget/repository.js';

const NAMES = ['Anna Becker', 'Mehmet Aksoy', 'Laura Rossi', 'James Wilson', 'Elif Kaya', 'Pierre Laurent', 'Sofia Andersson', 'Burak Demir',
  'Hannah Klein', 'Ceren Yıldız', 'Marco Bianchi', 'Emily Clarke', 'Oğuz Tan', 'Nina Petrova', 'David Cohen', 'Zehra Güneş'];
const CHANNELS: [string, number, number, string][] = [ // name, weight, commission, source
  ['booking.com', 0.48, 0.15, 'channel_manager'], ['direct', 0.22, 0, 'booking_engine'], ['expedia', 0.14, 0.18, 'channel_manager'],
  ['airbnb', 0.08, 0.03, 'channel_manager'], ['phone', 0.08, 0, 'manual'],
];
const OCC: Record<number, number> = { 5: 0.5, 6: 0.74, 7: 0.9, 8: 0.94, 9: 0.7, 10: 0.38 };
const PRICE: Record<number, number> = { 5: 0.95, 6: 1.3, 7: 1.65, 8: 1.8, 9: 1.25, 10: 0.9 };

/** Small seeded generator: the same demo every time */
function rng(seed: number) { return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; }; }
const iso = (d: Date) => d.toISOString().slice(0, 10);

export async function seedHistory(db: Db, hotelId: string, today: string, types: Record<string, { type: string; flex: string; rooms: string[] }>, base: Record<string, number>) {
  const t = new Date(today + 'T00:00:00Z');
  const season = t.getUTCMonth() >= 10 ? t.getUTCFullYear() : t.getUTCFullYear() - 1; // the last season that has ended
  const rand = rng(season);
  const res: unknown[][] = [], rr: unknown[][] = [], nights: unknown[][] = [];
  for (const [code, v] of Object.entries(types)) {
    for (const roomId of v.rooms) {
      let d = new Date(Date.UTC(season, 4, 1));
      const end = new Date(Date.UTC(season, 10, 1));
      while (d < end) {
        const m = d.getUTCMonth() + 1; // a stay starts with the probability that gives OCC[m] for ~3.5-night stays
        if (rand() > OCC[m] / (3.5 - OCC[m] * 2.5)) { d = new Date(d.getTime() + 86400000); continue; }
        const len = 2 + Math.floor(rand() * 4);
        const out = new Date(Math.min(d.getTime() + len * 86400000, end.getTime()));
        const n = Math.round((out.getTime() - d.getTime()) / 86400000);
        let pick = rand(), ch = CHANNELS[0];
        for (const c of CHANNELS) { if (pick < c[1]) { ch = c; break; } pick -= c[1]; }
        const id = crypto.randomUUID(), line = crypto.randomUUID();
        let total = 0;
        for (let i = 0; i < n; i++) {
          const day = new Date(d.getTime() + i * 86400000), mm = day.getUTCMonth() + 1, wd = day.getUTCDay();
          const price = Math.round(base[code] * PRICE[mm] * (wd === 5 || wd === 6 ? 1.15 : 1) * (0.92 + rand() * 0.16));
          total += price;
          nights.push([hotelId, line, iso(day), price.toFixed(2), 'EUR', price.toFixed(2), 'source_nightly', true]);
        }
        const name = NAMES[Math.floor(rand() * NAMES.length)];
        res.push([id, hotelId, ch[3], ch[0], 'confirmed', iso(d), iso(out), 'EUR', total.toFixed(2), false, (total * ch[2]).toFixed(2), name,
          ch[0] === 'airbnb' ? 'ota_collected' : 'paid', new Date(d.getTime() - (10 + rand() * 60) * 86400000).toISOString(),
          new Date(d.getTime() + 11 * 3600000).toISOString(), new Date(out.getTime() + 8 * 3600000).toISOString()]);
        rr.push([line, id, hotelId, v.type, v.flex, 2, 0, roomId]);
        d = out;
      }
    }
  }
  const bulk = async (c: { query: (s: string, p: unknown[]) => Promise<unknown> }, sql: string, rows: unknown[][], cols: number) => {
    for (let i = 0; i < rows.length; i += 150) {
      const chunk = rows.slice(i, i + 150);
      const values = chunk.map((_, r) => `(${Array.from({ length: cols }, (_, k) => `$${r * cols + k + 1}`).join(',')})`).join(',');
      await c.query(`${sql} values ${values}`, chunk.flat());
    }
  };
  await tx(db, [hotelId], async (c) => {
    await bulk(c, `insert into reservation (id, hotel_id, source, channel, status, check_in, check_out, currency, total, tax_included, commission, guest_name,
      payment_status, booked_at, checked_in_at, checked_out_at)`, res, 16);
    await bulk(c, 'insert into reservation_room (id, reservation_id, hotel_id, room_type_id, rate_plan_id, adults, children, room_id)', rr, 8);
    await bulk(c, 'insert into night_revenue (hotel_id, reservation_room_id, night, gross_amount, currency, net_amount, split_method, counts)', nights, 8);
  });

  // Last season's budget, approved by the owner: a little more optimistic than what happened
  const plan = (m: number) => (OCC[m] ? { open_days: new Date(Date.UTC(season, m, 0)).getUTCDate(), occupancy: Math.min(0.95, OCC[m] + 0.04), adr: Math.round(158 * PRICE[m] * 1.02) } : { open_days: 0 });
  const id = await createBudget(db, hotelId, season, {
    adr_currency: 'EUR',
    months: Array.from({ length: 12 }, (_, i) => ({ closed_room_nights: 0, other_revenue: 0, ...plan(i + 1) })),
    channels: [{ name: 'Booking.com', share: 0.5, commission: 0.15 }, { name: 'Expedia', share: 0.14, commission: 0.18 }, { name: 'Airbnb', share: 0.08, commission: 0.03 }, { name: 'Direkt', share: 0.28, commission: 0 }],
    expenses: [
      { category: 'Housekeeping personeli', behavior: 'fixed', currency: 'EUR', monthly: [0, 0, 0, 0, 4200, 5200, 5600, 5600, 5200, 4200, 0, 0] },
      { category: 'Temizlik malzemesi ve çamaşır', behavior: 'variable', currency: 'EUR', monthly: 9 },
      { category: 'Enerji ve su', behavior: 'fixed', currency: 'EUR', monthly: [600, 600, 600, 700, 1500, 2400, 3100, 3200, 2200, 1200, 600, 600] },
      { category: 'Bakım ve onarım', behavior: 'fixed', currency: 'EUR', monthly: [0, 0, 2500, 3000, 600, 600, 600, 600, 600, 600, 1500, 0] },
      { category: 'Pazarlama', behavior: 'fixed', currency: 'EUR', monthly: [0, 0, 800, 1200, 1200, 900, 600, 600, 600, 400, 0, 0] },
      { category: 'Yazılım ve abonelikler', behavior: 'fixed', currency: 'EUR', monthly: 350 },
    ],
  }, { name: 'Cenk' });
  await approve(db, id, { name: 'Otel sahibi' });
  return { season, reservations: res.length };
}
