/**
 * Kanal yöneticisi webhook'u (ADR-002).
 *   POST /v1/channel-connections/:id/webhook
 * Yalnızca imzayı doğrular ve olayı gelen kutusuna yazar; hemen 200 döner.
 * İşleme (gelenIsle) worker'da yapılır — sağlayıcının zaman aşımı iş mantığını bozmaz (mimari §2.2).
 */
import type { FastifyInstance } from 'fastify';
import type { Db } from '../../db.js';
import { baglantiGetir, webhookAl } from '../../moduller/kanal/alim.js';
import { adaptorAl } from '../../moduller/kanal/kayit.js';
import { AdapterError } from '../../moduller/kanal/tipler.js';

export function channelRoutes(db: Db) {
  return async (app: FastifyInstance) => {
    // Bu kapsamda gövde ham bayt olarak kalır (imza ham gövde üzerinden doğrulanır)
    app.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
    app.removeContentTypeParser('application/json');
    app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

    app.post<{ Params: { id: string } }>('/v1/channel-connections/:id/webhook', {
      schema: { tags: ['channels'], summary: 'Channel manager webhook (signed). Stores the event and returns 200 at once.' },
    }, async (req, reply) => {
      let b;
      try { b = await baglantiGetir(db, req.params.id); } catch { return reply.code(404).send({ error: 'not_found' }); }
      try {
        const yeni = await webhookAl(db, adaptorAl(b.saglayici), b, req.body as Buffer, req.headers as Record<string, string>);
        return { received: true, new_events: yeni };
      } catch (e) {
        if (e instanceof AdapterError && e.kind === 'permanent') return reply.code(401).send({ error: 'invalid_signature' });
        throw e;
      }
    });
  };
}
