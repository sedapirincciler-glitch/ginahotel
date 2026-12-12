/**
 * Demo API: the same paths, bodies and error codes as the real API (src/api/v1), served in the browser.
 * Each request calls the same module functions the real routes call, inside the same hotel transaction (RLS).
 * There is no login in the demo: the viewer acts as the demo hotel's owner. The real build uses the real API.
 * Requests run one at a time (PGlite has one connection).
 */
import { tx, type Db } from '../../../src/db.js';
import * as auth from '../../../src/modules/auth/repository.js';
import * as setup from '../../../src/modules/pms/setup.js';
import * as ops from '../../../src/modules/pms/operations.js';
import { closeAlert, listAlerts } from '../../../src/modules/pms/alerts.js';
import { closeFolio, ensureFolio, folioSummary, FolioError, postLine, reverseLine } from '../../../src/modules/folio/folio.js';
import { BookingError, guestReservation, hold, quote, receivePaymentWebhook, startPayment, expireHolds } from '../../../src/modules/booking/engine.js';
import { getChannelConnection, processInbox, receiveWebhook } from '../../../src/modules/channel/ingest.js';
import { getAdapter } from '../../../src/modules/channel/registry.js';
import { pushAri } from '../../../src/modules/channel/ari.js';
import { fakeWebhook } from '../../../src/modules/channel/adapters/fake.js';
import { completeFakePayment, type FakePaymentState } from '../../../src/integration/adapters/fake-payment.js';
import type { FakeState } from '../../../src/modules/channel/adapters/fake.js';
import type { BookingEvent } from '../../../src/modules/channel/types.js';
import { PmsError } from '../../../src/modules/pms/setup.js';
import * as ck from '../../../src/modules/checkin/checkin.js';
import { IntegrationError } from '../../../src/integration/errors.js';
import { runDueJobs } from '../../../src/integration/jobs.js';
import { startBalancePayment } from '../../../src/modules/booking/engine.js';
import { completeFakeIdentity, pressFakeLock, type FakeIdentityState, type FakeKbsState, type FakeLockState, type FakeMessagingState } from '../../../src/integration/adapters/fake-checkin.js';
import { budgetSuggestion, budgetVariance, performance } from '../../../src/modules/budget/performance.js';
import { approve, BudgetError, createBudget, getBudget, listBudgets, openRevision, updateDraft } from '../../../src/modules/budget/repository.js';
import { BudgetInputError } from '../../../src/modules/budget/types.js';
import { listModules, moduleGate, ModuleError, setModule } from '../../../src/modules/platform/modules.js';
import * as tk from '../../../src/modules/tasks/tasks.js';
import * as prop from '../../../src/modules/property/property.js';
import * as ob from '../../../src/modules/onboarding/onboarding.js';
import * as mv from '../../../src/modules/pms/move.js';
import * as ws from '../../../src/modules/website/website.js';
import * as fin from '../../../src/modules/finance/finance.js';
import * as falerts from '../../../src/modules/finance/alerts.js';
import * as rev from '../../../src/modules/revenue/revenue.js';
import * as auto from '../../../src/modules/revenue/auto.js';
import * as shop from '../../../src/modules/revenue/shop.js';
import * as chat from '../../../src/modules/guestchat/chat.js';
import * as rv from '../../../src/modules/reviews/reviews.js';
import type { FakeEmailState } from '../../../src/integration/adapters/fake-email.js';
import { fakeDocumentExtractor } from '../../../src/integration/adapters/fake-document-ai.js';
const extractor = fakeDocumentExtractor();
import { createHash } from 'node:crypto';
import { calculateBudget } from '../../../src/api/v1/budgets.js';

export interface DemoContext {
  db: Db;
  hotelId: string;
  channelConnectionId: string;
  paymentConnectionId: string;
  channelState: FakeState;
  paymentState: FakePaymentState;
  user: { id: string; name: string; email: string };
  locale: 'tr' | 'en';
  /** self check-in providers (fake, behave like Sumsub, Seam, Bulut KBS, WhatsApp) */
  ci: {
    identity: FakeIdentityState; lock: FakeLockState; kbs: FakeKbsState; messaging: FakeMessagingState; email: FakeEmailState;
    identityConnectionId: string; lockConnectionId: string; baseUrl: string;
  };
}

export interface Reply { status: number; body: any }
type Handler = (ctx: DemoContext, p: Record<string, string>, body: any, q: Record<string, string>) => Promise<any>;

const STATUS: Record<string, Record<string, number>> = {
  PmsError: { not_found: 404, conflict: 409, invalid_request: 422, room_occupied: 409, not_available: 409, invalid_state: 409, managed_by_channel: 409, balance_not_zero: 409, room_locked: 409, type_change: 409, capacity: 422 },
  FolioError: { not_found: 404, folio_closed: 409, balance_not_zero: 409, already_reversed: 409, invalid_amount: 422 },
  BudgetError: { not_found: 404, conflict: 409, locked: 409 },
  BookingError: { invalid_request: 422, not_available: 409, not_found: 404, hold_expired: 410, invalid_state: 409, payment_not_configured: 409, booking_disabled: 409 },
};

const H = (ctx: DemoContext, p: Record<string, string>) => {
  if (p.hotelId !== ctx.hotelId) throw new PmsError('not_found', 'Hotel not found');
  return p.hotelId;
};
const inHotel = <T>(ctx: DemoContext, p: Record<string, string>, fn: (c: any, h: string) => Promise<T>) => {
  const h = H(ctx, p);
  return tx(ctx.db, [h], (c) => fn(c, h));
};

