/**
 * Stored budgets (VER-01..04). All routes need `Authorization: Bearer <token>` (ADR-006).
 *
 *   POST /v1/hotels/:hotelId/budgets         create budget for a year (version 1, draft)      budget.edit
 *   GET  /v1/hotels/:hotelId/budgets         the hotel's budgets (year, active version)        budget.read
 *   GET  /v1/budgets/:id                     active version + version history                 budget.read
 *   GET  /v1/budgets/:id/lines               long format, same as the Excel "Aktarım" sheet   budget.read
 *   PUT  /v1/budgets/:id                     update the draft (refused when approved)          budget.edit
 *   POST /v1/budgets/:id/approve             approve and lock — hotel owner only (VER-02)      budget.approve
 *   POST /v1/budgets/:id/revisions           new draft version from an approved budget         budget.edit
 *
 * Who did it comes from the session, not the body. A budget of a hotel you are not a member of is 404.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '../../db.js';
import { BudgetInputError } from '../../modules/budget/types.js';
import { BudgetError, listBudgets, approve, budgetHotel, budgetLines, createBudget, getBudget, openRevision, updateDraft, type BudgetBody } from '../../modules/budget/repository.js';
import type { Action } from '../../modules/auth/permissions.js';
import { budgetInputSchema } from './budgets.js';
import { requireHotelPermission, requireSession, sessionUser } from '../guard.js';

/** K-02: where each value came from. Key = field path ("months.6.adr", "expenses.2.monthly", "assumption.adr_change"). */
const sourcesSchema = {
  type: 'object', maxProperties: 500,
  additionalProperties: {
    type: 'object', required: ['src'],
    properties: {
      src: { type: 'string', enum: ['pms', 'suggestion', 'user', 'excel'] },
      by: { type: 'string', maxLength: 100 },
      was: { type: ['number', 'string', 'null'] },
      was_src: { type: 'string', enum: ['pms', 'suggestion', 'user', 'excel'] },
    },
  },
} as const;

const bodySchema = {
  type: 'object', required: ['months'],
  properties: {
    adr_currency: budgetInputSchema.properties.hotel.properties.adr_currency, months: budgetInputSchema.properties.months,
    channels: budgetInputSchema.properties.channels, expenses: budgetInputSchema.properties.expenses,
    sources: sourcesSchema,
    assumptions: { type: 'object', properties: { adr_change: { type: 'number' }, occupancy_change_pts: { type: 'number' }, profit_target: { type: ['number', 'null'] } } },
  },
} as const;

function handleError(e: unknown, reply: FastifyReply) {
  if (e instanceof BudgetInputError) return reply.code(422).send({ error: 'invalid_budget_input', message: e.message });
  if (e instanceof BudgetError) {
    const status = { not_found: 404, conflict: 409, locked: 409 }[e.code];
    return reply.code(status).send({ error: e.code === 'locked' ? 'budget_locked' : e.code, message: e.message });
  }
  if ((e as { code?: string })?.code === '22P02') return reply.code(404).send({ error: 'not_found', message: 'Not found' });
  throw e;
}

/** Find the budget's hotel and check permission (not a member → 404, role too weak → 403) */
async function requireBudgetPermission(db: Db, req: FastifyRequest, budgetId: string, action: Action) {
  const hotelId = await budgetHotel(db, budgetId);
  requireHotelPermission(req, hotelId, action);
  return hotelId;
}

const actor = (req: FastifyRequest) => { const u = sessionUser(req); return { name: u.name, userId: u.id }; };

export function storedBudgetRoutes(db: Db) {
  return async (app: FastifyInstance) => {
    app.addHook('onRequest', requireSession(db));
    const tags = ['stored budgets'];
    const security = [{ bearer: [] }];

    app.post<{ Params: { hotelId: string }; Body: BudgetBody & { year: number } }>('/v1/hotels/:hotelId/budgets', {
      schema: { tags, security, summary: 'Create the budget for a year (version 1, draft)', body: { ...bodySchema, required: ['year', 'months'], properties: { ...bodySchema.properties, year: { type: 'integer', minimum: 2000, maximum: 2100 } } } },
    }, async (req, reply) => {
      try {
        requireHotelPermission(req, req.params.hotelId, 'budget.edit');
        const { year, ...body } = req.body;
        const id = await createBudget(db, req.params.hotelId, year, body, actor(req));
        return reply.code(201).send(await getBudget(db, id));
      } catch (e) { return handleError(e, reply); }
    });

    app.get<{ Params: { hotelId: string } }>('/v1/hotels/:hotelId/budgets', { schema: { tags, security, summary: "The hotel's budgets" } }, async (req, reply) => {
      try { requireHotelPermission(req, req.params.hotelId, 'budget.read'); return { budgets: await listBudgets(db, req.params.hotelId) }; } catch (e) { return handleError(e, reply); }
    });

    app.get<{ Params: { id: string } }>('/v1/budgets/:id', { schema: { tags, security, summary: 'Active version and history' } }, async (req, reply) => {
      try { await requireBudgetPermission(db, req, req.params.id, 'budget.read'); return await getBudget(db, req.params.id); } catch (e) { return handleError(e, reply); }
    });

    app.get<{ Params: { id: string } }>('/v1/budgets/:id/lines', { schema: { tags, security, summary: 'Budget lines in long format (same as Excel "Aktarım")' } }, async (req, reply) => {
      try { await requireBudgetPermission(db, req, req.params.id, 'budget.read'); return { lines: await budgetLines(db, req.params.id) }; } catch (e) { return handleError(e, reply); }
    });

    app.put<{ Params: { id: string }; Body: BudgetBody }>('/v1/budgets/:id', { schema: { tags, security, summary: 'Update the draft', body: bodySchema } }, async (req, reply) => {
      try {
        await requireBudgetPermission(db, req, req.params.id, 'budget.edit');
        await updateDraft(db, req.params.id, req.body);
        return await getBudget(db, req.params.id);
      } catch (e) { return handleError(e, reply); }
    });

    app.post<{ Params: { id: string } }>('/v1/budgets/:id/approve', {
      schema: { tags, security, summary: 'Approve and lock (hotel owner only, VER-02)' },
    }, async (req, reply) => {
      try {
        await requireBudgetPermission(db, req, req.params.id, 'budget.approve');
        await approve(db, req.params.id, actor(req));
        return await getBudget(db, req.params.id);
      } catch (e) { return handleError(e, reply); }
    });

    app.post<{ Params: { id: string }; Body: { reason: string; requested_by: string; budget?: BudgetBody } }>('/v1/budgets/:id/revisions', {
      schema: { tags, security, summary: 'Open a revision of an approved budget (VER-03). requested_by: who asked for the change, usually the owner', body: {
        type: 'object', required: ['reason', 'requested_by'],
        properties: { reason: { type: 'string', minLength: 3 }, requested_by: { type: 'string', minLength: 1 }, budget: bodySchema },
      } },
    }, async (req, reply) => {
      try {
        await requireBudgetPermission(db, req, req.params.id, 'budget.edit');
        const { budget, ...r } = req.body;
        await openRevision(db, req.params.id, r, budget, actor(req));
        return reply.code(201).send(await getBudget(db, req.params.id));
      } catch (e) { return handleError(e, reply); }
    });
  };
}
