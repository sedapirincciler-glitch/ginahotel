/** Finance core (ADR-020, F-01..F-10) and the alert rules (UYR-01..05, 08). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { tx, type Db } from '../src/db.js';
import { buildApp } from '../src/api/app.js';
import { addMembership } from '../src/modules/auth/repository.js';
import { writeReservation, type ReservationInput } from '../src/modules/pms/reservations.js';
import { approve, createBudget } from '../src/modules/budget/repository.js';
import { monthlyPnl, weeklyPnl } from '../src/modules/finance/finance.js';
import { render } from '../src/modules/notify/email.js';
import '../src/modules/finance/weekly.js';
import { bearer, createAndLogIn, tempDb, type TestUser } from './helpers.js';

let db: Db, closeDb: () => Promise<void>, app: FastifyInstance;
let hotel: string, dlx: string, owner: TestUser, staff: TestUser, today: string;
const addDays = (d: string, n: number) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const H = (p: string) => `/v1/hotels/${hotel}${p}`;
const call = (method: 'GET' | 'PUT' | 'POST', url: string, u: TestUser, payload?: unknown) => app.inject({ method, url, headers: bearer(u.token), ...(payload === undefined ? {} : { payload: payload as any }) });
const res = (r: Partial<ReservationInput> & Pick<ReservationInput, 'checkIn' | 'checkOut' | 'total'>) => tx(db, [hotel], (c) => writeReservation(c, {
  hotelId: hotel, source: 'manual', channel: 'direct', status: 'confirmed', currency: 'EUR', taxIncluded: false, rooms: [{ roomTypeId: dlx, adults: 2, children: 0 }], ...r }));
const open = (rules: string[]) => db.query(`select rule_code, reason from alert where hotel_id = $1 and status = 'open' and rule_code = any($2) order by rule_code`, [hotel, rules]).then((r) => r.rows);

beforeAll(async () => {
  ({ db, close: closeDb } = await tempDb('finance'));
  app = await buildApp({ db, rateLimit: { general: 10_000, login: 10_000 } });
  hotel = (await db.query(`insert into hotel (name, room_count, reporting_currency) values ('Fin Otel', 2, 'EUR') returning id`)).rows[0].id;
  today = (await db.query(`select (now() at time zone time_zone)::date::text d from hotel where id = $1`, [hotel])).rows[0].d;
  await tx(db, [hotel], async (c) => {
    dlx = (await c.query(`insert into room_type (hotel_id, code, name, adult_capacity) values ($1,'DLX','Deluxe',2) returning id`, [hotel])).rows[0].id;
    for (const n of ['101', '102']) await c.query(`insert into room (hotel_id, room_type_id, number) values ($1,$2,$3)`, [hotel, dlx, n]);
  });
  await res({ checkIn: '2026-01-05', checkOut: '2026-01-08', total: '300' });
  await res({ checkIn: '2026-03-14', checkOut: '2026-03-17', total: '300' });
  const months = Array.from({ length: 12 }, (_, i) => ({ open_days: new Date(Date.UTC(2026, i + 1, 0)).getUTCDate(), closed_room_nights: 0, occupancy: 50, adr: 100, other_revenue: 0 }));
  const b = await createBudget(db, hotel, 2026, { months, channels: [{ name: 'Direkt', share: 100, commission: 0 }],
    expenses: [{ category: 'Enerji ve su', behavior: 'fixed', currency: 'EUR', monthly: Array(12).fill(1000) }] } as any);
  await approve(db, b, { name: 'Owner' });
  owner = await createAndLogIn(app, db, { email: 'owner@fin.test', name: 'Owner' });
  staff = await createAndLogIn(app, db, { email: 'desk@fin.test', name: 'Desk' });
  const admin = (await db.query(`insert into app_user (email, name, is_platform_admin) values ('root@fin.test','Root',true) returning id`)).rows[0].id;
  const id = async (e: string) => (await db.query('select id from app_user where email = $1', [e])).rows[0].id;
  await addMembership(db, await id(owner.email), hotel, 'owner', admin);
  await addMembership(db, await id(staff.email), hotel, 'staff', admin);
});
afterAll(async () => { await app?.close(); await closeDb?.(); });

describe('actual expenses (F-02..F-04)', () => {
  it('owners enter them; staff cannot; another currency needs its rate; amount 0 removes a line', async () => {
    const lines = [{ code: 'G03', amount: '800', currency: 'EUR' }, { code: 'X:Bahçe bakımı', amount: 50, currency: 'EUR' }, { code: 'R03', amount: '200', currency: 'EUR' }];
    expect((await call('PUT', H('/actuals/2026/1'), staff, { lines })).statusCode).toBe(403);
    const r = await call('PUT', H('/actuals/2026/1'), owner, { lines });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().lines.map((l: any) => l.code)).toEqual(['G03', 'R03', 'X:Bahçe bakımı']);
    expect(r.json().budget.G03).toBe(1000);
    expect((await call('PUT', H('/actuals/2026/2'), owner, { lines: [{ code: 'G03', amount: '3000', currency: 'TRY' }] })).json().error).toBe('invalid_actuals');
    await call('PUT', H('/actuals/2026/2'), owner, { lines: [{ code: 'G03', amount: '3000', currency: 'TRY', fx_rate: '40' }, { code: 'G05', amount: '10', currency: 'EUR' }] });
    expect((await call('PUT', H('/actuals/2026/2'), owner, { lines: [{ code: 'G05', amount: 0, currency: 'EUR' }] })).json().lines.map((l: any) => l.code)).toEqual(['G03']);
    expect((await call('PUT', H('/actuals/2026/2'), owner, { lines: [{ code: 'G99', amount: 1, currency: 'EUR' }] })).json().error).toBe('invalid_actuals');
    expect((await call('POST', H('/actuals/2026/1/complete'), owner, { complete: true })).json().complete).toBe(true);
  });
});

describe('monthly P&L and forecast (F-05..F-07, F-10)', () => {
  it('January actual; February estimated; March forecast fills the unsold gap at the budget ADR', async () => {
    const p = await tx(db, [hotel], (c) => monthlyPnl(c, hotel, 2026, '2026-03-15'));
    expect(p.budget_status).toBe('approved');
    const [jan, feb, mar] = p.months;
    expect(jan.actual).toMatchObject({ room_revenue: 300, other_revenue: 200, expenses: 850, profit: -350, complete: true });
    expect([jan.forecast.basis, jan.forecast.profit]).toEqual(['actual', -350]);
    expect(feb.actual.expenses).toBe(75);
    expect([feb.forecast.basis, feb.forecast.expenses]).toEqual(['actual_revenue_estimated_expenses', 75]);
    const b = mar.budget!;
    const adr = b.room_revenue! / b.sold_rn;
    const gap = Math.max(0, b.sold_rn * 17 / 31 - 2);
    expect(mar.forecast.room_revenue).toBeCloseTo(100 + 200 + gap * adr, 1);
    expect(mar.forecast.expenses).toBe(1000);
    expect(mar.forecast.profit).toBeCloseTo(mar.forecast.room_revenue! - 1000, 1);
    expect(p.year_total.forecast.profit).toBeCloseTo(p.months.reduce((s, m) => s + (m.forecast.profit ?? 0), 0), 1);
    expect(b.profit).toBeCloseTo(b.room_revenue! - 1000, 2);
  });

  it('the API: only finance roles; the module gate applies', async () => {
    expect((await call('GET', H('/pnl?year=2026'), owner)).statusCode).toBe(200);
    expect((await call('GET', H('/pnl?year=2026'), staff)).statusCode).toBe(403);
  });
});

describe('weekly P&L (F-08)', () => {
  it('expenses spread by open days; the week of 5 January', async () => {
    const w = await tx(db, [hotel], (c) => weeklyPnl(c, hotel, '2026-01-07'));
    expect([w.week_start, w.week_end, w.sold_rn, w.room_revenue]).toEqual(['2026-01-05', '2026-01-11', 3, 300]);
    expect(w.expenses).toBeCloseTo(850 * 7 / 31, 2);
    expect(w.other_revenue).toBeCloseTo(200 * 7 / 31, 2);
    expect(w.parts).toEqual([{ year: 2026, month: 1, days: 7, open_days: 7, basis: 'actual', expenses: 191.94 }]);
    const x = await tx(db, [hotel], (c) => weeklyPnl(c, hotel, '2026-03-31')); // crosses into April (HG-04)
    expect(x.parts.map((p) => [p.month, p.days, p.basis])).toEqual([[3, 2, 'budget'], [4, 5, 'budget']]);
    const mail = render('weekly_pnl', 'tr', { hotel: 'Fin Otel', from: w.week_start, to: w.week_end, rn: '3', room: '€300', commission: '€0', other: '€45', expenses: '€192', profit: '€153', month_forecast: '–', month_budget: '–', year_forecast: '–', year_budget: '–', link: 'https://x' });
    expect(mail.text).toContain('aylık giderden dağıtılan tahmin');
  });
});

describe('alerts (UYR-02..05, 08) and the summary', () => {
  it('last year at the same point drives UYR-02 and UYR-04; UYR-05 for last month; thresholds change and are logged; alerts close by themselves', async () => {
    const ly = addDays(today, 2 - 364);
    const r = await res({ checkIn: ly, checkOut: addDays(ly, 1), total: '150' });
    await db.query(`update reservation set booked_at = now() - interval '400 days' where id = $1`, [r.id]);
    await call('PUT', H('/alert-thresholds'), owner, { rule: 'UYR-02', key: 'rooms', value: 1 });
    expect((await open(['UYR-02', 'UYR-04', 'UYR-05'])).map((a) => a.rule_code)).toEqual(['UYR-02', 'UYR-04', 'UYR-05']);
    expect((await open(['UYR-02']))[0].reason).toMatchObject({ day: addDays(today, 2), sold: 0, ly_sold: 1 });
    await call('PUT', H('/alert-thresholds'), owner, { rule: 'UYR-02', key: 'rooms', value: 3 });
    expect(await open(['UYR-02'])).toEqual([]);
    expect((await db.query(`select old_value::int o, new_value::int n from alert_threshold_event where hotel_id = $1 order by id`, [hotel])).rows).toEqual([{ o: 3, n: 1 }, { o: 1, n: 3 }]);
    expect((await call('PUT', H('/alert-thresholds'), staff, { rule: 'UYR-02', key: 'rooms', value: 2 })).statusCode).toBe(403);
    const pm = +today.slice(5, 7) === 1 ? 12 : +today.slice(5, 7) - 1, py = +today.slice(5, 7) === 1 ? +today.slice(0, 4) - 1 : +today.slice(0, 4);
    if (py === 2026) {
      await call('POST', H(`/actuals/${py}/${pm}/complete`), owner, { complete: true });
      expect(await open(['UYR-05'])).toEqual([]);
    }
  });

  it('UYR-08: a price unchanged for 14 days while bookings differ from last year', async () => {
    const plan = (await call('POST', H('/rate-plans'), owner, { room_type_id: dlx, code: 'BAR', name: 'Esnek', currency: 'EUR' })).json().id;
    await call('PUT', H(`/rate-plans/${plan}/rates`), owner, { from: today, to: addDays(today, 20), price: '100' });
    await db.query(`update daily_rate set price_changed_at = now() - interval '20 days' where rate_plan_id = $1`, [plan]);
    await call('POST', H('/alerts/evaluate'), owner);
    expect((await open(['UYR-08'])).map((a) => a.reason.rate_plan)).toEqual(['BAR']);
    await call('PUT', H(`/rate-plans/${plan}/rates`), owner, { from: today, to: addDays(today, 40), price: '110' });
    await call('POST', H('/alerts/evaluate'), owner);
    expect(await open(['UYR-08'])).toEqual([]);
  });

  it('the summary: money only for finance roles; 14 days with last year', async () => {
    const o = (await call('GET', H('/dashboard'), owner)).json();
    expect(o.days14.days).toHaveLength(14);
    expect(o.days14.days[2].ly_sold).toBe(1);
    expect(o.money.currency).toBe('EUR');
    expect(o.money.year.budget_profit).toBeGreaterThan(0);
    const s = (await call('GET', H('/dashboard'), staff)).json();
    expect(s.money).toBeNull();
    expect(s.ops).toHaveProperty('arrivals');
  });
});

describe('the expenses sheet (F-03)', () => {
  it('writes the template and reads it back; reports bad rows by number', async () => {
    const { writeExpenses, parseExpenses } = await import('../src/modules/finance/excel.js');
    const rows = writeExpenses({ name: 'Fin Otel', currency: 'EUR' }, 2026, 4, [{ code: 'X:Bahçe', amount: 50, currency: 'EUR' }]);
    const head = rows.findIndex((r) => r[0] === 'Kod');
    rows[head + 3][2] = '1.234,50';                                 // G03 in Turkish number style
    rows[head + 1][2] = 4000; rows[head + 1][3] = 'TRY'; rows[head + 1][4] = 40; // G01 in TRY
    rows.push(['', 'Havuz kimyasalı', 120, 'EUR', null], ['G77', 'x', 5, 'EUR', null], ['', 'Kira / bina', 10, 'TRY', null], ['', 'Bozuk', 'abc', 'EUR', null]);
    const p = parseExpenses(rows as any, 'EUR');
    expect([p.year, p.month]).toEqual([2026, 4]);
    expect(p.lines).toEqual([
      { code: 'G01', amount: 4000, currency: 'TRY', fx_rate: 40 }, { code: 'G03', amount: 1234.5, currency: 'EUR' },
      { code: 'X:Bahçe', amount: 50, currency: 'EUR' }, { code: 'X:Havuz kimyasalı', amount: 120, currency: 'EUR' }]);
    expect(p.errors.map((e) => e.code)).toEqual(['xl_bad_code', 'xl_need_fx', 'xl_bad_amount']);
    expect(parseExpenses([['x']], 'EUR').errors[0].code).toBe('xl_no_header');
    expect(parseExpenses([{ sheet: 'Giderler', data: rows as any }], 'EUR').lines).toEqual(p.lines); // read-excel-file's shape
    const r = await call('PUT', H('/actuals/2026/4'), owner, { lines: p.lines, source: 'excel' });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().lines.find((l: any) => l.code === 'G01').source).toBe('excel');
    const pnl = await tx(db, [hotel], (c) => monthlyPnl(c, hotel, 2026, '2026-05-15'));
    expect(pnl.months[3].actual.expenses).toBeCloseTo(100 + 1234.5 + 50 + 120, 2);
  });
});
