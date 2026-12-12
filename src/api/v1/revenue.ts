/** Revenue v1 (ADR-021): pace, direction-only recommendations with approval, competitor prices, floor and ceiling. */
import type { FastifyInstance, FastifyReply } from 'fastify';
import { tx, type Db } from '../../db.js';
import { requireHotelPermission, requireSession, sessionUser } from '../guard.js';
import * as rev from '../../modules/revenue/revenue.js';
import * as auto from '../../modules/revenue/auto.js';
import * as shop from '../../modules/revenue/shop.js';
import { PmsError } from '../../modules/pms/setup.js';

const uuid = { type: 'string', format: 'uuid' } as const;
const date = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' } as const;
const daysS = { type: 'string', pattern: '^([1-9]|[1-9]\\d|1[0-7]\\d|180)$' } as const;
const STATUS: Record<string, number> = { not_found: 404, conflict: 409, not_pending: 409, price_changed: 409, no_provider: 409, invalid_request: 422, wrong_direction: 422, out_of_bounds: 422 };

export function revenueRoutes(db: Db) {
  return async (app: FastifyInstance) => {
    app.addHook('onRequest', requireSession(db));
    const tags = ['revenue'];
    const security = [{ bearer: [] }];
    const hp = (extra: Record<string, unknown> = {}) => ({ type: 'object', properties: { hotelId: uuid, ...extra } });
    // prices are 'pms.setup' (owner, consultant); staff do not see revenue
    const run = async <T>(req: any, reply: FastifyReply, fn: (c: any, h: string, u: string) => Promise<T>) => {
      requireHotelPermission(req, req.params.hotelId, 'pms.setup');
      try { return await tx(db, [req.params.hotelId], (c) => fn(c, req.params.hotelId, sessionUser(req).id)); }
      catch (e) {
        if (e instanceof rev.RevenueError) return reply.code(STATUS[e.code] ?? 422).send({ error: `rev_${e.code}`, message: e.message, params: e.params });
        if (e instanceof PmsError) return reply.code(e.code === 'not_found' ? 404 : 422).send({ error: e.code, message: e.message, params: e.params });
        throw e;
      }
    };

    app.get<{ Params: { hotelId: string }; Querystring: { from?: string; days?: string; room_type_id?: string } }>('/v1/hotels/:hotelId/revenue/pace', {
      schema: { tags, security, summary: 'Per day: sold, 7-day pickup, last year at the same point, prices, competitor median', params: hp(),
        querystring: { type: 'object', properties: { from: date, days: daysS, room_type_id: uuid } } },
    }, (req, reply) => run(req, reply, async (c, h) => rev.pace(c, h, req.query.from ?? await rev.hotelToday(c, h), Number(req.query.days ?? 30), req.query.room_type_id)));

    app.get<{ Params: { hotelId: string }; Querystring: { status?: 'pending' | 'decided' } }>('/v1/hotels/:hotelId/revenue/recommendations', {
      schema: { tags, security, summary: 'Recommendations waiting for a decision, or the last 100 decided', params: hp(),
        querystring: { type: 'object', properties: { status: { type: 'string', enum: ['pending', 'decided'] } } } },
    }, (req, reply) => run(req, reply, (c, h) => rev.listRecommendations(c, h, req.query.status ?? 'pending')));

    app.post<{ Params: { hotelId: string } }>('/v1/hotels/:hotelId/revenue/recommendations/refresh', {
      schema: { tags, security, summary: 'Run the rule-based provider now (RV-07)', params: hp() },
    }, (req, reply) => run(req, reply, (c, h) => auto.refresh(c, h)));

    app.post<{ Params: { hotelId: string }; Body: { ids: string[]; action: 'accept' | 'reject'; price?: number; pct?: number; note?: string } }>('/v1/hotels/:hotelId/revenue/recommendations/decide', {
      schema: { tags, security, summary: 'Accept with the person’s own price (or % change), or reject (RV-06)', params: hp(),
        body: { type: 'object', required: ['ids', 'action'], additionalProperties: false, properties: {
          ids: { type: 'array', minItems: 1, maxItems: 200, items: uuid }, action: { type: 'string', enum: ['accept', 'reject'] },
          price: { type: 'number', exclusiveMinimum: 0, maximum: 1000000 }, pct: { type: 'number', minimum: -90, maximum: 300 }, note: { type: 'string', maxLength: 300 } } } },
    }, (req, reply) => run(req, reply, (c, h, u) => rev.decide(c, h, req.body.ids, req.body, u)));

    app.get<{ Params: { hotelId: string }; Querystring: { from?: string; days?: string } }>('/v1/hotels/:hotelId/competitors', {
      schema: { tags, security, params: hp(), querystring: { type: 'object', properties: { from: date, days: daysS } } },
    }, (req, reply) => run(req, reply, async (c, h) => rev.competitors(c, h, req.query.from ?? await rev.hotelToday(c, h), Number(req.query.days ?? 30))));
    app.post<{ Params: { hotelId: string }; Body: { name: string; note?: string } }>('/v1/hotels/:hotelId/competitors', {
      schema: { tags, security, params: hp(), body: { type: 'object', required: ['name'], additionalProperties: false, properties: { name: { type: 'string', maxLength: 80 }, note: { type: 'string', maxLength: 200 } } } },
    }, async (req, reply) => { const r = await run(req, reply, (c, h) => rev.saveCompetitor(c, h, req.body)); if (!reply.sent) reply.code(201); return r; });
    app.patch<{ Params: { hotelId: string; id: string }; Body: { name: string; note?: string | null; active?: boolean } }>('/v1/hotels/:hotelId/competitors/:id', {
      schema: { tags, security, params: hp({ id: uuid }), body: { type: 'object', required: ['name'], additionalProperties: false, properties: { name: { type: 'string', maxLength: 80 }, note: { type: ['string', 'null'], maxLength: 200 }, active: { type: 'boolean' } } } },
    }, (req, reply) => run(req, reply, (c, h) => rev.saveCompetitor(c, h, { ...req.body, id: req.params.id })));
    app.delete<{ Params: { hotelId: string; id: string } }>('/v1/hotels/:hotelId/competitors/:id', { schema: { tags, security, params: hp({ id: uuid }) } },
      async (req, reply) => { await run(req, reply, (c, h) => rev.deleteCompetitor(c, h, req.params.id)); if (!reply.sent) reply.code(204).send(); });
    app.put<{ Params: { hotelId: string }; Body: { rows: any[]; source?: 'manual' | 'csv' } }>('/v1/hotels/:hotelId/competitor-rates', {
      schema: { tags, security, summary: 'Competitor prices by day (by competitor id or name; unknown names are created; price 0 removes)', params: hp(),
        body: { type: 'object', required: ['rows'], additionalProperties: false, properties: { source: { type: 'string', enum: ['manual', 'csv'] },
          rows: { type: 'array', maxItems: 5000, items: { type: 'object', required: ['day', 'currency'], additionalProperties: false, properties: {
            competitor_id: uuid, competitor: { type: 'string', maxLength: 80 }, day: date, price: { type: ['number', 'null'] }, currency: { type: 'string', enum: ['EUR', 'TRY'] } } } } } } },
    }, (req, reply) => run(req, reply, (c, h, u) => rev.saveCompetitorRates(c, h, req.body.rows, req.body.source ?? 'manual', u)));

    // competitor price scanning (ADR-023)
    app.get<{ Params: { hotelId: string } }>('/v1/hotels/:hotelId/revenue/shop', { schema: { tags, security, summary: 'Provider, last scan, schedule', params: hp() } },
      (req, reply) => run(req, reply, (c, h) => shop.shopStatus(c, h)));
    app.put<{ Params: { hotelId: string }; Body: { every_hours: number | null } }>('/v1/hotels/:hotelId/revenue/shop', {
      schema: { tags, security, params: hp(), body: { type: 'object', required: ['every_hours'], additionalProperties: false, properties: { every_hours: { type: ['integer', 'null'], enum: [3, 6, 12, 24, null] } } } },
    }, (req, reply) => run(req, reply, (c, h, u) => shop.setShopSchedule(c, h, req.body.every_hours, u)));
    app.post<{ Params: { hotelId: string } }>('/v1/hotels/:hotelId/revenue/shop', { schema: { tags, security, summary: 'Scan competitor prices now (RV-10, RV-11)', params: hp() } },
      async (req, reply) => {
        const r: any = await run(req, reply, (c, h, u) => shop.shopNow(c, h, 'manual', u));
        if (reply.sent) return r;
        if (r && r.ok === false) return reply.code(502).send({ error: 'rev_provider_failed', message: 'The provider did not answer; the old prices stay', params: { error: r.error } });
        return r;
      });
    // automatic pricing (ADR-022)
    app.get<{ Params: { hotelId: string } }>('/v1/hotels/:hotelId/revenue/auto', { schema: { tags, security, summary: 'Automatic pricing settings, exclusions, readiness', params: hp() } },
      (req, reply) => run(req, reply, (c, h) => auto.overview(c, h)));
    app.put<{ Params: { hotelId: string }; Body: Record<string, unknown> }>('/v1/hotels/:hotelId/revenue/auto', {
      schema: { tags, security, params: hp(), body: { type: 'object', additionalProperties: false, properties: {
        auto_apply: { type: 'boolean' }, step_up_pct: { type: 'number' }, step_down_pct: { type: 'number' }, min_change: { type: 'number' }, min_confidence: { type: 'number' }, skip_days: { type: 'integer' } } } },
    }, (req, reply) => run(req, reply, (c, h, u) => auto.saveSettings(c, h, req.body as any, u)));
    app.post<{ Params: { hotelId: string }; Body: { start_date: string; end_date: string; note?: string } }>('/v1/hotels/:hotelId/revenue/exclusions', {
      schema: { tags, security, params: hp(), body: { type: 'object', required: ['start_date', 'end_date'], additionalProperties: false, properties: { start_date: date, end_date: date, note: { type: 'string', maxLength: 120 } } } },
    }, async (req, reply) => { const r = await run(req, reply, (c, h, u) => auto.addExclusion(c, h, req.body, u)); if (!reply.sent) reply.code(201); return r; });
    app.delete<{ Params: { hotelId: string; id: string } }>('/v1/hotels/:hotelId/revenue/exclusions/:id', { schema: { tags, security, params: hp({ id: uuid }) } },
      async (req, reply) => { await run(req, reply, (c, h) => auto.deleteExclusion(c, h, req.params.id)); if (!reply.sent) reply.code(204).send(); });
    app.get<{ Params: { hotelId: string }; Querystring: { from?: string; days?: string } }>('/v1/hotels/:hotelId/revenue/locks', {
      schema: { tags, security, params: hp(), querystring: { type: 'object', properties: { from: date, days: daysS } } },
    }, (req, reply) => run(req, reply, async (c, h) => auto.locks(c, h, req.query.from ?? await rev.hotelToday(c, h), Number(req.query.days ?? 60))));
    app.put<{ Params: { hotelId: string }; Body: { rate_plan_id: string; days: string[]; locked: boolean } }>('/v1/hotels/:hotelId/revenue/locks', {
      schema: { tags, security, params: hp(), body: { type: 'object', required: ['rate_plan_id', 'days', 'locked'], additionalProperties: false, properties: {
        rate_plan_id: uuid, days: { type: 'array', minItems: 1, maxItems: 400, items: date }, locked: { type: 'boolean' } } } },
    }, (req, reply) => run(req, reply, (c, h, u) => auto.setLock(c, h, req.body.rate_plan_id, req.body.days, req.body.locked, u)));
    app.post<{ Params: { hotelId: string; id: string } }>('/v1/hotels/:hotelId/revenue/recommendations/:id/undo', { schema: { tags, security, summary: 'Put back the price an accepted recommendation replaced (AA-05)', params: hp({ id: uuid }) } },
      (req, reply) => run(req, reply, (c, h, u) => auto.undo(c, h, req.params.id, u)));
    app.get<{ Params: { hotelId: string } }>('/v1/hotels/:hotelId/revenue/bounds', { schema: { tags, security, summary: 'Floor and ceiling of every active rate plan', params: hp() } },
      (req, reply) => run(req, reply, (c, h) => rev.bounds(c, h)));
    app.put<{ Params: { hotelId: string; id: string }; Body: { floor: number | null; ceiling: number | null } }>('/v1/hotels/:hotelId/rate-plans/:id/bounds', {
      schema: { tags, security, summary: 'Price floor and ceiling for a rate plan (RV-05, RV-06)', params: hp({ id: uuid }),
        body: { type: 'object', required: ['floor', 'ceiling'], additionalProperties: false, properties: { floor: { type: ['number', 'null'], minimum: 0 }, ceiling: { type: ['number', 'null'], minimum: 0 } } } },
    }, (req, reply) => run(req, reply, (c, h) => rev.setBounds(c, h, req.params.id, req.body.floor, req.body.ceiling)));
  };
}
