/**
 * Authentication, 2FA (authenticator app, TOTP), members and roles. ADR-006.
 *
 * Login flow
 *   POST /v1/auth/login            {email, password}       → mfa_required {mfa_token} | mfa_setup_required {setup_token}
 *   POST /v1/auth/mfa/verify       {mfa_token, code}       → {token, expires_at}     (code: 6 digits or a recovery code)
 *   POST /v1/auth/mfa/setup        {setup_token}           → {secret, otpauth_url}   (client renders the QR code)
 *   POST /v1/auth/mfa/activate     {setup_token, code}     → {token, expires_at, recovery_codes}  (shown once)
 *   POST /v1/auth/accept-invite    {invite_token, password}→ mfa_setup_required {setup_token}
 *   POST /v1/auth/signup           {name, email, password, hotel_name, room_count, reporting_currency, locale, accept_terms}
 *                                                          → code_sent {signup_token}   (ADR-026: the 6-digit code goes by email)
 *   POST /v1/auth/signup/verify    {signup_token, code}    → mfa_setup_required {setup_token}  (user + hotel + owner created)
 * Then send `Authorization: Bearer <token>` on every call.
 */
import type { FastifyInstance } from 'fastify';
import type { Db } from '../../db.js';
import {
  DURATION, acceptInvitation, addMember, addMembership, changePassword, completeMfaSetup, hotelsByIds, listMembers, login, logout, ownerCount,
  removeMember, resetMfa, startMfaSetup, verifyMfa, setLocale, LOCALES, type Locale, startSignup, verifySignup, SIGNUP,
} from '../../modules/auth/repository.js';
import { canAssignRole, permissionTable, type Role } from '../../modules/auth/permissions.js';
import { createHotel } from '../../modules/budget/repository.js';
import { queueEmail, type EmailConfig } from '../../modules/notify/email.js';
import { createHash } from 'node:crypto';
import { ApiError, requireHotelPermission, requirePlatformAdmin, requireSession, sessionUser } from '../guard.js';

const tags = ['auth'];
const str = { type: 'string' } as const;
const uuid = { type: 'string', format: 'uuid' } as const;

