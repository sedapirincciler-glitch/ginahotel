/** Guest chat (ADR-024): the guest's side through the check-in link, the team's inbox. */
import type { FastifyInstance, FastifyReply } from 'fastify';
import { tx, type Db } from '../../db.js';
import { requireHotelPermission, requireSession, sessionUser } from '../guard.js';
import * as chat from '../../modules/guestchat/chat.js';

const uuid = { type: 'string', format: 'uuid' } as const;
const token = { type: 'object', properties: { token: { type: 'string', pattern: '^gck_[A-Za-z0-9_-]{20,60}$' } } } as const;
const STATUS = { not_found: 404, rate_limited: 429, invalid_request: 422 } as const;
const handle = (e: unknown, reply: FastifyReply) => {
  if (e instanceof chat.ChatError) return reply.code(STATUS[e.code]).send({ error: `chat_${e.code}`, message: e.message, params: {} });
  throw e;
};

export function chatRoutes(db: Db) {
  return async (app: FastifyInstance) => {
    // guest
    const gtags = ['guest chat (guest)'];
    app.get<{ Params: { token: string } }>('/v1/checkin/:token/chat', { schema: { tags: gtags, params: token } },
      async (req, reply) => { try { return await chat.guestRead(db, req.params.token); } catch (e) { return handle(e, reply); } });
    app.post<{ Params: { token: string }; Body: { text: string; locale?: 'tr' | 'en' } }>('/v1/checkin/:token/chat', {
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: { tags: gtags, params: token, body: { type: 'object', required: ['text'], additionalProperties: false, properties: { text: { type: 'string', minLength: 1, maxLength: 1000 }, locale: { enum: ['tr', 'en'] } } } },
    }, async (req, reply) => { try { return await chat.guestSend(db, req.params.token, req.body.text, req.body.locale ?? 'tr'); } catch (e) { return handle(e, reply); } });

    // team
    await app.register(async (a) => {
      a.addHook('onRequest', requireSession(db));
      const tags = ['guest chat'];
      const security = [{ bearer: [] }];
      const hp = (extra: Record<string, unknown> = {}) => ({ type: 'object', properties: { hotelId: uuid, ...extra } });
      const run = async <T>(req: any, reply: FastifyReply, action: 'reservations.read' | 'reservations.write' | 'pms.setup', fn: (c: any, h: string, u: string) => Promise<T>) => {
        requireHotelPermission(req, req.params.hotelId, action);
        try { return await tx(db, [req.params.hotelId], (c) => fn(c, req.params.hotelId, sessionUser(req).id)); } catch (e) { return handle(e, reply); }
      };
      a.get<{ Params: { hotelId: string } }>('/v1/hotels/:hotelId/conversations', { schema: { tags, security, params: hp() } },
        (req, reply) => run(req, reply, 'reservations.read', async (c, h) => ({ conversations: await chat.conversations(c, h), settings: await chat.chatSettings(c, h) })));
      a.get<{ Params: { hotelId: string; id: string } }>('/v1/hotels/:hotelId/conversations/:id', { schema: { tags, security, params: hp({ id: uuid }) } },
        (req, reply) => run(req, reply, 'reservations.read', (c, h) => chat.staffThread(c, h, req.params.id)));
      a.post<{ Params: { hotelId: string; id: string }; Body: { text: string } }>('/v1/hotels/:hotelId/conversations/:id/messages', {
        schema: { tags, security, summary: 'Reply as the team; the conversation becomes the team’s (GC-04)', params: hp({ id: uuid }),
          body: { type: 'object', required: ['text'], additionalProperties: false, properties: { text: { type: 'string', minLength: 1, maxLength: 2000 } } } },
      }, (req, reply) => run(req, reply, 'reservations.write', (c, h, u) => chat.staffReply(c, h, req.params.id, req.body.text, u)));
      a.post<{ Params: { hotelId: string; id: string } }>('/v1/hotels/:hotelId/conversations/:id/hand-back', { schema: { tags, security, summary: 'Let the assistant answer again', params: hp({ id: uuid }) } },
        (req, reply) => run(req, reply, 'reservations.write', (c, h) => chat.handBack(c, h, req.params.id)));
      a.put<{ Params: { hotelId: string }; Body: { assistant: boolean } }>('/v1/hotels/:hotelId/chat-settings', {
        schema: { tags, security, params: hp(), body: { type: 'object', required: ['assistant'], additionalProperties: false, properties: { assistant: { type: 'boolean' } } } },
      }, (req, reply) => run(req, reply, 'pms.setup', (c, h) => chat.setAssistant(c, h, req.body.assistant)));
    });
  };
}
