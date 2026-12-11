/**
 * Channel manager webhook (ADR-002).
 *   POST /v1/channel-connections/:id/webhook
 * Only verifies the signature and writes the event to the inbox; returns 200 at once.
 * Processing (processInbox) runs in the worker, so a provider timeout cannot break business logic (architecture §2.2).
 */
import type { FastifyInstance } from 'fastify';
import type { Db } from '../../db.js';
import { getChannelConnection, receiveWebhook } from '../../modules/channel/ingest.js';
import { getAdapter } from '../../modules/channel/registry.js';
import { AdapterError } from '../../modules/channel/types.js';

export function channelRoutes(db: Db) {
  return async (app: FastifyInstance) => {
    // In this scope the body stays raw bytes (the signature is verified over the raw body)
    app.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
    app.removeContentTypeParser('application/json');
    app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

    app.post<{ Params: { id: string } }>('/v1/channel-connections/:id/webhook', {
      schema: { tags: ['channels'], summary: 'Channel manager webhook (signed). Stores the event and returns 200 at once.' },
    }, async (req, reply) => {
      let conn;
      try { conn = await getChannelConnection(db, req.params.id); } catch { return reply.code(404).send({ error: 'not_found' }); }
      try {
        const added = await receiveWebhook(db, getAdapter(conn.provider), conn, req.body as Buffer, req.headers as Record<string, string>);
        return { received: true, new_events: added };
      } catch (e) {
        if (e instanceof AdapterError && e.kind === 'permanent') return reply.code(401).send({ error: 'invalid_signature' });
        throw e;
      }
    });
  };
}
