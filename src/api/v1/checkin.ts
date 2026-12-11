/**
 * Self check-in API (ADR-013).
 * Staff (login; reservations.read / reservations.write):
 *   GET  /v1/hotels/:hotelId/checkins?date=YYYY-MM-DD           arrivals with their check-in state
 *   GET  /v1/hotels/:hotelId/checkins/:id                       detail and event log
 *   POST /v1/hotels/:hotelId/reservations/:id/checkin-link      new link, sent to the guest; returned to the desk too
 *   POST /v1/hotels/:hotelId/checkins/:id/guests/:guestId/decision   {decision: approve|reject|retry, reason}
 *   POST /v1/hotels/:hotelId/checkins/:id/pin                   {resend?} send the code now (arrival day) or again
 * Guest (the link's token is the only credential):
 *   GET  /v1/checkin/:token
 *   POST /v1/checkin/:token/guests/:ordinal/consent             {privacy, biometric}
 *   POST /v1/checkin/:token/guests/:ordinal/verification        → provider session for the camera screens
 *   POST /v1/checkin/:token/arrival                             {arrival_window, pay_choice}
 *   POST /v1/checkin/:token/payment                             {return_url} → checkout url (balance)
 * Providers (signed, raw body): POST /v1/identity-connections/:id/webhook, POST /v1/lock-connections/:id/webhook
 */
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Db } from '../../db.js';
import { tx } from '../../db.js';
import * as ck from '../../modules/checkin/checkin.js';
import { startBalancePayment } from '../../modules/booking/engine.js';
import { IntegrationError } from '../../integration/errors.js';
import { requireHotelPermission, requireSession, sessionUser } from '../guard.js';

const uuid = { type: 'string', format: 'uuid' } as const;
const date = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' } as const;
const token = { type: 'string', pattern: '^gck_[A-Za-z0-9_-]{20,60}$' } as const;
const STATUS: Record<ck.CheckinError['code'], number> = { not_found: 404, invalid_state: 409, consent_required: 422, not_configured: 409, too_many_attempts: 409 };
const security = [{ bearer: [] }];

function handle(e: unknown, reply: FastifyReply) {
  if (e instanceof ck.CheckinError) return reply.code(STATUS[e.code]).send({ error: e.code, message: e.message, params: e.params });
  throw e;
}

/** Where guest links point: the guest web app (APP_URL in production) */
const baseUrl = (req: { headers: Record<string, unknown>; protocol: string }) => process.env.APP_URL ?? `${req.protocol}://${req.headers.host}`;

