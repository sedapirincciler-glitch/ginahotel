/**
 * Authentication and authorization helpers for routes (ADR-006).
 *  - `requireSession(db)`: Authorization: Bearer <token> → req.user; otherwise 401
 *  - `requireHotelPermission(req, hotelId, action)`: not a member → 404 (the hotel's existence does not leak), role too weak → 403
 */
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '../db.js';
import { AuthError, resolveSession, type SessionUser } from '../modules/auth/repository.js';
import { isAllowed, type Action, type Role } from '../modules/auth/permissions.js';

declare module 'fastify' {
  interface FastifyRequest { user: SessionUser | null }
}

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

export function requireSession(db: Db) {
  return async (req: FastifyRequest) => {
    const m = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '');
    const u = m ? await resolveSession(db, m[1]) : null;
    if (!u) throw new ApiError(401, 'unauthorized', 'Login required');
    req.user = u;
  };
}

export function sessionUser(req: FastifyRequest): SessionUser {
  if (!req.user) throw new ApiError(401, 'unauthorized', 'Login required');
  return req.user;
}

export function requireHotelPermission(req: FastifyRequest, hotelId: string, action: Action): Role {
  const u = sessionUser(req);
  const role = u.memberships.get(hotelId);
  if (!role) throw new ApiError(404, 'not_found', 'Not found');
  if (!isAllowed(role, action)) throw new ApiError(403, 'forbidden', 'You do not have permission for this action');
  return role;
}

export function requirePlatformAdmin(req: FastifyRequest) {
  if (!sessionUser(req).isPlatformAdmin) throw new ApiError(403, 'forbidden', 'GinaHotel platform admins only');
}

const AUTH_STATUS: Record<AuthError['code'], number> = {
  invalid_credentials: 401, invalid_code: 401, invalid_token: 401, weak_password: 422, conflict: 409, not_found: 404,
};

/** Maps known errors to HTTP responses; returns undefined for anything else */
export function handleKnownError(e: unknown, reply: FastifyReply) {
  if (e instanceof ApiError) return reply.code(e.status).send({ error: e.code, message: e.message });
  if (e instanceof AuthError) return reply.code(AUTH_STATUS[e.code]).send({ error: e.code, message: e.message });
  return undefined;
}