const routes: [string, string, Handler][] = [
  // self sign-up (ADR-026): the real auth functions; no email in the demo, so the code comes back (S-07)
  ['POST', '/v1/auth/signup', async (_ctx, _p, b) => {
    if (b.accept_terms !== true) throw new auth.AuthError('invalid_request', 'Terms must be accepted');
    const s = await auth.startSignup(_ctx.db, { name: b.name, email: b.email, password: b.password, hotelName: b.hotel_name, roomCount: b.room_count, currency: b.reporting_currency, locale: b.locale ?? 'tr' });
    return { status: 'code_sent', signup_token: s.token, email: s.email, expires_at: s.expiresAt, dev_code: s.code };
  }],
  ['POST', '/v1/auth/signup/verify', async (ctx, _p, b) => { const r = await auth.verifySignup(ctx.db, b.signup_token, b.code); return { status: 'mfa_setup_required', setup_token: r.token, expires_at: r.expiresAt }; }],
  ['POST', '/v1/auth/mfa/setup', async (ctx, _p, b) => { const s = await auth.startMfaSetup(ctx.db, b.setup_token); return { secret: s.secret, otpauth_url: s.url }; }],
  ['POST', '/v1/auth/mfa/activate', async (ctx, _p, b) => { const s = await auth.completeMfaSetup(ctx.db, b.setup_token, b.code); return { status: 'ok', token: s.token, expires_at: s.expiresAt, recovery_codes: s.recoveryCodes }; }],
  // the demo then switches to the new user's hotel (a real app sends the token on every call instead)
  ['POST', '/demo/session', async (ctx, _p, b) => {
    const u = await auth.resolveSession(ctx.db, b.token);
    if (!u || !u.memberships.size) throw new auth.AuthError('invalid_token', 'No session');
    ctx.user = { id: u.id, name: u.name, email: u.email };
    ctx.hotelId = [...u.memberships.keys()][0];
    return { hotel_id: ctx.hotelId, hotel_name: (await ctx.db.query('select name from hotel where id = $1', [ctx.hotelId])).rows[0].name };
  }],


  ['GET', '/v1/me', async (ctx) => ({ id: ctx.user.id, email: ctx.user.email, name: ctx.user.name, is_platform_admin: false, locale: ctx.locale,
    memberships: [{ hotel_id: ctx.hotelId, hotel_name: (await ctx.db.query('select name from hotel where id = $1', [ctx.hotelId])).rows[0].name, role: 'owner' }] })],
  ['PATCH', '/v1/me', async (ctx, _p, b) => { ctx.locale = b.locale; return { locale: b.locale }; }],

  // setup
  ['GET', '/v1/hotels/:hotelId/inventory', (ctx, p) => inHotel(ctx, p, async (c, h) => ({ room_types: await setup.inventory(c, h) }))],
  ['POST', '/v1/hotels/:hotelId/room-types', (ctx, p, b) => inHotel(ctx, p, async (c, h) => ({ id: await setup.createRoomType(c, h, { code: b.code, name: b.name, adultCapacity: b.adult_capacity, childCapacity: b.child_capacity ?? 0 }) }))],
  ['PATCH', '/v1/hotels/:hotelId/room-types/:id', (ctx, p, b) => inHotel(ctx, p, async (c, h) => { await setup.updateRoomType(c, h, p.id, { code: b.code, name: b.name, adultCapacity: b.adult_capacity, childCapacity: b.child_capacity, active: b.active }); return { ok: true }; })],
  ['POST', '/v1/hotels/:hotelId/rooms', (ctx, p, b) => inHotel(ctx, p, async (c, h) => ({ id: await setup.createRoom(c, h, { roomTypeId: b.room_type_id, number: b.number }) }))],
  ['PATCH', '/v1/hotels/:hotelId/rooms/:id', (ctx, p, b) => inHotel(ctx, p, async (c, h) => { await setup.updateRoom(c, h, p.id, { number: b.number, roomTypeId: b.room_type_id, active: b.active }); return { ok: true }; })],
  ['POST', '/v1/hotels/:hotelId/rate-plans', (ctx, p, b) => inHotel(ctx, p, async (c, h) => ({ id: await setup.createRatePlan(c, h, { roomTypeId: b.room_type_id, code: b.code, name: b.name, currency: b.currency, refundable: b.refundable ?? true, prepaymentRatio: b.prepayment_ratio ?? 0 }) }))],
  ['PATCH', '/v1/hotels/:hotelId/rate-plans/:id', (ctx, p, b) => inHotel(ctx, p, async (c, h) => { await setup.updateRatePlan(c, h, p.id, { code: b.code, name: b.name, refundable: b.refundable, prepaymentRatio: b.prepayment_ratio, active: b.active }); return { ok: true }; })],
  ['PUT', '/v1/hotels/:hotelId/rate-plans/:id/rates', (ctx, p, b) => inHotel(ctx, p, async (c, h) => ({ days: await setup.setRates(c, h, p.id, {
    from: b.from, to: b.to, weekdays: b.weekdays, price: b.price, minStay: b.min_stay, maxStay: b.max_stay,
    closedToArrival: b.closed_to_arrival, closedToDeparture: b.closed_to_departure, stopSell: b.stop_sell }) }))],
  ['GET', '/v1/hotels/:hotelId/room-closures', (ctx, p, _b, q) => inHotel(ctx, p, async (c, h) => ({ closures: await setup.closures(c, h, q.from, q.to) }))],
  ['POST', '/v1/hotels/:hotelId/room-closures', (ctx, p, b) => inHotel(ctx, p, async (c, h) => ({ id: await setup.closeRoom(c, h, { roomId: b.room_id, startDate: b.start_date, endDate: b.end_date, reason: b.reason }) }))],
  ['DELETE', '/v1/hotels/:hotelId/room-closures/:id', (ctx, p) => inHotel(ctx, p, async (c, h) => { await setup.reopenRoom(c, h, p.id); return { ok: true }; })],

  // operations
  ['GET', '/v1/hotels/:hotelId/calendar', (ctx, p, _b, q) => inHotel(ctx, p, (c, h) => ops.calendar(c, h, q.from, q.to))],
  ['GET', '/v1/hotels/:hotelId/reservations', (ctx, p, _b, q) => inHotel(ctx, p, async (c, h) => ({ reservations: await ops.listReservations(c, h, { from: q.from, to: q.to, kind: (q.kind ?? 'stay') as any, status: q.status, q: q.q }) }))],
  ['GET', '/v1/hotels/:hotelId/reservations/:id', (ctx, p) => inHotel(ctx, p, (c, h) => ops.reservationDetail(c, h, p.id))],
  ['POST', '/v1/hotels/:hotelId/reservations', (ctx, p, b) => inHotel(ctx, p, async (c, h) => {
    const id = await ops.createManualReservation(c, h, { checkIn: b.check_in, checkOut: b.check_out, roomTypeId: b.room_type_id, ratePlanId: b.rate_plan_id,
      adults: b.adults, children: b.children ?? 0, guest: b.guest, channel: b.channel, nightlyPrice: b.nightly_price || undefined, userId: ctx.user.id });
    return ops.reservationDetail(c, h, id);
  })],
  ['POST', '/v1/hotels/:hotelId/reservations/:id/cancel', (ctx, p, b) => inHotel(ctx, p, async (c, h) => { await ops.cancelReservation(c, h, p.id, b.reason, ctx.user.id); return ops.reservationDetail(c, h, p.id); })],
  ['PUT', '/v1/hotels/:hotelId/reservations/:id/rooms/:roomLineId', (ctx, p, b) => inHotel(ctx, p, async (c, h) => { await ops.assignRoom(c, h, p.id, p.roomLineId, b.room_id); return ops.reservationDetail(c, h, p.id); })],
  ['POST', '/v1/hotels/:hotelId/reservations/:id/check-in', (ctx, p) => inHotel(ctx, p, async (c, h) => { await ops.checkIn(c, h, p.id); return ops.reservationDetail(c, h, p.id); })],
  ['POST', '/v1/hotels/:hotelId/reservations/:id/check-out', async (ctx, p, b) => { const r = await inHotel(ctx, p, (c, h) => ops.checkOut(c, h, p.id, { force: b?.force, userId: ctx.user.id })); await runDueJobs(ctx.db); return r; }],
  // revenue (ADR-021)
  ['GET', '/v1/hotels/:hotelId/revenue/pace', (ctx, p, _b, q) => inHotel(ctx, p, async (c, h) => rev.pace(c, h, q.from ?? await rev.hotelToday(c, h), Number(q.days ?? 30), q.room_type_id))],
  ['GET', '/v1/hotels/:hotelId/revenue/recommendations', (ctx, p, _b, q) => inHotel(ctx, p, (c, h) => rev.listRecommendations(c, h, q.status === 'decided' ? 'decided' : 'pending'))],
  ['POST', '/v1/hotels/:hotelId/revenue/recommendations/refresh', (ctx, p) => inHotel(ctx, p, (c, h) => auto.refresh(c, h))],
  ['POST', '/v1/hotels/:hotelId/revenue/recommendations/decide', (ctx, p, b) => inHotel(ctx, p, (c, h) => rev.decide(c, h, b.ids ?? [], b, ctx.user.id))],
  ['GET', '/v1/hotels/:hotelId/competitors', (ctx, p, _b, q) => inHotel(ctx, p, async (c, h) => rev.competitors(c, h, q.from ?? await rev.hotelToday(c, h), Number(q.days ?? 30)))],
  ['POST', '/v1/hotels/:hotelId/competitors', (ctx, p, b) => inHotel(ctx, p, (c, h) => rev.saveCompetitor(c, h, b))],
  ['PATCH', '/v1/hotels/:hotelId/competitors/:id', (ctx, p, b) => inHotel(ctx, p, (c, h) => rev.saveCompetitor(c, h, { ...b, id: p.id }))],
  ['DELETE', '/v1/hotels/:hotelId/competitors/:id', (ctx, p) => inHotel(ctx, p, async (c, h) => { await rev.deleteCompetitor(c, h, p.id); return {}; })],
  ['PUT', '/v1/hotels/:hotelId/competitor-rates', (ctx, p, b) => inHotel(ctx, p, (c, h) => rev.saveCompetitorRates(c, h, b.rows ?? [], b.source ?? 'manual', ctx.user.id))],
  ['GET', '/v1/hotels/:hotelId/revenue/shop', (ctx, p) => inHotel(ctx, p, (c, h) => shop.shopStatus(c, h))],
  ['PUT', '/v1/hotels/:hotelId/revenue/shop', (ctx, p, b) => inHotel(ctx, p, (c, h) => shop.setShopSchedule(c, h, b.every_hours ?? null, ctx.user.id))],
  ['POST', '/v1/hotels/:hotelId/revenue/shop', (ctx, p) => inHotel(ctx, p, async (c, h) => {
    const r: any = await shop.shopNow(c, h, 'manual', ctx.user.id);
    if (r.ok === false) throw new rev.RevenueError('provider_failed', 'The provider did not answer; the old prices stay', { error: r.error });
    return r;
  })],
  ['GET', '/v1/hotels/:hotelId/revenue/auto', (ctx, p) => inHotel(ctx, p, (c, h) => auto.overview(c, h))],
  ['PUT', '/v1/hotels/:hotelId/revenue/auto', (ctx, p, b) => inHotel(ctx, p, (c, h) => auto.saveSettings(c, h, b, ctx.user.id))],
  ['POST', '/v1/hotels/:hotelId/revenue/exclusions', (ctx, p, b) => inHotel(ctx, p, (c, h) => auto.addExclusion(c, h, b, ctx.user.id))],
  ['DELETE', '/v1/hotels/:hotelId/revenue/exclusions/:id', (ctx, p) => inHotel(ctx, p, async (c, h) => { await auto.deleteExclusion(c, h, p.id); return {}; })],
  ['GET', '/v1/hotels/:hotelId/revenue/locks', (ctx, p, _b, q) => inHotel(ctx, p, async (c, h) => auto.locks(c, h, q.from ?? await rev.hotelToday(c, h), Number(q.days ?? 60)))],
  ['PUT', '/v1/hotels/:hotelId/revenue/locks', (ctx, p, b) => inHotel(ctx, p, (c, h) => auto.setLock(c, h, b.rate_plan_id, b.days ?? [], !!b.locked, ctx.user.id))],
  ['POST', '/v1/hotels/:hotelId/revenue/recommendations/:id/undo', (ctx, p) => inHotel(ctx, p, (c, h) => auto.undo(c, h, p.id, ctx.user.id))],
  ['GET', '/v1/hotels/:hotelId/revenue/bounds', (ctx, p) => inHotel(ctx, p, (c, h) => rev.bounds(c, h))],
  ['PUT', '/v1/hotels/:hotelId/rate-plans/:id/bounds', (ctx, p, b) => inHotel(ctx, p, (c, h) => rev.setBounds(c, h, p.id, b.floor ?? null, b.ceiling ?? null))],
  // finance core (ADR-020)
  ['GET', '/v1/hotels/:hotelId/dashboard', (ctx, p) => inHotel(ctx, p, (c, h) => fin.dashboard(c, h, true))],
  ['GET', '/v1/hotels/:hotelId/pnl', (ctx, p, _b, q) => inHotel(ctx, p, (c, h) => fin.monthlyPnl(c, h, Number(q.year)))],
  ['GET', '/v1/hotels/:hotelId/pnl/week', (ctx, p, _b, q) => inHotel(ctx, p, (c, h) => fin.weeklyPnl(c, h, q.date))],
  ['GET', '/v1/hotels/:hotelId/on-the-books', (ctx, p, _b, q) => inHotel(ctx, p, (c, h) => fin.otbByDay(c, h, q.from, Number(q.days ?? 14)))],
  ['GET', '/v1/hotels/:hotelId/actuals/:year/:month', (ctx, p) => inHotel(ctx, p, (c, h) => fin.getActuals(c, h, Number(p.year), Number(p.month)))],
  ['PUT', '/v1/hotels/:hotelId/actuals/:year/:month', (ctx, p, b) => inHotel(ctx, p, (c, h) => fin.saveActuals(c, h, Number(p.year), Number(p.month), b.lines ?? [], b.source ?? 'form', ctx.user.id))],
  ['POST', '/v1/hotels/:hotelId/actuals/:year/:month/complete', (ctx, p, b) => inHotel(ctx, p, (c, h) => fin.setComplete(c, h, Number(p.year), Number(p.month), !!b.complete, ctx.user.id))],
  ['GET', '/v1/hotels/:hotelId/alert-thresholds', (ctx, p) => inHotel(ctx, p, async (c, h) => ({ thresholds: await falerts.thresholds(c, h), defaults: falerts.DEFAULTS }))],
  ['PUT', '/v1/hotels/:hotelId/alert-thresholds', (ctx, p, b) => inHotel(ctx, p, async (c, h) => { const t = await falerts.setThreshold(c, h, b.rule, b.key, Number(b.value), ctx.user.id); await falerts.evaluate(c, h); return { thresholds: t }; })],
  ['POST', '/v1/hotels/:hotelId/alerts/evaluate', (ctx, p) => inHotel(ctx, p, (c, h) => falerts.evaluate(c, h))],
  // website and embedded engine (ADR-019)
  ['GET', '/v1/hotels/:hotelId/website', (ctx, p) => inHotel(ctx, p, (c, h) => ws.getSettings(c, h))],
  ['PUT', '/v1/hotels/:hotelId/website', (ctx, p, b) => inHotel(ctx, p, (c, h) => ws.saveSettings(c, h, b, ctx.user.id))],
  ['GET', '/v1/public/sites/:slug', async (ctx, p, _b, q) => { const s = await ws.publicSite(ctx.db, p.slug, q.lang === 'en' ? 'en' : 'tr'); if (!s) throw new ck.CheckinError('not_found', 'Not found'); return s; }],
  // calendar moves (ADR-018)
  ['POST', '/v1/hotels/:hotelId/reservations/:id/move', (ctx, p, b) => inHotel(ctx, p, (c, h) => mv.moveStay(c, h, p.id, { lineId: b.line_id, roomId: b.room_id, checkIn: b.check_in, checkOut: b.check_out, typeChange: b.type_change, dryRun: b.dry_run, userId: ctx.user.id }))],
  ['POST', '/v1/hotels/:hotelId/reservations/:id/rooms/:roomLineId/lock', (ctx, p, b) => inHotel(ctx, p, (c, h) => mv.lockStay(c, h, p.id, p.roomLineId, !!b.locked, ctx.user.id))],
  // onboarding (ADR-017)
  ['GET', '/v1/hotels/:hotelId/onboarding', (ctx, p) => inHotel(ctx, p, (c, h) => ob.getState(c, h))],
  ['PUT', '/v1/hotels/:hotelId/onboarding', (ctx, p, b) => inHotel(ctx, p, (c, h) => ob.saveState(c, h, b, ctx.user.id))],
  ['POST', '/v1/hotels/:hotelId/onboarding/modules', async (ctx, p, b) => ({ modules: await ob.applyModules(ctx.db, H(ctx, p), b.modules ?? [], ctx.user.id) })],
  ['POST', '/v1/hotels/:hotelId/onboarding/extract', (ctx, _p, b) => ob.extract(extractor, String(b.text ?? ''), b.locale ?? 'tr')],
  ['POST', '/v1/hotels/:hotelId/onboarding/import-rooms', (ctx, p, b) => inHotel(ctx, p, async (c, h) => ({ created: await ob.importRooms(c, h, b.room_types ?? []) }))],
  ['POST', '/v1/hotels/:hotelId/consulting-requests', (ctx, p, b) => inHotel(ctx, p, async (c, h) => ({ id: await ob.requestConsulting(c, h, b, ctx.user.id) }))],
  ['POST', '/v1/hotels/:hotelId/onboarding/complete', (ctx, p) => inHotel(ctx, p, (c, h) => ob.complete(c, h, ctx.user.id))],
  // property profile "Tesisim" (ADR-016)
  ['GET', '/v1/hotels/:hotelId/property', (ctx, p) => inHotel(ctx, p, (c, h) => prop.getProfile(c, h))],
  ['PUT', '/v1/hotels/:hotelId/property', (ctx, p, b) => inHotel(ctx, p, (c, h) => prop.saveProfile(c, h, b, ctx.user.id))],
  ['PUT', '/v1/hotels/:hotelId/property/room-types/:id', (ctx, p, b) => inHotel(ctx, p, (c, h) => prop.saveRoomTypeFeatures(c, h, p.id, b))],
  // tasks and housekeeping (ADR-015)
  ['GET', '/v1/hotels/:hotelId/room-board', (ctx, p, _b, q) => inHotel(ctx, p, (c, h) => tk.roomBoard(c, h, q.date))],
  ['PATCH', '/v1/hotels/:hotelId/housekeeping/rooms/:roomId', async (ctx, p, b) => { const r = await inHotel(ctx, p, (c, h) => tk.setRoomStatus(c, h, p.roomId, b, ctx.user.id)); if (r.ready) await ck.issuePinsForRoom(ctx.db, H(ctx, p), r.ready); return { ok: true }; }],
  ['GET', '/v1/hotels/:hotelId/tasks', (ctx, p, _b, q) => inHotel(ctx, p, async (c, h) => ({ tasks: await tk.listTasks(c, h, { status: q.status as any, assignee: q.assignee, roomId: q.room_id, date: q.date }) }))],
  ['POST', '/v1/hotels/:hotelId/tasks', async (ctx, p, b) => ({ id: await inHotel(ctx, p, (c, h) => tk.createTask(c, h, b, ctx.user.id)) })],
  ['POST', '/v1/hotels/:hotelId/tasks/generate', (ctx, p) => inHotel(ctx, p, async (c, h) => ({ created: await tk.generateDaily(c, h) }))],
  ['GET', '/v1/hotels/:hotelId/tasks/:id', (ctx, p) => inHotel(ctx, p, (c, h) => tk.taskDetail(c, h, p.id))],
  ['POST', '/v1/hotels/:hotelId/tasks/:id/actions', async (ctx, p, b) => {
    const r = await inHotel(ctx, p, (c, h) => tk.actOnTask(c, h, p.id, b.action, ctx.user.id, b.action === 'assign' ? b.assigned_to ?? null : undefined));
    if (r.ready) await ck.issuePinsForRoom(ctx.db, H(ctx, p), r.ready);
    return inHotel(ctx, p, (c, h) => tk.taskDetail(c, h, p.id));
  }],
  ['GET', '/v1/hotels/:hotelId/task-measures', (ctx, p, _b, q) => inHotel(ctx, p, (c, h) => tk.measures(c, h, q.from, q.to))],
  ['GET', '/v1/hotels/:hotelId/task-people', (ctx, p) => inHotel(ctx, p, async (c, h) => ({ people: (await c.query(`select u.id, u.name, m.role from membership m join app_user u on u.id = m.user_id where m.hotel_id = $1 order by u.name`, [h])).rows }))],
  ['GET', '/v1/hotels/:hotelId/housekeeping/settings', (ctx, p) => inHotel(ctx, p, async (c, h) => (await c.query('select hk_stayover_days stayover_days, hk_request_minutes request_minutes, pin_requires_clean from hotel where id = $1', [h])).rows[0])],
  ['PUT', '/v1/hotels/:hotelId/housekeeping/settings', (ctx, p, b) => inHotel(ctx, p, async (c, h) => { await c.query('update hotel set hk_stayover_days = $2, hk_request_minutes = $3, pin_requires_clean = $4 where id = $1', [h, b.stayover_days, b.request_minutes, b.pin_requires_clean]); return b; })],
  // reviews (ADR-025)
  ['GET', '/v1/hotels/:hotelId/reviews/summary', (ctx, p) => inHotel(ctx, p, (c, h) => rv.summary(c, h))],
  ['GET', '/v1/hotels/:hotelId/reviews', (ctx, p, _b, q) => inHotel(ctx, p, async (c, h) => ({ reviews: await rv.list(c, h, { status: q.status, source: q.source, topic: q.topic, negative: q.negative === 'true' }) }))],
  ['POST', '/v1/hotels/:hotelId/reviews/analyze', (ctx, p) => inHotel(ctx, p, (c, h) => rv.analyzePending(c, h))],
  ['GET', '/v1/hotels/:hotelId/reviews/:id', (ctx, p) => inHotel(ctx, p, (c, h) => rv.one(c, h, p.id))],
  ['POST', '/v1/hotels/:hotelId/reviews', (ctx, p, b) => inHotel(ctx, p, (c, h) => rv.addReviews(c, h, b.rows ?? [], ctx.user.id))],
  ['POST', '/v1/hotels/:hotelId/reviews/:id/draft', (ctx, p) => inHotel(ctx, p, (c, h) => rv.draft(c, h, p.id))],
  ['POST', '/v1/hotels/:hotelId/reviews/:id/decision', (ctx, p, b) => inHotel(ctx, p, (c, h) => rv.decide(c, h, p.id, b, ctx.user.id))],
  // guest chat (ADR-024)
  ['GET', '/v1/checkin/:token/chat', (ctx, p) => chat.guestRead(ctx.db, p.token)],
  ['POST', '/v1/checkin/:token/chat', (ctx, p, b) => chat.guestSend(ctx.db, p.token, b.text ?? '', b.locale === 'en' ? 'en' : 'tr')],
  ['GET', '/v1/hotels/:hotelId/conversations', (ctx, p) => inHotel(ctx, p, async (c, h) => ({ conversations: await chat.conversations(c, h), settings: await chat.chatSettings(c, h) }))],
  ['GET', '/v1/hotels/:hotelId/conversations/:id', (ctx, p) => inHotel(ctx, p, (c, h) => chat.staffThread(c, h, p.id))],
  ['POST', '/v1/hotels/:hotelId/conversations/:id/messages', (ctx, p, b) => inHotel(ctx, p, (c, h) => chat.staffReply(c, h, p.id, b.text ?? '', ctx.user.id))],
  ['POST', '/v1/hotels/:hotelId/conversations/:id/hand-back', (ctx, p) => inHotel(ctx, p, (c, h) => chat.handBack(c, h, p.id))],
  ['PUT', '/v1/hotels/:hotelId/chat-settings', (ctx, p, b) => inHotel(ctx, p, (c, h) => chat.setAssistant(c, h, !!b.assistant))],
  ['POST', '/v1/checkin/:token/requests', async (ctx, p, b) => {
    const row = (await ctx.db.query('select hotel_id, reservation_id from checkin where token_hash = $1', [createHash('sha256').update(p.token).digest('hex')])).rows[0];
    if (!row) throw new ck.CheckinError('not_found', 'Not found');
    return { id: await tx(ctx.db, [row.hotel_id], (c) => tk.guestRequest(c, row.hotel_id, row.reservation_id, b.text, b.category)) };
  }],
  // self check-in (ADR-013): staff
  ['GET', '/v1/hotels/:hotelId/checkins', (ctx, p, _b, q) => inHotel(ctx, p, async (c, h) => ({ arrivals: await ck.listArrivals(c, h, q.date) }))],
  ['GET', '/v1/hotels/:hotelId/checkins/:id', (ctx, p) => inHotel(ctx, p, (c, h) => ck.checkinDetail(c, h, p.id))],
  ['POST', '/v1/hotels/:hotelId/reservations/:id/checkin-link', async (ctx, p) => { const r = await ck.sendLink(ctx.db, H(ctx, p), p.id, ctx.ci.baseUrl, ctx.user.id); return { checkin_id: r.checkinId, link: r.link }; }],
  ['POST', '/v1/hotels/:hotelId/checkins/:id/guests/:guestId/decision', async (ctx, p, b) => { await ck.decideGuest(ctx.db, H(ctx, p), p.id, p.guestId, b.decision, b.reason, ctx.user.id); return inHotel(ctx, p, (c, h) => ck.checkinDetail(c, h, p.id)); }],
  ['POST', '/v1/hotels/:hotelId/checkins/:id/pin', async (ctx, p, b) => {
    if (b?.resend) await ck.resendPin(ctx.db, H(ctx, p), p.id, ctx.user.id); else await ck.issuePinIfDue(ctx.db, H(ctx, p), p.id, { force: true, userId: ctx.user.id });
    return inHotel(ctx, p, (c, h) => ck.checkinDetail(c, h, p.id));
  }],
  // self check-in: guest (link)
  ['GET', '/v1/checkin/:token', (ctx, p) => ck.guestView(ctx.db, p.token)],
  ['POST', '/v1/checkin/:token/guests/:ordinal/consent', async (ctx, p, b) => { await ck.giveConsent(ctx.db, p.token, Number(p.ordinal), b); return { ok: true }; }],
  ['POST', '/v1/checkin/:token/guests/:ordinal/verification', (ctx, p, b) => ck.startVerification(ctx.db, p.token, Number(p.ordinal), b?.locale ?? 'tr')],
  ['POST', '/v1/checkin/:token/arrival', async (ctx, p, b) => { await ck.setArrival(ctx.db, p.token, b); return { ok: true }; }],
  ['POST', '/v1/checkin/:token/payment', async (ctx, p, b) => { const k = await ck.reservationForToken(ctx.db, p.token); const r = await startBalancePayment(ctx.db, k.hotel_id, k.reservation_id, b.return_url); return { payment_id: r.paymentId, checkout_url: r.checkoutUrl, amount: r.amount, currency: r.currency }; }],
  // performance (ADR-011)
  ['GET', '/v1/hotels/:hotelId/performance', (ctx, p, _b, q) => performance(ctx.db, H(ctx, p), Number(q.year))],
  ['GET', '/v1/hotels/:hotelId/budgets', async (ctx, p) => ({ budgets: await listBudgets(ctx.db, H(ctx, p)) })],
  ['GET', '/v1/budgets/:id/variance', (ctx, p) => budgetVariance(ctx.db, p.id)],
  // budgets (K-01: form and Excel edit the same draft)
  ['POST', '/v1/budgets/calculate', async (_ctx, _p, b) => calculateBudget(b)],
  ['GET', '/v1/hotels/:hotelId/budget-suggestion', (ctx, p, _b, q) => budgetSuggestion(ctx.db, H(ctx, p), Number(q.year))],
  ['POST', '/v1/hotels/:hotelId/budgets', async (ctx, p, b) => { const { year, ...body } = b; return getBudget(ctx.db, await createBudget(ctx.db, H(ctx, p), year, body, { name: ctx.user.name, userId: ctx.user.id })); }],
  ['GET', '/v1/budgets/:id', (ctx, p) => getBudget(ctx.db, p.id)],
  ['PUT', '/v1/budgets/:id', async (ctx, p, b) => { await updateDraft(ctx.db, p.id, b); return getBudget(ctx.db, p.id); }],
  ['POST', '/v1/budgets/:id/approve', async (ctx, p) => { await approve(ctx.db, p.id, { name: ctx.user.name, userId: ctx.user.id }); return getBudget(ctx.db, p.id); }],
  ['POST', '/v1/budgets/:id/revisions', async (ctx, p, b) => { await openRevision(ctx.db, p.id, { reason: b.reason, requested_by: b.requested_by }, b.budget, { name: ctx.user.name, userId: ctx.user.id }); return getBudget(ctx.db, p.id); }],
  ['GET', '/v1/hotels/:hotelId/alerts', (ctx, p, _b, q) => inHotel(ctx, p, async (c, h) => ({ alerts: await listAlerts(c, h, (q.status ?? 'open') as any) }))],
  ['POST', '/v1/hotels/:hotelId/alerts/:id/close', (ctx, p) => inHotel(ctx, p, async (c, h) => { await closeAlert(c, h, Number(p.id)); return { ok: true }; })],

  // folio
  ['GET', '/v1/hotels/:hotelId/reservations/:id/folio', (ctx, p) => inHotel(ctx, p, async (c, h) => folioSummary(c, await ensureFolio(c, h, p.id)))],
  ['POST', '/v1/hotels/:hotelId/reservations/:id/folio/lines', (ctx, p, b) => inHotel(ctx, p, async (c, h) => {
    if ((b.kind === 'payment') !== (b.method != null)) throw new FolioError('invalid_amount', 'method is required for payments and only for payments');
    const folioId = await ensureFolio(c, h, p.id);
    const currency = (await c.query('select currency from folio where id = $1', [folioId])).rows[0].currency;
    const lineId = await postLine(c, { hotelId: h, folioId, kind: b.kind, description: b.description, amount: b.amount, currency, method: b.method, idempotencyKey: b.idempotency_key, userId: ctx.user.id });
    return { line_id: lineId, folio: await folioSummary(c, folioId) };
  })],
  ['POST', '/v1/hotels/:hotelId/reservations/:id/folio/lines/:lineId/reverse', (ctx, p, b) => inHotel(ctx, p, async (c, h) => {
    const folioId = await ensureFolio(c, h, p.id);
    const lineId = await reverseLine(c, h, folioId, Number(p.lineId), b.reason, ctx.user.id);
    return { line_id: lineId, folio: await folioSummary(c, folioId) };
  })],
  ['POST', '/v1/hotels/:hotelId/reservations/:id/folio/close', (ctx, p) => inHotel(ctx, p, async (c, h) => {
    const folioId = await ensureFolio(c, h, p.id);
    await closeFolio(c, folioId, ctx.user.id);
    return folioSummary(c, folioId);
  })],

  // own booking engine (public in the real API)
  ['POST', '/v1/booking/hotels/:hotelId/quote', async (ctx, p, b) => ({ offers: await quote(ctx.db, p.hotelId, { checkIn: b.check_in, checkOut: b.check_out, adults: b.adults, children: b.children ?? 0 }) })],
  ['POST', '/v1/booking/hotels/:hotelId/holds', async (ctx, p, b) => {
    const r = await hold(ctx.db, p.hotelId, { checkIn: b.check_in, checkOut: b.check_out, adults: b.adults, children: b.children ?? 0,
      roomTypeId: b.room_type_id, ratePlanId: b.rate_plan_id, guest: b.guest, idempotencyKey: b.idempotency_key });
    return { id: r.id, status: r.status, total: r.total, currency: r.currency, payment_status: r.paymentStatus, hold_expires_at: r.holdExpiresAt,
      prepayment_ratio: r.prepaymentRatio, prepayment_amount: r.prepaymentAmount, guest_token: r.guestToken };
  }],
  ['POST', '/v1/booking/reservations/:id/payment', async (ctx, p, b, q) => {
    const r = await startPayment(ctx.db, p.id, q.guest_token, b.return_url);
    return { payment_id: r.paymentId, checkout_url: r.checkoutUrl, amount: r.amount, currency: r.currency };
  }],
  ['GET', '/v1/booking/reservations/:id', async (ctx, p, _b, q) => {
    const r = await guestReservation(ctx.db, p.id, q.guest_token);
    return { id: r.id, status: r.status, total: r.total, currency: r.currency, payment_status: r.paymentStatus, prepayment_amount: r.prepaymentAmount };
  }],

  // demo-only helpers (in real life these are the OTA / payment provider, not our API)
  ['GET', '/demo/info', async (ctx) => {
    const maps = (await ctx.db.query(
      `select m.kind, m.external_id, m.internal_id, coalesce(rt.name, rp.name) as name, rp.room_type_id as plan_room_type
       from channel_mapping m left join room_type rt on rt.id = m.internal_id left join rate_plan rp on rp.id = m.internal_id
       where m.connection_id = $1 order by m.external_id`, [ctx.channelConnectionId])).rows;
    return { hotel_id: ctx.hotelId, channel_connection_id: ctx.channelConnectionId, mappings: maps };
  }],
  ['POST', '/demo/channel/send', async (ctx, _p, b) => sendChannelEvent(ctx, b.booking as BookingEvent, b.event_id, b.bad_signature)],
  ['POST', '/demo/payment/complete', async (ctx, _p, b) => {
    const w = completeFakePayment(ctx.paymentState, b.provider_payment_id, b.status);
    const applied = await receivePaymentWebhook(ctx.db, ctx.paymentConnectionId, w.body, w.headers);
    return { applied };
  }],
  ['POST', '/demo/expire-holds', async (ctx) => ({ expired: await expireHolds(ctx.db) })],
  // demo-only: what the identity provider, the lock and the phone do in real life
  ['POST', '/demo/identity/complete', async (ctx, _p, b) => {
    const w = completeFakeIdentity(ctx.ci.identity, b.session_ref, b.outcome, { givenName: b.given_name, familyName: b.family_name, documentType: b.document_type, nationality: b.nationality });
    return { applied: await ck.receiveIdentityWebhook(ctx.db, ctx.ci.identityConnectionId, w.body, w.headers) };
  }],
  ['GET', '/v1/hotels/:hotelId/modules', async (ctx) => ({ modules: await tx(ctx.db, [ctx.hotelId], (c) => listModules(c, ctx.hotelId)) })],
  ['PUT', '/v1/hotels/:hotelId/modules/:key', async (ctx, p, b) => ({ modules: await setModule(ctx.db, ctx.hotelId, p.key, !!b.enabled, ctx.user.id) })],
  ['POST', '/demo/lock/press', async (ctx, _p, b) => {
    const dev = (await ctx.db.query(`select ld.device_ref from lock_device ld join room r on r.id = ld.room_id where r.number = $1 and r.hotel_id = $2`, [b.room, ctx.hotelId])).rows[0];
    if (!dev) return { opened: false };
    const code = String(b.code ?? '').replace(/\s/g, '');
    // demo: pressed at the arrival time if it is earlier now (the code works only from 14:00 on the arrival day)
    const entry = [...ctx.ci.lock.codes.values()].find((x) => x.deviceRef === dev.device_ref && x.code === code && x.state === 'set');
    const at = entry ? new Date(Math.max(Date.now(), entry.validFrom.getTime() + 5 * 60000)) : new Date();
    const w = pressFakeLock(ctx.ci.lock, dev.device_ref, code, at);
    if (!w) return { opened: false };
    await ck.receiveLockWebhook(ctx.db, ctx.ci.lockConnectionId, w.body, w.headers);
    await runDueJobs(ctx.db); // KBS reports
    return { opened: true };
  }],
  ['POST', '/demo/lock/online', async (ctx, _p, b) => {
    const dev = (await ctx.db.query(`select ld.device_ref from lock_device ld join room r on r.id = ld.room_id where r.number = $1 and r.hotel_id = $2`, [b.room, ctx.hotelId])).rows[0];
    const d = dev && ctx.ci.lock.devices.get(dev.device_ref);
    if (d) d.online = !!b.online;
    return { room: b.room, online: d?.online ?? null };
  }],
  ['GET', '/demo/phone', async (ctx) => ({ messages: [...ctx.ci.messaging.sent].reverse().map((m) => ({ at: m.at, channel: m.channel, template: m.template, text: m.text })),
    kbs: ctx.ci.kbs.reports.map((r) => ({ kind: r.kind, name: `${r.guest.givenName} ${r.guest.familyName}`, room: r.roomNo, at: r.at })),
    locks: [...ctx.ci.lock.devices.values()].map((d) => ({ device: d.deviceRef, online: d.online })),
    emails: [...ctx.ci.email.sent].reverse().map((m) => ({ to: m.to.email, subject: m.subject, text: m.text, tag: m.tag })) })],
  ['POST', '/demo/run-jobs', async (ctx) => ({ ...(await runDueJobs(ctx.db)), pins: await ck.issueDuePins(ctx.db), tasks: await tk.runTaskJobs(ctx.db) })],
];

