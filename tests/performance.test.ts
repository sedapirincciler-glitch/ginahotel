/**
 * Actuals from the PMS, budget vs actual and the budget suggestion (ADR-011, rules P-01..P-09).
 * Expected values are worked out by hand from the reservations below.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { tx, type Db } from '../src/db.js';
import { buildApp } from '../src/api/app.js';
import { addMembership } from '../src/modules/auth/repository.js';
import { writeReservation, type ReservationInput } from '../src/modules/pms/reservations.js';
import { createBudget } from '../src/modules/budget/repository.js';
import { budgetSuggestion, budgetVariance, performance } from '../src/modules/budget/performance.js';
import { bearer, createAndLogIn, tempDb, type TestUser } from './helpers.js';

let db: Db, closeDb: () => Promise<void>, app: FastifyInstance;
let hotel: string, other: string, dlx: string, budgetId: string;
let owner: TestUser, staff: TestUser, outsider: TestUser;

const res = (r: Partial<ReservationInput> & Pick<ReservationInput, 'checkIn' | 'checkOut' | 'total'>) => tx(db, [hotel], (c) => writeReservation(c, {
  hotelId: hotel, source: 'manual', channel: 'direct', status: 'confirmed', currency: 'EUR',
  rooms: [{ roomTypeId: dlx, adults: 2, children: 0 }], ...r,
}));
const month = (open: number, occupancy = 0, adr = 0, closed = 0) => ({ open_days: open, occupancy, adr, closed_room_nights: closed });

beforeAll(async () => {
  ({ db, close: closeDb } = await tempDb('performance'));
  app = await buildApp({ db, rateLimit: { general: 10_000, login: 10_000 } });
  hotel = (await db.query(`insert into hotel (name, room_count, reporting_currency, vat_rate, accommodation_tax_rate) values ('Perf', 2, 'EUR', 0.10, 0) returning id`)).rows[0].id;
  other = (await db.query(`insert into hotel (name, room_count, reporting_currency) values ('Other', 2, 'EUR') returning id`)).rows[0].id;
  await tx(db, [hotel], async (c) => {
    dlx = (await c.query(`insert into room_type (hotel_id, code, name, adult_capacity) values ($1,'DLX','Deluxe',2) returning id`, [hotel])).rows[0].id;
    await c.query(`insert into room (hotel_id, room_type_id, number) values ($1,$2,'101')`, [hotel, dlx]);
    const r2 = (await c.query(`insert into room (hotel_id, room_type_id, number) values ($1,$2,'102') returning id`, [hotel, dlx])).rows[0].id;
    await c.query(`insert into room_closure (hotel_id, room_id, start_date, end_date) values ($1,$2,'2026-01-10','2026-01-20')`, [hotel, r2]);
  });
  // A: Booking.com, 3 nights in January, tax excluded, commission 45
  await res({ channel: 'booking.com', source: 'channel_manager', checkIn: '2026-01-05', checkOut: '2026-01-08', total: '300', taxIncluded: false, commission: '45' });
  // B: direct, 30 Jan → 2 Feb, tax included at 10%: 110 gross = 100 net per night
  await res({ checkIn: '2026-01-30', checkOut: '2026-02-02', total: '330', taxIncluded: true });
  // C: cancelled: never counts
  await res({ status: 'cancelled', checkIn: '2026-01-12', checkOut: '2026-01-14', total: '500', taxIncluded: false });
  // D: in TRY: shown apart, not converted
  await res({ currency: 'TRY', checkIn: '2026-02-05', checkOut: '2026-02-06', total: '4000', taxIncluded: false });
  // E: 14 → 17 March; with today = 15 March one night is actual, two are on the books
  await res({ checkIn: '2026-03-14', checkOut: '2026-03-17', total: '300', taxIncluded: false });
  // F: tax treatment unknown → gross used and counted
  await res({ channel: 'expedia', checkIn: '2026-04-01', checkOut: '2026-04-02', total: '120' });

  const months = [month(31, 0.1, 120, 10), month(28, 0.05, 100), ...Array.from({ length: 10 }, () => month(0))];
  budgetId = await createBudget(db, hotel, 2026, { months });

  owner = await createAndLogIn(app, db, { email: 'owner@perf.test', name: 'Owner' });
  staff = await createAndLogIn(app, db, { email: 'desk@perf.test', name: 'Desk' });
  outsider = await createAndLogIn(app, db, { email: 'owner@other.test', name: 'Other' });
  const admin = (await db.query(`insert into app_user (email, name, is_platform_admin) values ('root@perf.test','Root',true) returning id`)).rows[0].id;
  const id = async (e: string) => (await db.query('select id from app_user where email = $1', [e])).rows[0].id;
  await addMembership(db, await id(owner.email), hotel, 'owner', admin);
  await addMembership(db, await id(staff.email), hotel, 'staff', admin);
  await addMembership(db, await id(outsider.email), other, 'owner', admin);
});
afterAll(async () => { await app?.close(); await closeDb?.(); });

describe('monthly actuals', () => {
  it('January: sold nights, tax-excluded revenue, closures, commission, channels (P-01..P-05)', async () => {
    const p = await performance(db, hotel, 2026, '2026-03-15');
    const jan = p.months[0];
    expect(p.rooms_from).toBe('pms_rooms');
    expect(jan).toMatchObject({ status: 'ended', rooms: 2, closed_rn: 10, available_rn: 52 });
    expect(jan.actual).toEqual({ sold_rn: 5, room_revenue: 500, commission: 45, occupancy: 0.0962, adr: 100, revpar: 9.62 });
    expect(jan.channels).toEqual([
      { channel: 'booking.com', sold_rn: 3, room_revenue: 300, commission: 45 },
      { channel: 'direct', sold_rn: 2, room_revenue: 200, commission: 0 },
    ]);
  });

  it('another currency is shown apart (P-04); today splits actual and on the books (P-06); unknown tax is counted (P-02)', async () => {
    const p = await performance(db, hotel, 2026, '2026-03-15');
    expect(p.months[1].actual.sold_rn).toBe(1);
    expect(p.months[1].other_currency).toEqual([{ currency: 'TRY', sold_rn: 1, amount: 4000 }]);
    expect(p.months[2]).toMatchObject({ status: 'current', actual: { sold_rn: 1, room_revenue: 100 }, on_the_books: { sold_rn: 2, room_revenue: 200 } });
    expect(p.months[3]).toMatchObject({ status: 'future', on_the_books: { sold_rn: 1, room_revenue: 120 }, nights_tax_unknown: 1 });
  });
});

describe('budget vs actual', () => {
  it('rate and volume effects add up to the variance for ended months (P-07)', async () => {
    const v = await budgetVariance(db, budgetId, '2026-03-15');
    const [jan, feb, mar] = v.months;
    expect(jan.budget).toMatchObject({ sold_rn: 5, room_revenue: 600, adr: 120 });
    expect(jan.variance).toMatchObject({ room_revenue: -100, rate_effect: -100, volume_effect: 0, adr: -20, sold_rn: 0 });
    expect(feb.variance).toMatchObject({ room_revenue: -200, rate_effect: 0, volume_effect: -200, sold_rn: -2 });
    expect(mar.variance).toBeNull();
    expect(mar.pace).toMatchObject({ sold_rn: 3, room_revenue: 300 });
    expect(v.year_to_date).toMatchObject({ months: [1, 2], budget_room_revenue: 900, actual_room_revenue: 600, variance: -300, rate_effect: -100, volume_effect: -200 });
  });

  it('year-end forecast: ended months actual, the rest budget; OTB alongside (P-08)', async () => {
    const v = await budgetVariance(db, budgetId, '2026-03-15');
    expect(v.forecast).toMatchObject({ room_revenue: 600, budget_room_revenue: 900, vs_budget: -300, vs_budget_pct: -0.3333,
      remaining_on_the_books: { sold_rn: 4, room_revenue: 420 } });
    expect(v.warnings).toEqual(['tax_unknown', 'other_currency_not_converted']);
  });
});

describe('budget suggestion', () => {
  it('last year from the PMS, source-tagged; months without sales are left empty (P-09)', async () => {
    const s = await budgetSuggestion(db, hotel, 2027, '2027-02-10');
    expect(s).toMatchObject({ based_on_year: 2026, has_history: true, currency: 'EUR' });
    expect(s.months[0]).toEqual({ month: 1, open_days: 31, closed_room_nights: 10, occupancy: 0.0962, adr: 100, source: 'pms', note: null });
    expect(s.months[4]).toMatchObject({ month: 5, occupancy: null, adr: null, source: null, note: 'no_sales_last_year' });
    expect(s.channels).toEqual([
      { name: 'direct', share: 0.5882, commission: 0, source: 'pms' },
      { name: 'booking.com', share: 0.2941, commission: 0.15, source: 'pms' },
      { name: 'expedia', share: 0.1176, commission: 0, source: 'pms' },
    ]);
    expect(s.not_from_pms).toContain('expenses');
  });

  it('a hotel without history gets an empty suggestion, nothing invented', async () => {
    const s = await budgetSuggestion(db, other, 2027, '2027-02-10');
    expect(s.has_history).toBe(false);
    expect(s.months.every((m) => m.occupancy === null)).toBe(true);
    expect(s.channels).toEqual([]);
  });
});

describe('API', () => {
  it('the owner reads performance, variance and the suggestion', async () => {
    const p = await app.inject({ method: 'GET', url: `/v1/hotels/${hotel}/performance?year=2026`, headers: bearer(owner.token) });
    expect(p.statusCode).toBe(200);
    expect(p.json().months[0].actual.sold_rn).toBe(5);
    const v = await app.inject({ method: 'GET', url: `/v1/budgets/${budgetId}/variance`, headers: bearer(owner.token) });
    expect(v.statusCode).toBe(200);
    expect(v.json().months).toHaveLength(12);
    const s = await app.inject({ method: 'GET', url: `/v1/hotels/${hotel}/budget-suggestion?year=2027`, headers: bearer(owner.token) });
    expect(s.statusCode).toBe(200);
  });

  it('staff cannot see financial reports (403); another hotel gets 404; no login 401; year is required', async () => {
    expect((await app.inject({ method: 'GET', url: `/v1/hotels/${hotel}/performance?year=2026`, headers: bearer(staff.token) })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: `/v1/budgets/${budgetId}/variance`, headers: bearer(staff.token) })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: `/v1/hotels/${hotel}/performance?year=2026`, headers: bearer(outsider.token) })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/v1/budgets/${budgetId}/variance`, headers: bearer(outsider.token) })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/v1/hotels/${hotel}/performance?year=2026` })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: `/v1/hotels/${hotel}/performance`, headers: bearer(owner.token) })).statusCode).toBe(400);
  });
});

describe('value sources (K-02)', () => {
  it('sources and assumptions are stored with the budget and do not change the result', async () => {
    const { getBudget, updateDraft } = await import('../src/modules/budget/repository.js');
    const before = await getBudget(db, budgetId);
    const months = before.active_version.input.months;
    await updateDraft(db, budgetId, { months, sources: { 'months.0.adr': { src: 'user', by: 'Cenk', was: 110, was_src: 'pms' } }, assumptions: { adr_change: 0.08 } });
    const after = await getBudget(db, budgetId);
    expect(after.active_version.input.sources).toEqual({ 'months.0.adr': { src: 'user', by: 'Cenk', was: 110, was_src: 'pms' } });
    expect(after.active_version.input.assumptions).toEqual({ adr_change: 0.08 });
    expect(after.active_version.result.lines.R01).toEqual(before.active_version.result.lines.R01);
  });
});