export function checkinRoutes(db: Db) {
  return async (app: FastifyInstance) => {
    // staff
    await app.register(async (a) => {
      a.addHook('onRequest', requireSession(db));
      const tags = ['self check-in'];
      a.get<{ Params: { hotelId: string }; Querystring: { date: string } }>('/v1/hotels/:hotelId/checkins', {
        schema: { tags, security, params: { type: 'object', properties: { hotelId: uuid } }, querystring: { type: 'object', required: ['date'], properties: { date } } },
      }, async (req) => { requireHotelPermission(req, req.params.hotelId, 'reservations.read'); return { arrivals: await tx(db, [req.params.hotelId], (c) => ck.listArrivals(c, req.params.hotelId, req.query.date)) }; });
      a.get<{ Params: { hotelId: string; id: string } }>('/v1/hotels/:hotelId/checkins/:id', {
        schema: { tags, security, params: { type: 'object', properties: { hotelId: uuid, id: uuid } } },
      }, async (req, reply) => { try { requireHotelPermission(req, req.params.hotelId, 'reservations.read'); return await tx(db, [req.params.hotelId], (c) => ck.checkinDetail(c, req.params.hotelId, req.params.id)); } catch (e) { return handle(e, reply); } });
      a.post<{ Params: { hotelId: string; id: string } }>('/v1/hotels/:hotelId/reservations/:id/checkin-link', {
        schema: { tags, security, params: { type: 'object', properties: { hotelId: uuid, id: uuid } } },
      }, async (req, reply) => {
        try { requireHotelPermission(req, req.params.hotelId, 'reservations.write'); const r = await ck.sendLink(db, req.params.hotelId, req.params.id, baseUrl(req as any), sessionUser(req).id); return reply.code(201).send({ checkin_id: r.checkinId, link: r.link }); }
        catch (e) { return handle(e, reply); }
      });
      a.post<{ Params: { hotelId: string; id: string; guestId: string }; Body: { decision: 'approve' | 'reject' | 'retry'; reason: string } }>('/v1/hotels/:hotelId/checkins/:id/guests/:guestId/decision', {
        schema: { tags, security, params: { type: 'object', properties: { hotelId: uuid, id: uuid, guestId: uuid } },
          body: { type: 'object', required: ['decision', 'reason'], properties: { decision: { enum: ['approve', 'reject', 'retry'] }, reason: { type: 'string', minLength: 3, maxLength: 300 } } } },
      }, async (req, reply) => {
        try { requireHotelPermission(req, req.params.hotelId, 'reservations.write'); await ck.decideGuest(db, req.params.hotelId, req.params.id, req.params.guestId, req.body.decision, req.body.reason, sessionUser(req).id); return await tx(db, [req.params.hotelId], (c) => ck.checkinDetail(c, req.params.hotelId, req.params.id)); }
        catch (e) { return handle(e, reply); }
      });
      a.post<{ Params: { hotelId: string; id: string }; Body: { resend?: boolean } }>('/v1/hotels/:hotelId/checkins/:id/pin', {
        schema: { tags, security, params: { type: 'object', properties: { hotelId: uuid, id: uuid } }, body: { type: 'object', properties: { resend: { type: 'boolean' } } } },
      }, async (req, reply) => {
        try {
          requireHotelPermission(req, req.params.hotelId, 'reservations.write');
          const u = sessionUser(req).id;
          if (req.body?.resend) await ck.resendPin(db, req.params.hotelId, req.params.id, u); else await ck.issuePinIfDue(db, req.params.hotelId, req.params.id, { force: true, userId: u });
          return await tx(db, [req.params.hotelId], (c) => ck.checkinDetail(c, req.params.hotelId, req.params.id));
        } catch (e) { return handle(e, reply); }
      });
    });

    // guest (link token); rate-limited like every route
    const g = ['self check-in · guest'];
    app.get<{ Params: { token: string } }>('/v1/checkin/:token', { schema: { tags: g, params: { type: 'object', properties: { token } } } },
      async (req, reply) => { try { return await ck.guestView(db, req.params.token); } catch (e) { return handle(e, reply); } });
    app.post<{ Params: { token: string; ordinal: number }; Body: { privacy: boolean; biometric: boolean } }>('/v1/checkin/:token/guests/:ordinal/consent', {
      schema: { tags: g, params: { type: 'object', properties: { token, ordinal: { type: 'string', pattern: '^[1-9][0-9]?$' } } }, body: { type: 'object', required: ['privacy', 'biometric'], properties: { privacy: { type: 'boolean' }, biometric: { type: 'boolean' } } } },
    }, async (req, reply) => { try { await ck.giveConsent(db, req.params.token, Number(req.params.ordinal), req.body); return { ok: true }; } catch (e) { return handle(e, reply); } });
    app.post<{ Params: { token: string; ordinal: string }; Body: { locale?: 'tr' | 'en' } }>('/v1/checkin/:token/guests/:ordinal/verification', {
      schema: { tags: g, params: { type: 'object', properties: { token, ordinal: { type: 'string', pattern: '^[1-9][0-9]?$' } } }, body: { type: 'object', properties: { locale: { enum: ['tr', 'en'] } } } },
    }, async (req, reply) => { try { return await ck.startVerification(db, req.params.token, Number(req.params.ordinal), req.body?.locale ?? 'tr'); } catch (e) { return handle(e, reply); } });
    app.post<{ Params: { token: string }; Body: { arrival_window?: string; pay_choice?: 'now' | 'later' } }>('/v1/checkin/:token/arrival', {
      schema: { tags: g, params: { type: 'object', properties: { token } }, body: { type: 'object', properties: { arrival_window: { type: 'string', maxLength: 40 }, pay_choice: { enum: ['now', 'later'] } } } },
    }, async (req, reply) => { try { await ck.setArrival(db, req.params.token, req.body ?? {}); return { ok: true }; } catch (e) { return handle(e, reply); } });
    app.post<{ Params: { token: string }; Body: { return_url: string } }>('/v1/checkin/:token/payment', {
      schema: { tags: g, params: { type: 'object', properties: { token } }, body: { type: 'object', required: ['return_url'], properties: { return_url: { type: 'string', format: 'uri', maxLength: 500 } } } },
    }, async (req, reply) => {
      try { const k = await ck.reservationForToken(db, req.params.token); const r = await startBalancePayment(db, k.hotel_id, k.reservation_id, req.body.return_url); return { payment_id: r.paymentId, checkout_url: r.checkoutUrl, amount: r.amount, currency: r.currency }; }
      catch (e) { return handle(e, reply); }
    });

    // provider webhooks: raw body for the signature
    await app.register(async (w) => {
      w.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
      w.removeContentTypeParser('application/json');
      w.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
      const hook = (path: string, fn: (db: Db, id: string, raw: Buffer, h: Record<string, string>) => Promise<number>) =>
        w.post<{ Params: { id: string } }>(path, { schema: { tags: ['self check-in'], summary: 'Provider webhook (signed)', params: { type: 'object', properties: { id: uuid }, required: ['id'] } } }, async (req, reply) => {
          try { return { applied: await fn(db, req.params.id, req.body as Buffer, req.headers as Record<string, string>) }; }
          catch (e) {
            if (e instanceof IntegrationError && /signature/i.test(e.message)) return reply.code(401).send({ error: 'invalid_signature' });
            return handle(e, reply);
          }
        });
      hook('/v1/identity-connections/:id/webhook', ck.receiveIdentityWebhook);
      hook('/v1/lock-connections/:id/webhook', ck.receiveLockWebhook);
    });
  };
}