export function authRoutes(db: Db, loginLimit: number, email: EmailConfig | null = null) {
  return async (app: FastifyInstance) => {
    const limited = { rateLimit: { max: loginLimit, timeWindow: '1 minute' } };

    // ── Public steps (rate limited) ─────────────────────────────────────
    app.post<{ Body: { email: string; password: string } }>('/v1/auth/login', {
      config: limited,
      schema: { tags, summary: 'Log in with email and password (step 1 of 2)', body: { type: 'object', required: ['email', 'password'], properties: { email: str, password: str } } },
    }, async (req) => {
      const r = await login(db, req.body.email, req.body.password, req.ip);
      return r.status === 'mfa_required'
        ? { status: 'mfa_required', mfa_token: r.token, expires_at: r.expiresAt }
        : { status: 'mfa_setup_required', setup_token: r.token, expires_at: r.expiresAt };
    });

    app.post<{ Body: { mfa_token: string; code: string } }>('/v1/auth/mfa/verify', {
      config: limited,
      schema: { tags, summary: 'Verify the authenticator code or a recovery code (step 2 of 2)', body: { type: 'object', required: ['mfa_token', 'code'], properties: { mfa_token: str, code: str } } },
    }, async (req) => {
      const s = await verifyMfa(db, req.body.mfa_token, req.body.code, req.ip);
      return { status: 'ok', token: s.token, expires_at: s.expiresAt };
    });

    app.post<{ Body: { setup_token: string } }>('/v1/auth/mfa/setup', {
      config: limited,
      schema: { tags, summary: 'Start authenticator setup: returns the secret and otpauth URL', body: { type: 'object', required: ['setup_token'], properties: { setup_token: str } } },
    }, async (req) => {
      const s = await startMfaSetup(db, req.body.setup_token);
      return { secret: s.secret, otpauth_url: s.url };
    });

    app.post<{ Body: { setup_token: string; code: string } }>('/v1/auth/mfa/activate', {
      config: limited,
      schema: { tags, summary: 'Confirm the first code; 2FA is on. Recovery codes are shown only once', body: { type: 'object', required: ['setup_token', 'code'], properties: { setup_token: str, code: str } } },
    }, async (req) => {
      const s = await completeMfaSetup(db, req.body.setup_token, req.body.code, req.ip);
      return { status: 'ok', token: s.token, expires_at: s.expiresAt, recovery_codes: s.recoveryCodes };
    });

    app.post<{ Body: { invite_token: string; password: string } }>('/v1/auth/accept-invite', {
      config: limited,
      schema: { tags, summary: 'Set a password from an invitation, then set up 2FA', body: { type: 'object', required: ['invite_token', 'password'], properties: { invite_token: str, password: str } } },
    }, async (req) => {
      const r = await acceptInvitation(db, req.body.invite_token, req.body.password, req.ip);
      return { status: 'mfa_setup_required', setup_token: r.token, expires_at: r.expiresAt };
    });

    // ── Self sign-up (ADR-026) ──────────────────────────────────────────
    app.post<{ Body: { name: string; email: string; password: string; hotel_name: string; room_count: number; reporting_currency: 'EUR' | 'TRY'; locale?: Locale; accept_terms: boolean } }>('/v1/auth/signup', {
      config: limited,
      schema: { tags, summary: 'Start a sign-up: a 6-digit code goes to the email address. Nothing is created until the code is entered', body: {
        type: 'object', additionalProperties: false, required: ['name', 'email', 'password', 'hotel_name', 'room_count', 'reporting_currency', 'accept_terms'],
        properties: { name: { type: 'string', minLength: 1, maxLength: 120 }, email: { type: 'string', maxLength: 254 }, password: { type: 'string', maxLength: 200 },
          hotel_name: { type: 'string', minLength: 1, maxLength: 120 }, room_count: { type: 'integer', minimum: 1, maximum: 500 },
          reporting_currency: { type: 'string', enum: ['EUR', 'TRY'] }, locale: { enum: [...LOCALES] }, accept_terms: { const: true } } } },
    }, async (req) => {
      // S-07: without an email provider a live deployment cannot prove the address, so sign-up is closed there
      if (!email && process.env.NODE_ENV === 'production') throw new ApiError(503, 'signup_unavailable', 'Sign-up is not open yet');
      const b = req.body;
      const s = await startSignup(db, { name: b.name, email: b.email, password: b.password, hotelName: b.hotel_name, roomCount: b.room_count, currency: b.reporting_currency, locale: b.locale ?? 'tr' }, req.ip);
      if (email) {
        await queueEmail(db, { template: 'signup_code', locale: b.locale ?? 'tr', to: { email: s.email, name: s.name },
          params: { name: s.name, hotel: b.hotel_name, minutes: String(SIGNUP.codeMinutes) }, secretParams: { code: s.code }, idempotencyKey: `signup:${s.id}` });
      }
      // Without email (development, demo) the code comes back so the flow can be tried; never in production (S-07)
      return { status: 'code_sent', signup_token: s.token, email: s.email, expires_at: s.expiresAt, ...(email ? {} : { dev_code: s.code }) };
    });

    app.post<{ Body: { signup_token: string; code: string } }>('/v1/auth/signup/verify', {
      config: limited,
      schema: { tags, summary: 'Enter the email code: the user, the hotel (with its trial) and the owner membership are created; then 2FA setup', body: {
        type: 'object', additionalProperties: false, required: ['signup_token', 'code'], properties: { signup_token: str, code: str } } },
    }, async (req) => {
      const r = await verifySignup(db, req.body.signup_token, req.body.code, req.ip);
      return { status: 'mfa_setup_required', setup_token: r.token, expires_at: r.expiresAt };
    });

    // ── Login required ──────────────────────────────────────────────────
    await app.register(async (a) => {
      a.addHook('onRequest', requireSession(db));
      const security = [{ bearer: [] }];

      a.get('/v1/me', { schema: { tags, security, summary: 'Current user and hotel memberships' } }, async (req) => {
        const u = sessionUser(req);
        const names = new Map((await hotelsByIds(db, [...u.memberships.keys()])).map((h) => [h.id, h.name]));
        return {
          id: u.id, email: u.email, name: u.name, is_platform_admin: u.isPlatformAdmin, locale: u.locale,
          memberships: [...u.memberships].map(([hotelId, role]) => ({ hotel_id: hotelId, hotel_name: names.get(hotelId), role })),
        };
      });

      a.patch<{ Body: { locale: Locale } }>('/v1/me', {
        schema: { tags, security, summary: 'Change your interface language (tr, en)',
          body: { type: 'object', additionalProperties: false, required: ['locale'], properties: { locale: { enum: [...LOCALES] } } } },
      }, async (req) => {
        await setLocale(db, sessionUser(req).id, req.body.locale);
        return { locale: req.body.locale };
      });

      a.get('/v1/roles', { schema: { tags, security, summary: 'Which role may do what' } }, async () => ({ permissions: permissionTable() }));

      a.post('/v1/auth/logout', { schema: { tags, security, summary: 'End this session' } }, async (req, reply) => {
        await logout(db, sessionUser(req).sessionId);
        return reply.code(204).send();
      });

      a.post<{ Body: { current_password: string; new_password: string } }>('/v1/auth/password', {
        schema: { tags, security, summary: 'Change password (ends all sessions)', body: { type: 'object', required: ['current_password', 'new_password'], properties: { current_password: str, new_password: str } } },
      }, async (req, reply) => {
        await changePassword(db, sessionUser(req).id, req.body.current_password, req.body.new_password);
        return reply.code(204).send();
      });

      a.post<{ Body: { name: string; room_count: number; reporting_currency: 'EUR' | 'TRY' } }>('/v1/hotels', {
        schema: { tags: ['hotels'], security, summary: 'Create a hotel (GinaHotel platform admin). The creator joins as consultant', body: {
          type: 'object', required: ['name', 'room_count', 'reporting_currency'],
          properties: { name: { type: 'string', minLength: 1 }, room_count: { type: 'integer', minimum: 1 }, reporting_currency: { type: 'string', enum: ['EUR', 'TRY'] } },
        } },
      }, async (req, reply) => {
        requirePlatformAdmin(req);
        const id = await createHotel(db, req.body);
        await addMembership(db, sessionUser(req).id, id, 'consultant', sessionUser(req).id);
        return reply.code(201).send({ id });
      });

      a.get<{ Params: { hotelId: string } }>('/v1/hotels/:hotelId/members', {
        schema: { tags: ['members'], security, summary: 'List members', params: { type: 'object', properties: { hotelId: uuid } } },
      }, async (req) => {
        requireHotelPermission(req, req.params.hotelId, 'members.read');
        return { members: (await listMembers(db, req.params.hotelId)).map((m) => ({ user_id: m.id, email: m.email, name: m.name, role: m.role, mfa_enabled: m.totp_enabled, activated: m.activated })) };
      });

      a.post<{ Params: { hotelId: string }; Body: { email: string; name: string; role: Role } }>('/v1/hotels/:hotelId/members', {
        schema: { tags: ['members'], security, summary: 'Add a member. New users get an invitation: by email when email is configured (ADR-012), otherwise the token is returned once',
          params: { type: 'object', properties: { hotelId: uuid } },
          body: { type: 'object', required: ['email', 'name', 'role'], properties: { email: { type: 'string', format: 'email' }, name: { type: 'string', minLength: 1 }, role: { type: 'string', enum: ['owner', 'staff', 'consultant'] } } } },
      }, async (req, reply) => {
        const u = sessionUser(req);
        const myRole = u.isPlatformAdmin ? u.memberships.get(req.params.hotelId) : requireHotelPermission(req, req.params.hotelId, 'members.manage');
        if (u.isPlatformAdmin && !myRole && !(await hotelsByIds(db, [req.params.hotelId])).length) throw new ApiError(404, 'not_found', 'Not found');
        if (!canAssignRole({ role: myRole, isPlatformAdmin: u.isPlatformAdmin }, req.body.role)) throw new ApiError(403, 'forbidden', 'You may not assign this role');
        const r = await addMember(db, { hotelId: req.params.hotelId, email: req.body.email, name: req.body.name, role: req.body.role, addedBy: u.id });
        if (r.invitationToken && email) {
          // ADR-012: the link goes by email (encrypted in the job), not in the response
          const hotel = (await hotelsByIds(db, [req.params.hotelId]))[0];
          await queueEmail(db, {
            template: 'invitation', locale: u.locale, to: { email: req.body.email, name: req.body.name }, hotelId: req.params.hotelId,
            params: { name: req.body.name, inviter: u.name, hotel: hotel?.name ?? '', hours: String(DURATION.invitationHours) },
            secretParams: { link: `${email.appUrl}/#invite=${r.invitationToken}` },
            idempotencyKey: `invite:${r.userId}:${createHash('sha256').update(r.invitationToken).digest('hex').slice(0, 16)}`,
          });
          return reply.code(201).send({ user_id: r.userId, role: req.body.role, invite_token: null, email_queued: true });
        }
        return reply.code(201).send({ user_id: r.userId, role: req.body.role, invite_token: r.invitationToken ?? null, email_queued: false });
      });

      a.delete<{ Params: { hotelId: string; userId: string } }>('/v1/hotels/:hotelId/members/:userId', {
        schema: { tags: ['members'], security, summary: 'Remove a member', params: { type: 'object', properties: { hotelId: uuid, userId: uuid } } },
      }, async (req, reply) => {
        const u = sessionUser(req);
        const myRole = u.isPlatformAdmin ? u.memberships.get(req.params.hotelId) : requireHotelPermission(req, req.params.hotelId, 'members.manage');
        const target = (await listMembers(db, req.params.hotelId)).find((m) => m.id === req.params.userId);
        if (!target) throw new ApiError(404, 'not_found', 'Membership not found');
        if (!canAssignRole({ role: myRole, isPlatformAdmin: u.isPlatformAdmin }, target.role)) throw new ApiError(403, 'forbidden', 'You may not remove this member');
        if (target.role === 'owner' && (await ownerCount(db, req.params.hotelId)) <= 1) throw new ApiError(409, 'last_owner', 'The last owner of a hotel cannot be removed');
        await removeMember(db, req.params.hotelId, req.params.userId);
        return reply.code(204).send();
      });

      a.post<{ Params: { userId: string } }>('/v1/users/:userId/mfa/reset', {
        schema: { tags, security, summary: "Reset a user's 2FA when the phone is lost (GinaHotel platform admin)", params: { type: 'object', properties: { userId: uuid } } },
      }, async (req, reply) => {
        requirePlatformAdmin(req);
        await resetMfa(db, req.params.userId);
        return reply.code(204).send();
      });
    });
  };
}