/** What a real channel manager does: sends a signed webhook. Here it goes through the real ingest path. */
async function sendChannelEvent(ctx: DemoContext, booking: BookingEvent, eventId: string, badSignature?: boolean) {
  const w = fakeWebhook(eventId, booking);
  if (badSignature) w.headers['x-signature'] = '00'.repeat(32);
  const conn = await getChannelConnection(ctx.db, ctx.channelConnectionId);
  const adapter = getAdapter(conn.provider);
  const steps: { step: string; ok: boolean; detail?: any }[] = [];
  let saved: { saved: number } | undefined;
  try {
    saved = await receiveWebhook(ctx.db, adapter, conn, w.body, w.headers) as any;
    steps.push({ step: 'signature', ok: true });
  } catch {
    steps.push({ step: 'signature', ok: false });
    return { http_status: 401, steps, payload: JSON.parse(w.body.toString('utf8')), headers: w.headers };
  }
  const inboxRow = (await ctx.db.query('select status from integration_inbox where connection_id = $1 and external_event_id = $2', [conn.id, eventId])).rows[0];
  steps.push({ step: 'inbox', ok: true, detail: { duplicate: !saved || (saved as any).saved === 0 || inboxRow?.status !== 'received' } });
  const processed = await processInbox(ctx.db, conn, adapter);
  steps.push({ step: 'process', ok: processed.error === 0, detail: processed });
  const res = (await ctx.db.query(
    `select id, status, overbooked, unmapped, external_version from reservation where connection_id = $1 and external_id = $2`, [conn.id, booking.externalId])).rows[0];
  if (res) steps.push({ step: 'reservation', ok: !res.overbooked && !res.unmapped, detail: res });
  const before = ctx.channelState.pushes.length;
  const pushed = await pushAri(ctx.db, adapter, conn);
  steps.push({ step: 'ari', ok: true, detail: { ...pushed, updates: ctx.channelState.pushes.slice(before).flat().slice(0, 6) } });
  return { http_status: 200, steps, payload: JSON.parse(w.body.toString('utf8')), headers: w.headers, reservation_id: res?.id };
}

