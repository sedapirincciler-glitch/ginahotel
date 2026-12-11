/** Tasks and housekeeping (ADR-015): room board, tasks, measures, settings; guest requests through the check-in link. */
import type { FastifyInstance, FastifyReply } from 'fastify';
import { createHash } from 'node:crypto';
import { tx, type Db } from '../../db.js';
import { requireHotelPermission, requireSession, sessionUser } from '../guard.js';
import * as tk from '../../modules/tasks/tasks.js';
import { issuePinsForRoom } from '../../modules/checkin/checkin.js';

const uuid = { type: 'string', format: 'uuid' } as const;
const date = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' } as const;
const KINDS = ['checkout_clean', 'stayover_clean', 'touch_up', 'inspection', 'maintenance', 'guest_request', 'other'];
const STATUS: Record<tk.TaskError['code'], number> = { not_found: 404, invalid_state: 409, invalid_request: 422 };
const handle = (e: unknown, reply: FastifyReply) => {
  if (e instanceof tk.TaskError) return reply.code(STATUS[e.code]).send({ error: e.code, message: e.message, params: e.params });
  throw e;
};
const hp = (extra: Record<string, unknown> = {}) => ({ type: 'object', properties: { hotelId: uuid, ...extra } });

export function taskRoutes(db: Db) {
  return async (app: FastifyInstance) => {
    await app.register(async (a) => {
      a.addHook('onRequest', requireSession(db));
      const tags = ['tasks'];
      const security = [{ bearer: [] }];
      const inHotel = <T>(req: any, action: 'tasks.read' | 'tasks.write' | 'pms.setup', fn: (c: any, h: string, u: string) => Promise<T>) => {
        requireHotelPermission(req, req.params.hotelId, action);
        return tx(db, [req.params.hotelId], (c) => fn(c, req.params.hotelId, sessionUser(req).id));
      };
      /** T-06: a room that became ready may release a waiting door code */
      const afterReady = async (hotelId: string, roomId: string | null) => { if (roomId) await issuePinsForRoom(db, hotelId, roomId); };

      a.get<{ Params: { hotelId: string }; Querystring: { date: string } }>('/v1/hotels/:hotelId/room-board', {
        schema: { tags, security, summary: 'Every room today: cleaning status, guests arriving, staying and leaving, open tasks', params: hp(), querystring: { type: 'object', required: ['date'], properties: { date } } },
      }, (req) => inHotel(req, 'tasks.read', (c, h) => tk.roomBoard(c, h, req.query.date)));

      a.patch<{ Params: { hotelId: string; roomId: string }; Body: { hk_status?: tk.HkStatus; dnd?: boolean } }>('/v1/hotels/:hotelId/housekeeping/rooms/:roomId', {
        schema: { tags, security, summary: 'Set a room clean, dirty, inspected, or do-not-disturb (T-04)', params: hp({ roomId: uuid }),
          body: { type: 'object', additionalProperties: false, minProperties: 1, properties: { hk_status: { enum: ['dirty', 'cleaning', 'clean', 'inspected'] }, dnd: { type: 'boolean' } } } },
      }, async (req, reply) => {
        try { const r = await inHotel(req, 'tasks.write', (c, h, u) => tk.setRoomStatus(c, h, req.params.roomId, req.body, u)); await afterReady(req.params.hotelId, r.ready); return { ok: true }; }
        catch (e) { return handle(e, reply); }
      });

      a.get<{ Params: { hotelId: string }; Querystring: { status?: 'active' | 'done' | 'all'; assignee?: string; room_id?: string; date?: string } }>('/v1/hotels/:hotelId/tasks', {
        schema: { tags, security, params: hp(), querystring: { type: 'object', properties: { status: { enum: ['active', 'done', 'all'] }, assignee: uuid, room_id: uuid, date } } },
      }, (req) => inHotel(req, 'tasks.read', async (c, h) => ({ tasks: await tk.listTasks(c, h, { status: req.query.status, assignee: req.query.assignee, roomId: req.query.room_id, date: req.query.date }) })));

      a.post<{ Params: { hotelId: string }; Body: tk.NewTask }>('/v1/hotels/:hotelId/tasks', {
        schema: { tags, security, params: hp(), body: { type: 'object', additionalProperties: false, required: ['kind', 'title'], properties: {
          kind: { enum: KINDS }, title: { type: 'string', minLength: 1, maxLength: 200 }, note: { type: 'string', maxLength: 2000 },
          room_id: { anyOf: [uuid, { type: 'null' }] }, priority: { enum: ['normal', 'high', 'urgent'] }, assigned_to: { anyOf: [uuid, { type: 'null' }] },
          due_at: { anyOf: [{ type: 'string', format: 'date-time' }, { type: 'null' }] } } } },
      }, async (req, reply) => {
        try { const id = await inHotel(req, 'tasks.write', (c, h, u) => tk.createTask(c, h, req.body, u)); return reply.code(201).send({ id }); }
        catch (e) { return handle(e, reply); }
      });

      a.get<{ Params: { hotelId: string; id: string } }>('/v1/hotels/:hotelId/tasks/:id', { schema: { tags, security, params: hp({ id: uuid }) } },
        async (req, reply) => { try { return await inHotel(req, 'tasks.read', (c, h) => tk.taskDetail(c, h, req.params.id)); } catch (e) { return handle(e, reply); } });

      a.post<{ Params: { hotelId: string; id: string }; Body: { action: 'start' | 'done' | 'reopen' | 'cancel' | 'assign'; assigned_to?: string | null } }>('/v1/hotels/:hotelId/tasks/:id/actions', {
        schema: { tags, security, summary: 'Start, finish, reopen, cancel or assign a task', params: hp({ id: uuid }),
          body: { type: 'object', additionalProperties: false, required: ['action'], properties: { action: { enum: ['start', 'done', 'reopen', 'cancel', 'assign'] }, assigned_to: { anyOf: [uuid, { type: 'null' }] } } } },
      }, async (req, reply) => {
        try {
          const r = await inHotel(req, 'tasks.write', (c, h, u) => tk.actOnTask(c, h, req.params.id, req.body.action, u, req.body.action === 'assign' ? req.body.assigned_to ?? null : undefined));
          await afterReady(req.params.hotelId, r.ready);
          return await tx(db, [req.params.hotelId], (c) => tk.taskDetail(c, req.params.hotelId, req.params.id));
        } catch (e) { return handle(e, reply); }
      });

      a.post<{ Params: { hotelId: string } }>('/v1/hotels/:hotelId/tasks/generate', { schema: { tags, security, summary: "Make today's automatic tasks now (T-02; safe to repeat)", params: hp() } },
        (req) => inHotel(req, 'tasks.write', async (c, h) => ({ created: await tk.generateDaily(c, h) })));

      a.get<{ Params: { hotelId: string }; Querystring: { from: string; to: string } }>('/v1/hotels/:hotelId/task-measures', {
        schema: { tags, security, summary: 'Housekeeping and maintenance measures (T-07)', params: hp(), querystring: { type: 'object', required: ['from', 'to'], properties: { from: date, to: date } } },
      }, (req) => inHotel(req, 'tasks.read', (c, h) => tk.measures(c, h, req.query.from, req.query.to)));

      a.get<{ Params: { hotelId: string } }>('/v1/hotels/:hotelId/task-people', { schema: { tags, security, summary: 'People tasks can be assigned to', params: hp() } },
        (req) => inHotel(req, 'tasks.read', async (c, h) => ({ people: (await c.query(`select u.id, u.name, m.role from membership m join app_user u on u.id = m.user_id where m.hotel_id = $1 order by u.name`, [h])).rows })));

      a.get<{ Params: { hotelId: string } }>('/v1/hotels/:hotelId/housekeeping/settings', { schema: { tags, security, params: hp() } },
        (req) => inHotel(req, 'tasks.read', async (c, h) => (await c.query('select hk_stayover_days stayover_days, hk_request_minutes request_minutes, pin_requires_clean from hotel where id = $1', [h])).rows[0]));
      a.put<{ Params: { hotelId: string }; Body: { stayover_days: number | null; request_minutes: number; pin_requires_clean: boolean } }>('/v1/hotels/:hotelId/housekeeping/settings', {
        schema: { tags, security, params: hp(), body: { type: 'object', additionalProperties: false, required: ['stayover_days', 'request_minutes', 'pin_requires_clean'], properties: {
          stayover_days: { anyOf: [{ type: 'integer', minimum: 1, maximum: 14 }, { type: 'null' }] }, request_minutes: { type: 'integer', minimum: 5, maximum: 1440 }, pin_requires_clean: { type: 'boolean' } } } },
      }, (req) => inHotel(req, 'pms.setup', async (c, h) => {
        await c.query('update hotel set hk_stayover_days = $2, hk_request_minutes = $3, pin_requires_clean = $4 where id = $1', [h, req.body.stayover_days, req.body.request_minutes, req.body.pin_requires_clean]);
        return req.body;
      }));
    });

    // guest: a request or an issue through the check-in link (T-05)
    app.post<{ Params: { token: string }; Body: { text: string; category: 'request' | 'issue' } }>('/v1/checkin/:token/requests', {
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: { tags: ['self check-in (guest)'], params: { type: 'object', properties: { token: { type: 'string', pattern: '^gck_[A-Za-z0-9_-]{20,60}$' } } },
        body: { type: 'object', additionalProperties: false, required: ['text', 'category'], properties: { text: { type: 'string', minLength: 3, maxLength: 1000 }, category: { enum: ['request', 'issue'] } } } },
    }, async (req, reply) => {
      const hash = createHash('sha256').update(req.params.token).digest('hex');
      const ck = (await db.query(`select ck.hotel_id, ck.reservation_id from checkin ck join reservation r on r.id = ck.reservation_id
        where ck.token_hash = $1 and r.check_out >= (now() at time zone 'UTC')::date - 1`, [hash])).rows[0];
      if (!ck) return reply.code(404).send({ error: 'not_found', message: 'Not found', params: {} });
      const id = await tx(db, [ck.hotel_id], (c) => tk.guestRequest(c, ck.hotel_id, ck.reservation_id, req.body.text, req.body.category));
      return reply.code(201).send({ id });
    });
  };
}
