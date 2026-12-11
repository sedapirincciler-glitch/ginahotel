/** Onboarding (ADR-017): the owner's setup wizard; consulting requests (K-21). Owners and consultants. */
import type { FastifyInstance, FastifyReply } from 'fastify';
import { tx, type Db } from '../../db.js';
import { requireHotelPermission, requireSession, sessionUser } from '../guard.js';
import * as ob from '../../modules/onboarding/onboarding.js';
import { fakeDocumentExtractor } from '../../integration/adapters/fake-document-ai.js';
import type { DocumentExtractor } from '../../integration/contracts/document-ai.js';

const uuid = { type: 'string', format: 'uuid' } as const;
const handle = (e: unknown, reply: FastifyReply) => {
  if (e instanceof ob.OnboardingError) return reply.code(e.code === 'conflict' ? 409 : 422).send({ error: e.code, message: e.message, params: e.params });
  throw e;
};

export function onboardingRoutes(db: Db, extractor: DocumentExtractor = fakeDocumentExtractor()) {
  return async (app: FastifyInstance) => {
    app.addHook('onRequest', requireSession(db));
    const tags = ['onboarding'];
    const security = [{ bearer: [] }];
    const hp = { type: 'object', properties: { hotelId: uuid } };
    const owner = <T>(req: any, fn: (c: any, h: string, u: string) => Promise<T>) => {
      requireHotelPermission(req, req.params.hotelId, 'modules.manage');
      return tx(db, [req.params.hotelId], (c) => fn(c, req.params.hotelId, sessionUser(req).id));
    };
    app.get<{ Params: { hotelId: string } }>('/v1/hotels/:hotelId/onboarding', { schema: { tags, security, summary: 'Wizard state, suggested modules and the checklist', params: hp } },
      (req) => owner(req, (c, h) => ob.getState(c, h)));
    app.put<{ Params: { hotelId: string }; Body: { stage?: 'new' | 'operating'; answers?: ob.Answers; step?: string } }>('/v1/hotels/:hotelId/onboarding', {
      schema: { tags, security, params: hp, body: { type: 'object', additionalProperties: false, properties: {
        stage: { enum: ['new', 'operating'] }, step: { type: 'string', pattern: '^[a-z_]{2,20}$' },
        answers: { type: 'object', additionalProperties: false, properties: { has_pms: { enum: ['none', 'other', 'paper'] }, reception: { enum: ['yes', 'no', 'partly'] },
          uses_otas: { type: 'boolean' }, wants_website: { type: 'boolean' }, rooms_count: { type: 'integer', minimum: 1, maximum: 500 }, opening_date: { type: 'string', pattern: '^\\d{4}-\\d{2}(-\\d{2})?$' } } } } } },
    }, (req) => owner(req, (c, h, u) => ob.saveState(c, h, req.body, u)));
    app.post<{ Params: { hotelId: string }; Body: { modules: string[] } }>('/v1/hotels/:hotelId/onboarding/modules', {
      schema: { tags, security, summary: 'Turn on the chosen modules and off the rest (O-03)', params: hp,
        body: { type: 'object', additionalProperties: false, required: ['modules'], properties: { modules: { type: 'array', items: { type: 'string', pattern: '^[a-z_]{2,40}$' }, maxItems: 20 } } } },
    }, async (req) => {
      requireHotelPermission(req, req.params.hotelId, 'modules.manage');
      const on = await ob.applyModules(db, req.params.hotelId, req.body.modules, sessionUser(req).id);
      return { modules: on };
    });
    app.post<{ Params: { hotelId: string }; Body: { text: string; locale?: 'tr' | 'en' } }>('/v1/hotels/:hotelId/onboarding/extract', {
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: { tags, security, summary: 'Read room types and prices from the hotel’s text; proposes only, saves nothing (O-04)', params: hp,
        body: { type: 'object', additionalProperties: false, required: ['text'], properties: { text: { type: 'string', maxLength: 20000 }, locale: { enum: ['tr', 'en'] } } } },
    }, async (req, reply) => {
      requireHotelPermission(req, req.params.hotelId, 'modules.manage');
      try { return await ob.extract(extractor, req.body.text, req.body.locale ?? 'tr'); } catch (e) { return handle(e, reply); }
    });
    app.post<{ Params: { hotelId: string }; Body: { room_types: ob.ImportRow[] } }>('/v1/hotels/:hotelId/onboarding/import-rooms', {
      schema: { tags, security, summary: 'Create the approved room types, rooms and prices (O-04)', params: hp,
        body: { type: 'object', additionalProperties: false, required: ['room_types'], properties: { room_types: { type: 'array', minItems: 1, maxItems: 30, items: {
          type: 'object', additionalProperties: false, required: ['name', 'code', 'rooms'], properties: {
            name: { type: 'string', minLength: 1, maxLength: 80 }, code: { type: 'string', pattern: '^[A-Za-z0-9]{2,8}$' }, rooms: { type: 'integer', minimum: 1, maximum: 200 },
            adults: { type: 'integer', minimum: 1, maximum: 12 }, children: { type: 'integer', minimum: 0, maximum: 8 }, price: { type: 'string', pattern: '^\\d{1,6}(\\.\\d{1,2})?$' }, currency: { enum: ['EUR', 'TRY'] } } } } } } },
    }, async (req, reply) => {
      requireHotelPermission(req, req.params.hotelId, 'pms.setup');
      try { return { created: await tx(db, [req.params.hotelId], (c) => ob.importRooms(c, req.params.hotelId, req.body.room_types)) }; } catch (e) { return handle(e, reply); }
    });
    app.post<{ Params: { hotelId: string }; Body: { topic: string; message?: string; phone?: string; preferred_time?: string } }>('/v1/hotels/:hotelId/consulting-requests', {
      schema: { tags, security, summary: '"Call me": a consulting request to the GinaHotel team (O-05)', params: hp,
        body: { type: 'object', additionalProperties: false, required: ['topic'], properties: { topic: { enum: ['feasibility', 'opening', 'budget', 'revenue', 'operations', 'other'] },
          message: { type: 'string', maxLength: 2000 }, phone: { type: 'string', maxLength: 40 }, preferred_time: { type: 'string', maxLength: 100 } } } },
    }, async (req, reply) => {
      requireHotelPermission(req, req.params.hotelId, 'reservations.read');
      const id = await tx(db, [req.params.hotelId], (c) => ob.requestConsulting(c, req.params.hotelId, req.body, sessionUser(req).id));
      return reply.code(201).send({ id });
    });
    app.post<{ Params: { hotelId: string } }>('/v1/hotels/:hotelId/onboarding/complete', { schema: { tags, security, params: hp } },
      (req) => owner(req, (c, h, u) => ob.complete(c, h, u)));
  };
}
