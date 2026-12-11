/** Modules a hotel uses (ADR-014): list for every member; turning on and off for owners and consultants. */
import type { FastifyInstance, FastifyReply } from 'fastify';
import { tx, type Db } from '../../db.js';
import { requireHotelPermission, requireSession, sessionUser } from '../guard.js';
import { listModules, ModuleError, setModule } from '../../modules/platform/modules.js';

const uuid = { type: 'string', format: 'uuid' } as const;
const STATUS: Record<ModuleError['code'], number> = { unknown_module: 404, not_available: 409, requires: 409, required_by: 409 };
const handle = (e: unknown, reply: FastifyReply) => {
  if (e instanceof ModuleError) return reply.code(STATUS[e.code]).send({ error: `module_${e.code}`, message: e.message, params: e.params });
  throw e;
};

export function moduleRoutes(db: Db) {
  return async (app: FastifyInstance) => {
    app.addHook('onRequest', requireSession(db));
    const tags = ['modules'];
    const security = [{ bearer: [] }];
    app.get<{ Params: { hotelId: string } }>('/v1/hotels/:hotelId/modules', {
      schema: { tags, security, summary: 'The module catalog and which modules this hotel has on', params: { type: 'object', properties: { hotelId: uuid } } },
    }, async (req) => {
      const u = sessionUser(req);
      if (!u.memberships.has(req.params.hotelId)) requireHotelPermission(req, req.params.hotelId, 'reservations.read'); // → 404
      return { modules: await tx(db, [req.params.hotelId], (c) => listModules(c, req.params.hotelId)) };
    });
    app.put<{ Params: { hotelId: string; key: string }; Body: { enabled: boolean } }>('/v1/hotels/:hotelId/modules/:key', {
      schema: { tags, security, summary: 'Turn a module on or off (M-03: dependencies are checked)',
        params: { type: 'object', properties: { hotelId: uuid, key: { type: 'string', pattern: '^[a-z_]{2,40}$' } } },
        body: { type: 'object', additionalProperties: false, required: ['enabled'], properties: { enabled: { type: 'boolean' } } } },
    }, async (req, reply) => {
      requireHotelPermission(req, req.params.hotelId, 'modules.manage');
      try { return { modules: await setModule(db, req.params.hotelId, req.params.key, req.body.enabled, sessionUser(req).id) }; } catch (e) { return handle(e, reply); }
    });
  };
}
