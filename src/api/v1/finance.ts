/** Finance core (ADR-020): actuals, P&L, weekly P&L, the day's summary, alert thresholds. */
import type { FastifyInstance, FastifyReply } from 'fastify';
import { tx, type Db } from '../../db.js';
import { requireHotelPermission, requireSession, sessionUser } from '../guard.js';
import { isAllowed } from '../../modules/auth/permissions.js';
import * as fin from '../../modules/finance/finance.js';
import { DEFAULTS, evaluate, setThreshold, thresholds } from '../../modules/finance/alerts.js';

const uuid = { type: 'string', format: 'uuid' } as const;
const date = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' } as const;
const yearS = { type: 'string', pattern: '^20\\d{2}$' } as const;
const monthS = { type: 'string', pattern: '^(0?[1-9]|1[0-2])$' } as const;
const handle = (e: unknown, reply: FastifyReply) => {
  if (e instanceof fin.FinanceError) return reply.code(e.code === 'not_found' ? 404 : 422).send({ error: e.code === 'invalid_request' ? 'invalid_actuals' : e.code, message: e.message, params: e.params });
  throw e;
};

export function financeRoutes(db: Db) {
  return async (app: FastifyInstance) => {
    app.addHook('onRequest', requireSession(db));
    const tags = ['finance'];
    const security = [{ bearer: [] }];
    const hp = (extra: Record<string, unknown> = {}) => ({ type: 'object', properties: { hotelId: uuid, ...extra } });
    const inHotel = <T>(req: any, action: Parameters<typeof requireHotelPermission>[2], fn: (c: any, h: string, u: string) => Promise<T>) => {
      requireHotelPermission(req, req.params.hotelId, action);
      return tx(db, [req.params.hotelId], (c) => fn(c, req.params.hotelId, sessionUser(req).id));
    };

    app.get<{ Params: { hotelId: string } }>('/v1/hotels/:hotelId/dashboard', { schema: { tags, security, summary: 'The day’s summary (DSH-01, DSH-02); money only for roles that see finances', params: hp() } }, (req) => {
      const role = requireHotelPermission(req, req.params.hotelId, 'reservations.read');
      return tx(db, [req.params.hotelId], (c) => fin.dashboard(c, req.params.hotelId, isAllowed(role, 'reports.financial')));
    });
    app.get<{ Params: { hotelId: string }; Querystring: { year: string } }>('/v1/hotels/:hotelId/pnl', {
      schema: { tags, security, summary: 'Monthly P&L: actual, budget, forecast (F-05..F-07)', params: hp(), querystring: { type: 'object', required: ['year'], properties: { year: yearS } } },
    }, (req) => inHotel(req, 'reports.financial', (c, h) => fin.monthlyPnl(c, h, Number(req.query.year))));
    app.get<{ Params: { hotelId: string }; Querystring: { date: string } }>('/v1/hotels/:hotelId/pnl/week', {
      schema: { tags, security, summary: 'Weekly P&L for the week of a date (F-08)', params: hp(), querystring: { type: 'object', required: ['date'], properties: { date } } },
    }, (req) => inHotel(req, 'reports.financial', (c, h) => fin.weeklyPnl(c, h, req.query.date)));
    app.get<{ Params: { hotelId: string }; Querystring: { from: string; days?: string } }>('/v1/hotels/:hotelId/on-the-books', {
      schema: { tags, security, summary: 'On the books per day with last year at the same point (F-09)', params: hp(), querystring: { type: 'object', required: ['from'], properties: { from: date, days: { type: 'string', pattern: '^([1-9]|[1-8]\\d|90)$' } } } },
    }, (req) => inHotel(req, 'reports.financial', (c, h) => fin.otbByDay(c, h, req.query.from, Number(req.query.days ?? 14))));

    app.get<{ Params: { hotelId: string; year: string; month: string } }>('/v1/hotels/:hotelId/actuals/:year/:month', {
      schema: { tags, security, summary: 'Actual expenses and other revenue of a month (BUD-04)', params: hp({ year: yearS, month: monthS }) },
    }, (req) => inHotel(req, 'budget.read', (c, h) => fin.getActuals(c, h, Number(req.params.year), Number(req.params.month))));
    app.put<{ Params: { hotelId: string; year: string; month: string }; Body: { lines: fin.ActualInput[]; source?: 'form' | 'excel' } }>('/v1/hotels/:hotelId/actuals/:year/:month', {
      schema: { tags, security, summary: 'Enter actual expenses; amount 0 removes a line (F-02, F-03)', params: hp({ year: yearS, month: monthS }),
        body: { type: 'object', additionalProperties: false, required: ['lines'], properties: { source: { enum: ['form', 'excel'] }, lines: { type: 'array', maxItems: 60, items: {
          type: 'object', additionalProperties: false, required: ['code', 'amount', 'currency'], properties: { code: { type: 'string', maxLength: 62 }, name: { type: 'string', maxLength: 80 },
            amount: { anyOf: [{ type: 'number', minimum: 0 }, { type: 'string', pattern: '^\\d{1,13}(\\.\\d{1,2})?$' }] }, currency: { enum: ['EUR', 'TRY'] },
            fx_rate: { anyOf: [{ type: 'number', exclusiveMinimum: 0 }, { type: 'string', pattern: '^\\d{1,8}(\\.\\d{1,6})?$' }, { type: 'null' }] } } } } } } },
    }, async (req, reply) => {
      try { return await inHotel(req, 'budget.edit', (c, h, u) => fin.saveActuals(c, h, Number(req.params.year), Number(req.params.month), req.body.lines, req.body.source ?? 'form', u)); }
      catch (e) { return handle(e, reply); }
    });
    app.post<{ Params: { hotelId: string; year: string; month: string }; Body: { complete: boolean } }>('/v1/hotels/:hotelId/actuals/:year/:month/complete', {
      schema: { tags, security, summary: 'Mark a month’s expenses complete (F-04)', params: hp({ year: yearS, month: monthS }),
        body: { type: 'object', additionalProperties: false, required: ['complete'], properties: { complete: { type: 'boolean' } } } },
    }, (req) => inHotel(req, 'budget.edit', (c, h, u) => fin.setComplete(c, h, Number(req.params.year), Number(req.params.month), req.body.complete, u)));

    app.get<{ Params: { hotelId: string } }>('/v1/hotels/:hotelId/alert-thresholds', { schema: { tags, security, params: hp() } },
      (req) => inHotel(req, 'reservations.read', async (c, h) => ({ thresholds: await thresholds(c, h), defaults: DEFAULTS })));
    app.put<{ Params: { hotelId: string }; Body: { rule: string; key: string; value: number } }>('/v1/hotels/:hotelId/alert-thresholds', {
      schema: { tags, security, summary: 'Change an alert threshold (UYR-K1); logged', params: hp(), body: { type: 'object', additionalProperties: false, required: ['rule', 'key', 'value'], properties: {
        rule: { enum: Object.keys(DEFAULTS) }, key: { type: 'string', pattern: '^[a-z_]{2,30}$' }, value: { type: 'number', minimum: 0, maximum: 1000 } } } },
    }, async (req, reply) => {
      if (!(req.body.key in (DEFAULTS[req.body.rule] ?? {}))) return reply.code(422).send({ error: 'invalid_request', message: 'Unknown threshold', params: {} });
      return inHotel(req, 'budget.edit', async (c, h, u) => { const t = await setThreshold(c, h, req.body.rule, req.body.key, req.body.value, u); await evaluate(c, h); return { thresholds: t }; });
    });
    app.post<{ Params: { hotelId: string } }>('/v1/hotels/:hotelId/alerts/evaluate', { schema: { tags, security, summary: 'Run the alert rules now', params: hp() } },
      (req) => inHotel(req, 'reservations.read', (c, h) => evaluate(c, h)));
  };
}
