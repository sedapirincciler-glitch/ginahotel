/**
 * Booking engine and folio API (ADR-008). Errors are returned as codes; the UI translates them (ADR-007).
 *
 * Public (guest, no login, stricter rate limit):
 *   POST /v1/booking/hotels/:hotelId/quote
 *   POST /v1/booking/hotels/:hotelId/holds              → returns guest_token once
 *   GET  /v1/booking/reservations/:id                   (X-Guest-Token)
 *   POST /v1/booking/reservations/:id/payment           (X-Guest-Token) → checkout_url
 * Staff (login; reservations.read / folio.write):
 *   GET  /v1/hotels/:hotelId/reservations/:id/folio
 *   POST /v1/hotels/:hotelId/reservations/:id/folio/lines
 *   POST /v1/hotels/:hotelId/reservations/:id/folio/lines/:lineId/reverse
 *   POST /v1/hotels/:hotelId/reservations/:id/folio/close
 */
import type { FastifyInstance } from 'fastify';
import { tx, type Db } from '../../db.js';
import { guestReservation, hold, quote, startPayment } from '../../modules/booking/engine.js';
import { closeFolio, ensureFolio, folioSummary, postLine, reverseLine } from '../../modules/folio/folio.js';
import { requireHotelPermission, requireSession, sessionUser } from '../guard.js';

const uuid = { type: 'string', format: 'uuid' } as const;
const date = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' } as const;
const stay = {
  check_in: date, check_out: date,
  adults: { type: 'integer', minimum: 1, maximum: 10 },
  children: { type: 'integer', minimum: 0, maximum: 10, default: 0 },
} as const;

interface HoldBody {
  check_in: string; check_out: string; adults: number; children?: number; room_type_id: string; rate_plan_id: string;
  idempotency_key: string; guest: { name: string; email?: string; phone?: string };
}
interface LineBody {
  kind: 'charge' | 'payment' | 'refund'; description: string; amount: string; service_date?: string; vat_rate?: number; net_amount?: string;
  method?: 'pos' | 'cash' | 'bank_transfer' | 'ota_collected' | 'ota_virtual_card'; idempotency_key?: string;
}

