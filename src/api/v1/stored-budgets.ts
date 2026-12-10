/**
 * Stored budgets (VER-01..04).
 *
 *   POST /v1/hotels                          create a hotel
 *   POST /v1/hotels/:hotelId/budgets         create budget for a year (version 1, draft)
 *   GET  /v1/budgets/:id                     active version + version history
 *   GET  /v1/budgets/:id/lines               long format, same as the Excel "Aktarım" sheet
 *   PUT  /v1/budgets/:id                     update the draft (refused when approved)
 *   POST /v1/budgets/:id/approve             approve and lock (owner only — enforced once auth lands)
 *   POST /v1/budgets/:id/revisions           new draft version from an approved budget, with reason
 *
 * Auth is not in place yet: callers pass names in the body. Do not expose publicly until it is.
 */
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Db } from '../../db.js';
import { ButceGirdiHatasi } from '../../moduller/butce/tipler.js';
import { IsHatasi, butceGetir, butceOlustur, kalemler, onayla, otelOlustur, revizyonAc, taslakGuncelle, type BudgetBody } from '../../moduller/butce/depo.js';
import { budgetInputSchema } from './budgets.js';

const bodySchema = {
  type: 'object', required: ['months'],
  properties: { adr_currency: budgetInputSchema.properties.hotel.properties.adr_currency, months: budgetInputSchema.properties.months, channels: budgetInputSchema.properties.channels, expenses: budgetInputSchema.properties.expenses },
} as const;

function hata(e: unknown, reply: FastifyReply) {
  if (e instanceof ButceGirdiHatasi) return reply.code(422).send({ error: 'invalid_budget_input', message: e.message });
  if (e instanceof IsHatasi) {
    const code = { bulunamadi: 404, cakisma: 409, kilitli: 409 }[e.kod];
    return reply.code(code).send({ error: e.kod === 'bulunamadi' ? 'not_found' : e.kod === 'kilitli' ? 'budget_locked' : 'conflict', message: e.message });
  }
  if ((e as { code?: string })?.code === '22P02') return reply.code(404).send({ error: 'not_found', message: 'Kayıt bulunamadı' });
  throw e;
}

export function storedBudgetRoutes(db: Db) {
  return async (app: FastifyInstance) => {
    const tags = ['stored budgets'];

    app.post<{ Body: { name: string; room_count: number; reporting_currency: 'EUR' | 'TRY' } }>('/v1/hotels', {
      schema: { tags, summary: 'Create a hotel', body: {
        type: 'object', required: ['name', 'room_count', 'reporting_currency'],
        properties: { name: { type: 'string', minLength: 1 }, room_count: { type: 'integer', minimum: 1 }, reporting_currency: { type: 'string', enum: ['EUR', 'TRY'] } },
      } },
    }, async (req, reply) => reply.code(201).send({ id: await otelOlustur(db, req.body) }));

    app.post<{ Params: { hotelId: string }; Body: BudgetBody & { year: number; created_by?: string } }>('/v1/hotels/:hotelId/budgets', {
      schema: { tags, summary: 'Create the budget for a year (version 1, draft)', body: { ...bodySchema, required: ['year', 'months'], properties: { ...bodySchema.properties, year: { type: 'integer', minimum: 2000, maximum: 2100 }, created_by: { type: 'string' } } } },
    }, async (req, reply) => {
      try {
        const { year, created_by, ...body } = req.body;
        const id = await butceOlustur(db, req.params.hotelId, year, body, created_by);
        return reply.code(201).send(await butceGetir(db, id));
      } catch (e) { return hata(e, reply); }
    });

    app.get<{ Params: { id: string } }>('/v1/budgets/:id', { schema: { tags, summary: 'Active version and history' } }, async (req, reply) => {
      try { return await butceGetir(db, req.params.id); } catch (e) { return hata(e, reply); }
    });

    app.get<{ Params: { id: string } }>('/v1/budgets/:id/lines', { schema: { tags, summary: 'Budget lines in long format (same as Excel "Aktarım")' } }, async (req, reply) => {
      try { return { lines: await kalemler(db, req.params.id) }; } catch (e) { return hata(e, reply); }
    });

    app.put<{ Params: { id: string }; Body: BudgetBody }>('/v1/budgets/:id', { schema: { tags, summary: 'Update the draft', body: bodySchema } }, async (req, reply) => {
      try { await taslakGuncelle(db, req.params.id, req.body); return await butceGetir(db, req.params.id); } catch (e) { return hata(e, reply); }
    });

    app.post<{ Params: { id: string }; Body: { approved_by: string } }>('/v1/budgets/:id/approve', {
      schema: { tags, summary: 'Approve and lock (hotel owner only)', body: { type: 'object', required: ['approved_by'], properties: { approved_by: { type: 'string', minLength: 1 } } } },
    }, async (req, reply) => {
      try { await onayla(db, req.params.id, req.body.approved_by); return await butceGetir(db, req.params.id); } catch (e) { return hata(e, reply); }
    });

    app.post<{ Params: { id: string }; Body: { reason: string; requested_by: string; created_by?: string; budget?: BudgetBody } }>('/v1/budgets/:id/revisions', {
      schema: { tags, summary: 'Open a revision of an approved budget', body: {
        type: 'object', required: ['reason', 'requested_by'],
        properties: { reason: { type: 'string', minLength: 3 }, requested_by: { type: 'string', minLength: 1 }, created_by: { type: 'string' }, budget: bodySchema },
      } },
    }, async (req, reply) => {
      try {
        const { budget, ...r } = req.body;
        await revizyonAc(db, req.params.id, r, budget);
        return reply.code(201).send(await butceGetir(db, req.params.id));
      } catch (e) { return hata(e, reply); }
    });
  };
}
