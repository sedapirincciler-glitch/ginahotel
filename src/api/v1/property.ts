/** Property profile "Tesisim" (ADR-016): core, every hotel has it. Members read; owners and consultants change. */
import type { FastifyInstance, FastifyReply } from 'fastify';
import { tx, type Db } from '../../db.js';
import { requireHotelPermission, requireSession, sessionUser } from '../guard.js';
import { getProfile, PropertyError, saveProfile, saveRoomTypeFeatures } from '../../modules/property/property.js';

const uuid = { type: 'string', format: 'uuid' } as const;
const time = { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' } as const;
const ntime = { anyOf: [time, { type: 'null' }] } as const;
const ntext = (n: number) => ({ anyOf: [{ type: 'string', maxLength: n }, { type: 'null' }] }) as const;
const loc = (n: number) => ({ type: 'object', additionalProperties: false, properties: { tr: { type: 'string', maxLength: n }, en: { type: 'string', maxLength: n } } }) as const;
const handle = (e: unknown, reply: FastifyReply) => {
  if (e instanceof PropertyError) return reply.code(e.code === 'not_found' ? 404 : 422).send({ error: e.code, message: e.message, params: e.params });
  throw e;
};

export function propertyRoutes(db: Db) {
  return async (app: FastifyInstance) => {
    app.addHook('onRequest', requireSession(db));
    const tags = ['property'];
    const security = [{ bearer: [] }];
    const hp = (extra: Record<string, unknown> = {}) => ({ type: 'object', properties: { hotelId: uuid, ...extra } });
    app.get<{ Params: { hotelId: string } }>('/v1/hotels/:hotelId/property', { schema: { tags, security, summary: 'The hotel information (Tesisim), with what is still missing', params: hp() } },
      async (req) => { requireHotelPermission(req, req.params.hotelId, 'reservations.read'); return tx(db, [req.params.hotelId], (c) => getProfile(c, req.params.hotelId)); });
    app.put<{ Params: { hotelId: string }; Body: Record<string, unknown> }>('/v1/hotels/:hotelId/property', {
      schema: { tags, security, summary: 'Change the hotel information; only the fields sent change', params: hp(), body: { type: 'object', additionalProperties: false, properties: {
        description: loc(3000), address: ntext(300), city: ntext(100), latitude: { anyOf: [{ type: 'number', minimum: -90, maximum: 90 }, { type: 'null' }] },
        longitude: { anyOf: [{ type: 'number', minimum: -180, maximum: 180 }, { type: 'null' }] }, phone: ntext(40), email: { anyOf: [{ type: 'string', format: 'email', maxLength: 200 }, { type: 'null' }] },
        website: ntext(300), directions: loc(2000), check_in_from: time, check_out_until: time, breakfast_from: ntime, breakfast_until: ntime, quiet_from: ntime, quiet_until: ntime,
        children_allowed: { type: 'boolean' }, child_min_age: { anyOf: [{ type: 'integer', minimum: 0, maximum: 17 }, { type: 'null' }] }, pets_allowed: { type: 'boolean' },
        smoking_allowed: { type: 'boolean' }, events_allowed: { type: 'boolean' }, extra_rules: loc(2000), amenities: { type: 'array', items: { type: 'string' }, maxItems: 40, uniqueItems: true },
        wifi_name: ntext(100), wifi_password: ntext(100), house_manual: loc(6000), cancellation_policy: loc(2000) } } },
    }, async (req, reply) => {
      requireHotelPermission(req, req.params.hotelId, 'pms.setup');
      try { return await tx(db, [req.params.hotelId], (c) => saveProfile(c, req.params.hotelId, req.body as any, sessionUser(req).id)); } catch (e) { return handle(e, reply); }
    });
    app.put<{ Params: { hotelId: string; id: string }; Body: Record<string, unknown> }>('/v1/hotels/:hotelId/property/room-types/:id', {
      schema: { tags, security, summary: 'Room type features: size, beds, view, amenities, description', params: hp({ id: uuid }), body: { type: 'object', additionalProperties: false, properties: {
        size_m2: { anyOf: [{ type: 'integer', minimum: 5, maximum: 1000 }, { type: 'null' }] }, beds: ntext(100), view: ntext(100),
        amenities: { type: 'array', items: { type: 'string' }, maxItems: 40, uniqueItems: true }, description: loc(2000) } } },
    }, async (req, reply) => {
      requireHotelPermission(req, req.params.hotelId, 'pms.setup');
      try { return await tx(db, [req.params.hotelId], (c) => saveRoomTypeFeatures(c, req.params.hotelId, req.params.id, req.body as any)); } catch (e) { return handle(e, reply); }
    });
  };
}