export function bookingRoutes(db: Db, publicLimit = 30) {
  return async (app: FastifyInstance) => {
    const pub = { config: { rateLimit: { max: publicLimit, timeWindow: '1 minute' } } };

    app.post<{ Params: { hotelId: string }; Body: { check_in: string; check_out: string; adults: number; children: number } }>(
      '/v1/booking/hotels/:hotelId/quote', {
        ...pub,
        schema: { tags: ['booking'], summary: 'Available room types and server-computed prices for a stay',
          params: { type: 'object', properties: { hotelId: uuid }, required: ['hotelId'] },
          body: { type: 'object', additionalProperties: false, properties: stay, required: ['check_in', 'check_out', 'adults'] } },
      }, async (req) => {
        const b = req.body;
        return { offers: await quote(db, req.params.hotelId, { checkIn: b.check_in, checkOut: b.check_out, adults: b.adults, children: b.children ?? 0 }) };
      });

    app.post<{ Params: { hotelId: string }; Body: HoldBody }>('/v1/booking/hotels/:hotelId/holds', {
      ...pub,
      schema: { tags: ['booking'], summary: 'Hold a room for 15 minutes. The price is computed on the server; guest_token is returned only once.',
        params: { type: 'object', properties: { hotelId: uuid }, required: ['hotelId'] },
        body: { type: 'object', additionalProperties: false, required: ['check_in', 'check_out', 'adults', 'room_type_id', 'rate_plan_id', 'guest', 'idempotency_key'],
          properties: { ...stay, room_type_id: uuid, rate_plan_id: uuid, idempotency_key: { type: 'string', minLength: 8, maxLength: 100 },
            guest: { type: 'object', additionalProperties: false, required: ['name'], properties: {
              name: { type: 'string', minLength: 1, maxLength: 200 }, email: { type: 'string', maxLength: 200 }, phone: { type: 'string', maxLength: 40 } } } } } },
    }, async (req, reply) => {
      const b = req.body;
      const r = await hold(db, req.params.hotelId, { checkIn: b.check_in, checkOut: b.check_out, adults: b.adults, children: b.children ?? 0,
        roomTypeId: b.room_type_id, ratePlanId: b.rate_plan_id, guest: b.guest, idempotencyKey: b.idempotency_key });
      reply.code(r.replayed ? 200 : 201);
      return reservationJson(r, r.guestToken);
    });

    app.get<{ Params: { id: string } }>('/v1/booking/reservations/:id', {
      ...pub, schema: { tags: ['booking'], summary: 'The guest\'s own reservation (X-Guest-Token)', params: { type: 'object', properties: { id: uuid }, required: ['id'] } },
    }, async (req) => reservationJson(await guestReservation(db, req.params.id, String(req.headers['x-guest-token'] ?? ''))));

    app.post<{ Params: { id: string }; Body: { return_url: string } }>('/v1/booking/reservations/:id/payment', {
      ...pub,
      schema: { tags: ['booking'], summary: 'Start (or reuse) the prepayment; the guest is sent to checkout_url (provider\'s 3D Secure page)',
        params: { type: 'object', properties: { id: uuid }, required: ['id'] },
        body: { type: 'object', additionalProperties: false, required: ['return_url'], properties: { return_url: { type: 'string', pattern: '^https://', maxLength: 500 } } } },
    }, async (req) => {
      const p = await startPayment(db, req.params.id, String(req.headers['x-guest-token'] ?? ''), req.body.return_url);
      return { payment_id: p.paymentId, checkout_url: p.checkoutUrl, amount: p.amount, currency: p.currency };
    });

    // ---- Staff: folio ----
    await app.register(async (staff) => {
      staff.addHook('preHandler', requireSession(db));
      const params = { type: 'object', properties: { hotelId: uuid, id: uuid, lineId: { type: 'string', pattern: '^\\d+$' } }, required: ['hotelId', 'id'] } as const;
      const folioOf = async (c: any, hotelId: string, reservationId: string) => ensureFolio(c, hotelId, reservationId);

      staff.get<{ Params: { hotelId: string; id: string } }>('/v1/hotels/:hotelId/reservations/:id/folio', {
        schema: { tags: ['folio'], security: [{ bearer: [] }], params },
      }, async (req) => {
        requireHotelPermission(req, req.params.hotelId, 'reservations.read');
        return tx(db, [req.params.hotelId], async (c) => folioSummary(c, await folioOf(c, req.params.hotelId, req.params.id)));
      });

      staff.post<{ Params: { hotelId: string; id: string }; Body: LineBody }>('/v1/hotels/:hotelId/reservations/:id/folio/lines', {
        schema: { tags: ['folio'], security: [{ bearer: [] }], params,
          summary: 'Post a charge, a manual payment (POS, cash, transfer, OTA) or a refund. amount is positive; the sign follows kind.',
          body: { type: 'object', additionalProperties: false, required: ['kind', 'description', 'amount'], properties: {
            kind: { enum: ['charge', 'payment', 'refund'] }, description: { type: 'string', minLength: 1, maxLength: 200 },
            amount: { type: 'string', pattern: '^\\d+(\\.\\d{1,2})?$' }, service_date: date,
            vat_rate: { type: 'number', minimum: 0, maximum: 1 }, net_amount: { type: 'string', pattern: '^\\d+(\\.\\d{1,2})?$' },
            method: { enum: ['pos', 'cash', 'bank_transfer', 'ota_collected', 'ota_virtual_card'] },
            idempotency_key: { type: 'string', minLength: 8, maxLength: 100 } } } },
      }, async (req, reply) => {
        requireHotelPermission(req, req.params.hotelId, 'folio.write');
        const b = req.body;
        if ((b.kind === 'payment') !== (b.method != null)) return reply.code(422).send({ error: 'invalid_request', message: 'method is required for payments and only for payments' });
        const u = sessionUser(req);
        return tx(db, [req.params.hotelId], async (c) => {
          const folioId = await folioOf(c, req.params.hotelId, req.params.id);
          const currency = (await c.query('select currency from folio where id = $1', [folioId])).rows[0].currency;
          const lineId = await postLine(c, { hotelId: req.params.hotelId, folioId, kind: b.kind, description: b.description, amount: b.amount, currency,
            serviceDate: b.service_date, vatRate: b.vat_rate, netAmount: b.net_amount, method: b.method, idempotencyKey: b.idempotency_key, userId: u.id });
          reply.code(201);
          return { line_id: lineId, folio: await folioSummary(c, folioId) };
        });
      });

      staff.post<{ Params: { hotelId: string; id: string; lineId: string }; Body: { reason: string } }>('/v1/hotels/:hotelId/reservations/:id/folio/lines/:lineId/reverse', {
        schema: { tags: ['folio'], security: [{ bearer: [] }], params,
          body: { type: 'object', additionalProperties: false, required: ['reason'], properties: { reason: { type: 'string', minLength: 3, maxLength: 200 } } } },
      }, async (req, reply) => {
        requireHotelPermission(req, req.params.hotelId, 'folio.write');
        return tx(db, [req.params.hotelId], async (c) => {
          const folioId = await folioOf(c, req.params.hotelId, req.params.id);
          const lineId = await reverseLine(c, req.params.hotelId, folioId, Number(req.params.lineId), req.body.reason, sessionUser(req).id);
          reply.code(201);
          return { line_id: lineId, folio: await folioSummary(c, folioId) };
        });
      });

      staff.post<{ Params: { hotelId: string; id: string } }>('/v1/hotels/:hotelId/reservations/:id/folio/close', {
        schema: { tags: ['folio'], security: [{ bearer: [] }], params },
      }, async (req) => {
        requireHotelPermission(req, req.params.hotelId, 'folio.write');
        return tx(db, [req.params.hotelId], async (c) => {
          const folioId = await folioOf(c, req.params.hotelId, req.params.id);
          await closeFolio(c, folioId, sessionUser(req).id);
          return folioSummary(c, folioId);
        });
      });
    });
  };
}

function reservationJson(r: Awaited<ReturnType<typeof guestReservation>>, guestToken?: string | null) {
  return {
    id: r.id, status: r.status, check_in: r.checkIn, check_out: r.checkOut, currency: r.currency, total: r.total,
    payment_status: r.paymentStatus, hold_expires_at: r.holdExpiresAt, prepayment_ratio: r.prepaymentRatio, prepayment_amount: r.prepaymentAmount,
    ...(guestToken ? { guest_token: guestToken } : {}),
  };
}
