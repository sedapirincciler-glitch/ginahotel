/**
 * Performance from the PMS and budget vs actual (ADR-011). Login required.
 *
 *   GET /v1/hotels/:hotelId/performance?year=YYYY          monthly actuals and on-the-books      reports.financial
 *   GET /v1/hotels/:hotelId/budget-suggestion?year=YYYY    starting values from last year         budget.edit
 *   GET /v1/budgets/:id/variance                           budget vs actual, rate/volume effects budget.read
 */
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Db } from '../../db.js';
import { BudgetError, budgetHotel } from '../../modules/budget/repository.js';
import { budgetSuggestion, budgetVariance, performance } from '../../modules/budget/performance.js';
import { requireHotelPermission, requireSession } from '../guard.js';

const uuid = { type: 'string', format: 'uuid' } as const;
const yearQuery = { type: 'object', required: ['year'], properties: { year: { type: 'string', pattern: '^20\\d{2}$' } } } as const;
const security = [{ bearer: [] }];
const tags = ['performance'];

function handle(e: unknown, reply: FastifyReply) {
  if (e instanceof BudgetError) return reply.code(e.code === 'not_found' ? 404 : 409).send({ error: e.code, message: e.message });
  throw e;
}

export function performanceRoutes(db: Db) {
  return async (app: FastifyInstance) => {
    app.addHook('onRequest', requireSession(db));

    app.get<{ Params: { hotelId: string }; Querystring: { year: string } }>('/v1/hotels/:hotelId/performance', {
      schema: { tags, security, summary: 'Monthly actuals and on-the-books from the PMS', params: { type: 'object', properties: { hotelId: uuid }, required: ['hotelId'] }, querystring: yearQuery },
    }, async (req, reply) => {
      try {
        requireHotelPermission(req, req.params.hotelId, 'reports.financial');
        return await performance(db, req.params.hotelId, Number(req.query.year));
      } catch (e) { return handle(e, reply); }
    });

    app.get<{ Params: { hotelId: string }; Querystring: { year: string } }>('/v1/hotels/:hotelId/budget-suggestion', {
      schema: { tags, security, summary: 'Budget starting values from last year in the PMS (source-tagged)', params: { type: 'object', properties: { hotelId: uuid }, required: ['hotelId'] }, querystring: yearQuery },
    }, async (req, reply) => {
      try {
        requireHotelPermission(req, req.params.hotelId, 'budget.edit');
        return await budgetSuggestion(db, req.params.hotelId, Number(req.query.year));
      } catch (e) { return handle(e, reply); }
    });

    app.get<{ Params: { id: string } }>('/v1/budgets/:id/variance', {
      schema: { tags, security, summary: 'Budget vs actual: variance, rate and volume effects, year-end forecast', params: { type: 'object', properties: { id: uuid }, required: ['id'] } },
    }, async (req, reply) => {
      try {
        requireHotelPermission(req, await budgetHotel(db, req.params.id), 'budget.read');
        return await budgetVariance(db, req.params.id);
      } catch (e) { return handle(e, reply); }
    });
  };
}
