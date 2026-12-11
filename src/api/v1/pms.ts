/**
 * PMS API (ADR-009). Login required; every route checks the hotel role (not a member → 404, too weak → 403).
 * Errors are codes with params; the UI translates them (ADR-007).
 *
 * Setup (pms.setup; closures: rooms.close):
 *   GET   /v1/hotels/:hotelId/inventory
 *   POST  /v1/hotels/:hotelId/room-types            PATCH …/room-types/:id
 *   POST  /v1/hotels/:hotelId/rooms                 PATCH …/rooms/:id
 *   POST  /v1/hotels/:hotelId/rate-plans            PATCH …/rate-plans/:id
 *   PUT   /v1/hotels/:hotelId/rate-plans/:id/rates  (range, weekdays, only the fields given)
 *   GET   /v1/hotels/:hotelId/room-closures?from&to POST …/room-closures   DELETE …/room-closures/:id
 * Operations (reservations.read / reservations.write):
 *   GET   /v1/hotels/:hotelId/calendar?from&to
 *   GET   /v1/hotels/:hotelId/reservations?from&to&kind&status&q
 *   GET   /v1/hotels/:hotelId/reservations/:id
 *   POST  /v1/hotels/:hotelId/reservations          (manual)
 *   POST  …/reservations/:id/cancel   …/check-in   …/check-out
 *   PUT   …/reservations/:id/rooms/:roomLineId      { room_id | null }
 *   GET   /v1/hotels/:hotelId/alerts?status          POST …/alerts/:id/close
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { tx, type Db, type Tx } from '../../db.js';
import * as mv from '../../modules/pms/move.js';
import type { Action } from '../../modules/auth/permissions.js';
import * as setup from '../../modules/pms/setup.js';
import * as ops from '../../modules/pms/operations.js';
import { closeAlert, listAlerts } from '../../modules/pms/alerts.js';
import { requireHotelPermission, requireSession, sessionUser } from '../guard.js';

const uuid = { type: 'string', format: 'uuid' } as const;
const date = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' } as const;
const money = { type: 'string', pattern: '^\\d{1,9}(\\.\\d{1,2})?$' } as const;
const code = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,20}$' } as const;
const name = { type: 'string', minLength: 1, maxLength: 100 } as const;
const security = [{ bearer: [] }];
const hotelParams = (extra: Record<string, unknown> = {}) => ({
  type: 'object', properties: { hotelId: uuid, ...extra }, required: ['hotelId', ...Object.keys(extra)],
});
const body = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', additionalProperties: false, properties, required, minProperties: 1 });

// Bodies are validated by the JSON schema of each route before the handler runs
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type B = Record<string, any>;
type P = { hotelId: string; id: string; roomLineId: string };

export function pmsRoutes(db: Db) {
  return async (app: FastifyInstance) => {
    app.addHook('onRequest', requireSession(db));

    /** Checks the role, then runs inside the hotel's transaction (RLS) */
    const inHotel = <T>(req: FastifyRequest, action: Action, fn: (c: Tx, hotelId: string, userId: string) => Promise<T>) => {
      const hotelId = (req.params as P).hotelId;
      requireHotelPermission(req, hotelId, action);
      return tx(db, [hotelId], (c) => fn(c, hotelId, sessionUser(req).id));
    };

    // ---------- Setup ----------
    const tags = ['pms-setup'];
    app.get('/v1/hotels/:hotelId/inventory', { schema: { tags, security, params: hotelParams(), summary: 'Room types with rooms and rate plans' } },
      (req) => inHotel(req, 'reservations.read', async (c, h) => ({ room_types: await setup.inventory(c, h) })));

    const roomType = { code, name, adult_capacity: { type: 'integer', minimum: 1, maximum: 20 }, child_capacity: { type: 'integer', minimum: 0, maximum: 20 }, active: { type: 'boolean' } };
    app.post<{ Params: P; Body: B }>('/v1/hotels/:hotelId/room-types', {
      schema: { tags, security, params: hotelParams(), body: body(roomType, ['code', 'name', 'adult_capacity']) },
    }, async (req, reply) => {
      const b = req.body;
      const id = await inHotel(req, 'pms.setup', (c, h) => setup.createRoomType(c, h, { code: b.code, name: b.name, adultCapacity: b.adult_capacity, childCapacity: b.child_capacity ?? 0 }));
      return reply.code(201).send({ id });
    });
    app.patch<{ Params: P; Body: B }>('/v1/hotels/:hotelId/room-types/:id', {
      schema: { tags, security, params: hotelParams({ id: uuid }), body: body(roomType) },
    }, async (req) => {
      const b = req.body;
      await inHotel(req, 'pms.setup', (c, h) => setup.updateRoomType(c, h, req.params.id, { code: b.code, name: b.name, adultCapacity: b.adult_capacity, childCapacity: b.child_capacity, active: b.active }));
      return { ok: true };
    });

    app.post<{ Params: P; Body: B }>('/v1/hotels/:hotelId/rooms', {
      schema: { tags, security, params: hotelParams(), body: body({ room_type_id: uuid, number: { type: 'string', minLength: 1, maxLength: 20 } }, ['room_type_id', 'number']) },
    }, async (req, reply) => {
      const id = await inHotel(req, 'pms.setup', (c, h) => setup.createRoom(c, h, { roomTypeId: req.body.room_type_id, number: req.body.number }));
      return reply.code(201).send({ id });
    });
    app.patch<{ Params: P; Body: B }>('/v1/hotels/:hotelId/rooms/:id', {
      schema: { tags, security, params: hotelParams({ id: uuid }), body: body({ room_type_id: uuid, number: { type: 'string', minLength: 1, maxLength: 20 }, active: { type: 'boolean' } }) },
    }, async (req) => {
      await inHotel(req, 'pms.setup', (c, h) => setup.updateRoom(c, h, req.params.id, { number: req.body.number, roomTypeId: req.body.room_type_id, active: req.body.active }));
      return { ok: true };
    });

    const plan = { code, name, refundable: { type: 'boolean' }, prepayment_ratio: { type: 'number', minimum: 0, maximum: 1 }, active: { type: 'boolean' } };
    app.post<{ Params: P; Body: B }>('/v1/hotels/:hotelId/rate-plans', {
      schema: { tags, security, params: hotelParams(), body: body({ ...plan, room_type_id: uuid, currency: { enum: ['EUR', 'TRY'] } }, ['room_type_id', 'code', 'name', 'currency']) },
    }, async (req, reply) => {
      const b = req.body;
      const id = await inHotel(req, 'pms.setup', (c, h) => setup.createRatePlan(c, h, {
        roomTypeId: b.room_type_id, code: b.code, name: b.name, currency: b.currency, refundable: b.refundable ?? true, prepaymentRatio: b.prepayment_ratio ?? 0 }));
      return reply.code(201).send({ id });
    });
    app.patch<{ Params: P; Body: B }>('/v1/hotels/:hotelId/rate-plans/:id', {
      schema: { tags, security, params: hotelParams({ id: uuid }), body: body(plan) },
    }, async (req) => {
      const b = req.body;
      await inHotel(req, 'pms.setup', (c, h) => setup.updateRatePlan(c, h, req.params.id, { code: b.code, name: b.name, refundable: b.refundable, prepaymentRatio: b.prepayment_ratio, active: b.active }));
      return { ok: true };
    });

    app.put<{ Params: P; Body: B }>('/v1/hotels/:hotelId/rate-plans/:id/rates', {
      schema: { tags, security, params: hotelParams({ id: uuid }),
        summary: 'Set prices and restrictions for a date range (from and to inclusive). Only the fields given change; price null = not sellable.',
        body: { type: 'object', additionalProperties: false, required: ['from', 'to'], properties: {
          from: date, to: date, weekdays: { type: 'array', items: { type: 'integer', minimum: 1, maximum: 7 }, uniqueItems: true },
          price: { anyOf: [money, { type: 'null' }] }, min_stay: { type: ['integer', 'null'], minimum: 1, maximum: 60 }, max_stay: { type: ['integer', 'null'], minimum: 1, maximum: 365 },
          closed_to_arrival: { type: 'boolean' }, closed_to_departure: { type: 'boolean' }, stop_sell: { type: 'boolean' } } } },
    }, async (req) => {
      const b = req.body;
      const days = await inHotel(req, 'pms.setup', (c, h) => setup.setRates(c, h, req.params.id, {
        from: b.from, to: b.to, weekdays: b.weekdays, price: b.price, minStay: b.min_stay, maxStay: b.max_stay,
        closedToArrival: b.closed_to_arrival, closedToDeparture: b.closed_to_departure, stopSell: b.stop_sell }));
      return { days };
    });

    app.get<{ Params: P; Querystring: { from: string; to: string } }>('/v1/hotels/:hotelId/room-closures', {
      schema: { tags, security, params: hotelParams(), querystring: { type: 'object', properties: { from: date, to: date }, required: ['from', 'to'] } },
    }, (req) => inHotel(req, 'reservations.read', async (c, h) => ({ closures: await setup.closures(c, h, req.query.from, req.query.to) })));
    app.post<{ Params: P; Body: B }>('/v1/hotels/:hotelId/room-closures', {
      schema: { tags, security, params: hotelParams(), summary: 'Close a room (maintenance). end_date is exclusive.',
        body: body({ room_id: uuid, start_date: date, end_date: date, reason: { type: 'string', maxLength: 200 } }, ['room_id', 'start_date', 'end_date']) },
    }, async (req, reply) => {
      const b = req.body;
      const id = await inHotel(req, 'rooms.close', (c, h) => setup.closeRoom(c, h, { roomId: b.room_id, startDate: b.start_date, endDate: b.end_date, reason: b.reason }));
      return reply.code(201).send({ id });
    });
    app.delete<{ Params: P }>('/v1/hotels/:hotelId/room-closures/:id', { schema: { tags, security, params: hotelParams({ id: uuid }) } }, async (req) => {
      await inHotel(req, 'rooms.close', (c, h) => setup.reopenRoom(c, h, req.params.id));
      return { ok: true };
    });

    // ---------- Operations ----------
    const otags = ['pms'];
    app.get<{ Params: P; Querystring: { from: string; to: string } }>('/v1/hotels/:hotelId/calendar', {
      schema: { tags: otags, security, params: hotelParams(), summary: 'Availability, prices and room assignments for [from, to), up to 62 days',
        querystring: { type: 'object', properties: { from: date, to: date }, required: ['from', 'to'] } },
    }, (req) => inHotel(req, 'reservations.read', (c, h) => ops.calendar(c, h, req.query.from, req.query.to)));

    app.get<{ Params: P; Querystring: B }>('/v1/hotels/:hotelId/reservations', {
      schema: { tags: otags, security, params: hotelParams(), querystring: { type: 'object', required: ['from', 'to'], properties: {
        from: date, to: date, kind: { enum: ['stay', 'arrival', 'departure', 'booked'], default: 'stay' },
        status: { enum: ['hold', 'confirmed', 'cancelled', 'no_show', 'expired'] }, q: { type: 'string', maxLength: 100 } } } },
    }, (req) => inHotel(req, 'reservations.read', async (c, h) => ({ reservations: await ops.listReservations(c, h, req.query as ops.ListFilter) })));

    app.get<{ Params: P }>('/v1/hotels/:hotelId/reservations/:id', { schema: { tags: otags, security, params: hotelParams({ id: uuid }) } },
      (req) => inHotel(req, 'reservations.read', (c, h) => ops.reservationDetail(c, h, req.params.id)));

    app.post<{ Params: P; Body: B }>('/v1/hotels/:hotelId/reservations', {
      schema: { tags: otags, security, params: hotelParams(), summary: 'Manual reservation (phone, walk-in…). Price from the daily rates unless nightly_price (tax excluded) is given.',
        body: body({ check_in: date, check_out: date, room_type_id: uuid, rate_plan_id: uuid,
          adults: { type: 'integer', minimum: 1, maximum: 20 }, children: { type: 'integer', minimum: 0, maximum: 20 },
          channel: { enum: ['phone', 'walk_in', 'email', 'agency', 'other'] }, nightly_price: money,
          guest: { type: 'object', additionalProperties: false, required: ['name'], properties: { name, email: { type: 'string', maxLength: 200 }, phone: { type: 'string', maxLength: 40 } } } },
          ['check_in', 'check_out', 'room_type_id', 'rate_plan_id', 'adults', 'guest', 'channel']) },
    }, async (req, reply) => {
      const b = req.body;
      const r = await inHotel(req, 'reservations.write', async (c, h, userId) => {
        const id = await ops.createManualReservation(c, h, { checkIn: b.check_in, checkOut: b.check_out, roomTypeId: b.room_type_id, ratePlanId: b.rate_plan_id,
          adults: b.adults, children: b.children ?? 0, guest: b.guest, channel: b.channel, nightlyPrice: b.nightly_price, userId });
        return ops.reservationDetail(c, h, id);
      });
      return reply.code(201).send(r);
    });

    app.post<{ Params: P; Body: { reason: string } }>('/v1/hotels/:hotelId/reservations/:id/cancel', {
      schema: { tags: otags, security, params: hotelParams({ id: uuid }), body: body({ reason: { type: 'string', minLength: 3, maxLength: 200 } }, ['reason']) },
    }, (req) => inHotel(req, 'reservations.write', async (c, h, userId) => {
      await ops.cancelReservation(c, h, req.params.id, req.body.reason, userId);
      return ops.reservationDetail(c, h, req.params.id);
    }));

    app.put<{ Params: P; Body: { room_id: string | null } }>('/v1/hotels/:hotelId/reservations/:id/rooms/:roomLineId', {
      schema: { tags: otags, security, params: hotelParams({ id: uuid, roomLineId: uuid }), summary: 'Assign a room (null removes the assignment)',
        body: { type: 'object', additionalProperties: false, required: ['room_id'], properties: { room_id: { anyOf: [uuid, { type: 'null' }] } } } },
    }, (req) => inHotel(req, 'reservations.write', async (c, h) => {
      await ops.assignRoom(c, h, req.params.id, req.params.roomLineId, req.body.room_id);
      return ops.reservationDetail(c, h, req.params.id);
    }));

    // calendar moves (ADR-018)
    app.post<{ Params: P; Body: { line_id: string; room_id?: string | null; check_in?: string; check_out?: string; type_change?: boolean; dry_run?: boolean } }>('/v1/hotels/:hotelId/reservations/:id/move', {
      schema: { tags: otags, security, params: hotelParams({ id: uuid }), summary: 'Move a stay to another room or dates, stretch it, upgrade it; dry_run shows the change first',
        body: { type: 'object', additionalProperties: false, required: ['line_id'], properties: { line_id: uuid, room_id: { anyOf: [uuid, { type: 'null' }] },
          check_in: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, check_out: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, type_change: { type: 'boolean' }, dry_run: { type: 'boolean' } } } },
    }, (req) => inHotel(req, 'reservations.write', (c, h, userId) => mv.moveStay(c, h, req.params.id, { lineId: req.body.line_id, roomId: req.body.room_id, checkIn: req.body.check_in,
      checkOut: req.body.check_out, typeChange: req.body.type_change, dryRun: req.body.dry_run, userId })));
    app.post<{ Params: P & { roomLineId: string }; Body: { locked: boolean } }>('/v1/hotels/:hotelId/reservations/:id/rooms/:roomLineId/lock', {
      schema: { tags: otags, security, params: hotelParams({ id: uuid, roomLineId: uuid }), summary: 'Lock a stay to its room (no moves) or unlock it',
        body: { type: 'object', additionalProperties: false, required: ['locked'], properties: { locked: { type: 'boolean' } } } },
    }, (req) => inHotel(req, 'reservations.write', (c, h, userId) => mv.lockStay(c, h, req.params.id, req.params.roomLineId, req.body.locked, userId)));

    app.post<{ Params: P }>('/v1/hotels/:hotelId/reservations/:id/check-in', { schema: { tags: otags, security, params: hotelParams({ id: uuid }) } },
      (req) => inHotel(req, 'reservations.write', async (c, h) => {
        await ops.checkIn(c, h, req.params.id);
        return ops.reservationDetail(c, h, req.params.id);
      }));

    app.get<{ Params: P; Querystring: { status?: 'open' | 'closed' | 'all' } }>('/v1/hotels/:hotelId/alerts', {
      schema: { tags: otags, security, params: hotelParams(), querystring: { type: 'object', properties: { status: { enum: ['open', 'closed', 'all'], default: 'open' } } } },
    }, (req) => inHotel(req, 'reservations.read', async (c, h) => ({ alerts: await listAlerts(c, h, req.query.status) })));
    app.post<{ Params: P }>('/v1/hotels/:hotelId/alerts/:id/close', {
      schema: { tags: otags, security, params: hotelParams({ id: { type: 'string', pattern: '^\\d+$' } }) },
    }, (req) => inHotel(req, 'reservations.write', async (c, h) => { await closeAlert(c, h, Number(req.params.id)); return { ok: true }; }));

    app.post<{ Params: P; Body: { force?: boolean } }>('/v1/hotels/:hotelId/reservations/:id/check-out', {
      schema: { tags: otags, security, params: hotelParams({ id: uuid }), summary: 'Check out. With an open balance only with force: true (an alert stays open).',
        body: { type: 'object', additionalProperties: false, properties: { force: { type: 'boolean' } } } },
    }, (req) => inHotel(req, 'reservations.write', (c, h, userId) => ops.checkOut(c, h, req.params.id, { force: req.body?.force, userId })));
  };
}