let queue: Promise<unknown> = Promise.resolve();

export function handle(ctx: DemoContext, method: string, url: string, body?: unknown): Promise<Reply> {
  const run = async (): Promise<Reply> => {
    const u = new URL(url, 'http://demo');
    const parts = u.pathname.split('/').filter(Boolean);
    for (const [m, pattern, fn] of routes) {
      if (m !== method) continue;
      const pp = pattern.split('/').filter(Boolean);
      if (pp.length !== parts.length) continue;
      const params: Record<string, string> = {};
      if (!pp.every((seg, i) => (seg.startsWith(':') ? ((params[seg.slice(1)] = decodeURIComponent(parts[i])), true) : seg === parts[i]))) continue;
      try {
        const pub = pattern.startsWith('/v1/checkin/') || pattern.startsWith('/v1/booking/');
        const gate = await moduleGate(ctx.db, pattern, params, pub ? undefined : () => true);
        if (gate) return gate;
        const r = await fn(ctx, params, body ?? {}, Object.fromEntries(u.searchParams));
        if (method !== 'GET') await runDueJobs(ctx.db); // the demo's worker: queued emails, KBS reports, refunds go out at once
        return { status: method === 'POST' && /\/(reservations|room-types|rooms|rate-plans|room-closures|lines|holds|budgets|revisions|checkin-link|tasks|requests|consulting-requests)$/.test(u.pathname) ? 201 : 200, body: r };
      } catch (e: any) {
        if (e instanceof auth.AuthError) return { status: ({ invalid_credentials: 401, invalid_code: 401, invalid_token: 401, weak_password: 422, conflict: 409, not_found: 404, too_many_attempts: 429, invalid_request: 422 } as const)[e.code], body: { error: e.code, message: e.message, params: {} } };
        if (e instanceof ck.CheckinError) return { status: ({ not_found: 404, invalid_state: 409, consent_required: 422, not_configured: 409, too_many_attempts: 409 } as const)[e.code], body: { error: e.code, message: e.message, params: e.params } };
        if (e instanceof IntegrationError) return { status: 502, body: { error: 'provider_error', message: 'An external service did not respond; try again', params: {} } };
        if (e instanceof rv.ReviewError) return { status: ({ not_found: 404, invalid_request: 422, no_provider: 409, duplicate: 409 } as Record<string, number>)[e.code], body: { error: `rv_${e.code}`, message: e.message, params: e.params } };
        if (e instanceof chat.ChatError) return { status: ({ not_found: 404, rate_limited: 429, invalid_request: 422 } as Record<string, number>)[e.code], body: { error: `chat_${e.code}`, message: e.message, params: {} } };
        if (e instanceof rev.RevenueError) return { status: ({ not_found: 404, conflict: 409, not_pending: 409, price_changed: 409, no_provider: 409, provider_failed: 502 } as Record<string, number>)[e.code] ?? 422, body: { error: `rev_${e.code}`, message: e.message, params: e.params } };
        if (e instanceof fin.FinanceError) return { status: e.code === 'not_found' ? 404 : 422, body: { error: e.code === 'invalid_request' ? 'invalid_actuals' : e.code, message: e.message, params: e.params } };
        if (e instanceof ws.WebsiteError) return { status: e.code === 'conflict' ? 409 : e.code === 'not_found' ? 404 : 422, body: { error: e.code === 'conflict' ? 'slug_taken' : e.code, message: e.message, params: e.params } };
        if (e instanceof ob.OnboardingError) return { status: e.code === 'conflict' ? 409 : 422, body: { error: e.code, message: e.message, params: e.params } };
        if (e instanceof prop.PropertyError) return { status: e.code === 'not_found' ? 404 : 422, body: { error: e.code, message: e.message, params: e.params } };
        if (e instanceof tk.TaskError) return { status: ({ not_found: 404, invalid_state: 409, invalid_request: 422 } as const)[e.code], body: { error: e.code, message: e.message, params: e.params } };
        if (e instanceof ModuleError) return { status: e.code === 'unknown_module' ? 404 : 409, body: { error: `module_${e.code}`, message: e.message, params: e.params } };
        if (e instanceof BudgetInputError) return { status: 422, body: { error: 'invalid_budget_input', message: e.message, params: {} } };
        if (e instanceof BudgetError) return { status: e.code === 'not_found' ? 404 : 409, body: { error: e.code === 'locked' ? 'budget_locked' : e.code, message: e.message, params: {} } };
        const map = STATUS[e?.constructor?.name] ?? (e instanceof PmsError ? STATUS.PmsError : e instanceof FolioError ? STATUS.FolioError : e instanceof BookingError ? STATUS.BookingError : undefined);
        if (map && e.code in map) return { status: map[e.code], body: { error: e.code, message: e.message, params: e.params ?? {} } };
        if (e?.code === '23505') return { status: 409, body: { error: 'conflict', message: e.message } };
        console.error(e);
        return { status: 500, body: { error: 'internal', message: String(e?.message ?? e) } };
      }
    }
    return { status: 404, body: { error: 'not_found', message: `${method} ${u.pathname}` } };
  };
  const p = queue.then(run, run);
  queue = p.catch(() => undefined);
  return p;
}
