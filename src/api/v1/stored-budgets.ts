/**
 * Stored budgets (VER-01..04). All routes need `Authorization: Bearer <token>` (ADR-006).
 *
 *   POST /v1/hotels/:hotelId/budgets         create budget for a year (version 1, draft)      budget.edit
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
import { ButceGirdiHatasi } from '../../moduller/butce/tipler.js';
import { IsHatasi, butceGetir, butceOlustur, butceOteli, kalemler, onayla, revizyonAc, taslakGuncelle, type BudgetBody } from '../../moduller/butce/depo.js';
import type { Eylem } from '../../moduller/kimlik/yetki.js';
import { budgetInputSchema } from './budgets.js';
import { kimlikGerekli, otelYetkisi, oturum } from '../kimlik.js';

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

/** Bütçenin otelini bul, yetkiyi kontrol et (üye değilse 404, rol yetmiyorsa 403) */
async function butceYetkisi(db: Db, req: FastifyRequest, butceId: string, eylem: Eylem) {
  const otelId = await butceOteli(db, butceId);
  otelYetkisi(req, otelId, eylem);
  return otelId;
}

export function storedBudgetRoutes(db: Db) {
  return async (app: FastifyInstance) => {
    app.addHook('onRequest', kimlikGerekli(db));
    const tags = ['stored budgets'];
    const security = [{ bearer: [] }];

    app.post<{ Params: { hotelId: string }; Body: BudgetBody & { year: number } }>('/v1/hotels/:hotelId/budgets', {
      schema: { tags, security, summary: 'Create the budget for a year (version 1, draft)', body: { ...bodySchema, required: ['year', 'months'], properties: { ...bodySchema.properties, year: { type: 'integer', minimum: 2000, maximum: 2100 } } } },
    }, async (req, reply) => {
      try {
        otelYetkisi(req, req.params.hotelId, 'budget.edit');
        const { year, ...body } = req.body;
        const k = oturum(req);
        const id = await butceOlustur(db, req.params.hotelId, year, body, k.ad, k.id);
        return reply.code(201).send(await butceGetir(db, id));
      } catch (e) { return hata(e, reply); }
    });

    app.get<{ Params: { id: string } }>('/v1/budgets/:id', { schema: { tags, security, summary: 'Active version and history' } }, async (req, reply) => {
      try { await butceYetkisi(db, req, req.params.id, 'budget.read'); return await butceGetir(db, req.params.id); } catch (e) { return hata(e, reply); }
    });

    app.get<{ Params: { id: string } }>('/v1/budgets/:id/lines', { schema: { tags, security, summary: 'Budget lines in long format (same as Excel "Aktarım")' } }, async (req, reply) => {
      try { await butceYetkisi(db, req, req.params.id, 'budget.read'); return { lines: await kalemler(db, req.params.id) }; } catch (e) { return hata(e, reply); }
    });

    app.put<{ Params: { id: string }; Body: BudgetBody }>('/v1/budgets/:id', { schema: { tags, security, summary: 'Update the draft', body: bodySchema } }, async (req, reply) => {
      try {
        await butceYetkisi(db, req, req.params.id, 'budget.edit');
        await taslakGuncelle(db, req.params.id, req.body);
        return await butceGetir(db, req.params.id);
      } catch (e) { return hata(e, reply); }
    });

    app.post<{ Params: { id: string } }>('/v1/budgets/:id/approve', {
      schema: { tags, security, summary: 'Approve and lock (hotel owner only, VER-02)' },
    }, async (req, reply) => {
      try {
        await butceYetkisi(db, req, req.params.id, 'budget.approve');
        const k = oturum(req);
        await onayla(db, req.params.id, k.ad, k.id);
        return await butceGetir(db, req.params.id);
      } catch (e) { return hata(e, reply); }
    });

    app.post<{ Params: { id: string }; Body: { reason: string; requested_by: string; budget?: BudgetBody } }>('/v1/budgets/:id/revisions', {
      schema: { tags, security, summary: 'Open a revision of an approved budget (VER-03). requested_by: who asked for the change, usually the owner', body: {
        type: 'object', required: ['reason', 'requested_by'],
        properties: { reason: { type: 'string', minLength: 3 }, requested_by: { type: 'string', minLength: 1 }, budget: bodySchema },
      } },
    }, async (req, reply) => {
      try {
        await butceYetkisi(db, req, req.params.id, 'budget.edit');
        const { budget, ...r } = req.body;
        const k = oturum(req);
        await revizyonAc(db, req.params.id, { ...r, created_by: k.ad, created_by_id: k.id }, budget);
        return reply.code(201).send(await butceGetir(db, req.params.id));
      } catch (e) { return hata(e, reply); }
    });
  };
}
