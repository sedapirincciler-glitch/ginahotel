/** Review analysis (ADR-025). */
import type { FastifyInstance, FastifyReply } from 'fastify';
import { tx, type Db } from '../../db.js';
import { requireHotelPermission, requireSession, sessionUser } from '../guard.js';
import * as rv from '../../modules/reviews/reviews.js';

const uuid = { type: 'string', format: 'uuid' } as const;
const STATUS = { not_found: 404, invalid_request: 422, no_provider: 409, duplicate: 409 } as const;

export function reviewRoutes(db: Db) {
  return async (app: FastifyInstance) => {
    app.addHook('onRequest', requireSession(db));
    const tags = ['reviews'];
    const security = [{ bearer: [] }];
    const hp = (extra: Record<string, unknown> = {}) => ({ type: 'object', properties: { hotelId: uuid, ...extra } });
    const run = async <T>(req: any, reply: FastifyReply, action: 'reservations.read' | 'reservations.write' | 'pms.setup', fn: (c: any, h: string, u: string) => Promise<T>) => {
      requireHotelPermission(req, req.params.hotelId, action);
      try { return await tx(db, [req.params.hotelId], (c) => fn(c, req.params.hotelId, sessionUser(req).id)); }
      catch (e) { if (e instanceof rv.ReviewError) return reply.code(STATUS[e.code]).send({ error: `rv_${e.code}`, message: e.message, params: e.params }); throw e; }
    };
    app.get<{ Params: { hotelId: string } }>('/v1/hotels/:hotelId/reviews/summary', { schema: { tags, security, summary: 'Last 90 days vs the 90 before (RA-07)', params: hp() } },
      (req, reply) => run(req, reply, 'reservations.read', (c, h) => rv.summary(c, h)));
    app.get<{ Params: { hotelId: string }; Querystring: { status?: string; source?: string; topic?: string; negative?: string } }>('/v1/hotels/:hotelId/reviews', {
      schema: { tags, security, params: hp(), querystring: { type: 'object', properties: { status: { enum: ['new', 'replied', 'ignored'] }, source: { enum: [...rv.SOURCES] }, topic: { type: 'string', maxLength: 20 }, negative: { enum: ['true', 'false'] } } } },
    }, (req, reply) => run(req, reply, 'reservations.read', async (c, h) => ({ reviews: await rv.list(c, h, { ...req.query, negative: req.query.negative === 'true' }) })));
    app.get<{ Params: { hotelId: string; id: string } }>('/v1/hotels/:hotelId/reviews/:id', { schema: { tags, security, params: hp({ id: uuid }) } },
      (req, reply) => run(req, reply, 'reservations.read', (c, h) => rv.one(c, h, req.params.id)));
    app.post<{ Params: { hotelId: string }; Body: { rows: rv.ReviewInput[] } }>('/v1/hotels/:hotelId/reviews', {
      schema: { tags, security, summary: 'Add reviews by hand or from a CSV (RA-01)', params: hp(), body: { type: 'object', required: ['rows'], additionalProperties: false, properties: {
        rows: { type: 'array', minItems: 1, maxItems: 2000, items: { type: 'object', required: ['source', 'text', 'posted_on'], additionalProperties: false, properties: {
          source: { enum: [...rv.SOURCES] }, external_id: { type: ['string', 'null'], maxLength: 120 }, author: { type: ['string', 'null'], maxLength: 120 }, rating: { type: ['number', 'null'] },
          scale: { enum: [5, 10] }, title: { type: ['string', 'null'], maxLength: 200 }, text: { type: 'string', minLength: 1, maxLength: 5000 }, posted_on: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' } } } } } } },
    }, async (req, reply) => { const r = await run(req, reply, 'pms.setup', (c, h, u) => rv.addReviews(c, h, req.body.rows, u)); if (!reply.sent) reply.code(201); return r; });
    app.post<{ Params: { hotelId: string } }>('/v1/hotels/:hotelId/reviews/analyze', { schema: { tags, security, summary: 'Analyse reviews stored without analysis', params: hp() } },
      (req, reply) => run(req, reply, 'pms.setup', (c, h) => rv.analyzePending(c, h)));
    app.post<{ Params: { hotelId: string; id: string } }>('/v1/hotels/:hotelId/reviews/:id/draft', { schema: { tags, security, summary: 'Write a reply draft (RA-04); nothing is posted', params: hp({ id: uuid }) } },
      (req, reply) => run(req, reply, 'reservations.write', (c, h) => rv.draft(c, h, req.params.id)));
    app.post<{ Params: { hotelId: string; id: string }; Body: { action: 'replied' | 'ignored' | 'reopen'; reply?: string } }>('/v1/hotels/:hotelId/reviews/:id/decision', {
      schema: { tags, security, params: hp({ id: uuid }), body: { type: 'object', required: ['action'], additionalProperties: false, properties: { action: { enum: ['replied', 'ignored', 'reopen'] }, reply: { type: 'string', maxLength: 3000 } } } },
    }, (req, reply) => run(req, reply, 'reservations.write', (c, h, u) => rv.decide(c, h, req.params.id, req.body, u)));
  };
}
