/**
 * Payment provider webhook (ADR-008, B-05).
 *   POST /v1/payment-connections/:id/webhook
 * Verifies the signature over the raw body, re-reads each payment from the provider and applies it.
 * 200 only when every event is applied; otherwise 5xx so the provider sends it again (a failed event is retried on replay).
 */
import type { FastifyInstance } from 'fastify';
import type { Db } from '../../db.js';
import { receivePaymentWebhook } from '../../modules/booking/engine.js';
import { IntegrationError } from '../../integration/errors.js';

export function paymentWebhookRoutes(db: Db) {
  return async (app: FastifyInstance) => {
    app.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
    app.removeContentTypeParser('application/json');
    app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

    app.post<{ Params: { id: string } }>('/v1/payment-connections/:id/webhook', {
      schema: { tags: ['booking'], summary: 'Payment provider webhook (signed)', params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } }, required: ['id'] } },
    }, async (req, reply) => {
      try {
        return { applied: await receivePaymentWebhook(db, req.params.id, req.body as Buffer, req.headers as Record<string, string>) };
      } catch (e) {
        if (e instanceof IntegrationError && e.kind === 'permanent' && /signature/.test(e.message)) return reply.code(401).send({ error: 'invalid_signature' });
        throw e;
      }
    });
  };
}
