/**
 * Auth service (ADR-006): users, login, 2FA (TOTP), recovery codes, sessions, invitations, memberships.
 * These tables are not hotel data; they are read as the system (outside tx()). Hotel data always goes through tx() + RLS.
 *
 * Rules
 *  A-01 2FA is mandatory for everyone. Even with the right password, no full session until 2FA is set up.
 *  A-02 5 failed attempts (password or code) → account locked for 15 minutes. While locked, the right password is refused too.
 *  A-03 Error messages are generic: they do not reveal whether an email is registered.
 *  A-04 The same TOTP code cannot be used twice; a recovery code is single-use.
 *  A-05 Tokens are stored only as hashes. Full session 12 hours, the 2FA step in between 10 minutes, invitation 72 hours.
 *  A-06 A password change or a 2FA reset ends all of the user's sessions.
 *  S-01..S-06 Self sign-up (ADR-026): see startSignup / verifySignup at the end of this file.
 */
import type { Db } from '../../db.js';
import { decrypt, encrypt } from '../../integration/encryption.js';
import {
  PASSWORD_MIN_LENGTH, hashPassword, newTotpSecret, normalizeRecoveryCode, otpauthUrl, randomToken, recoveryCodes, sha256, verifyPassword, verifyTotp,
} from './crypto.js';
import type { Role } from './permissions.js';
import { randomInt, timingSafeEqual } from 'node:crypto';
import { dataRegion } from '../../config.js';

export class AuthError extends Error {
  constructor(public code: 'invalid_credentials' | 'invalid_code' | 'invalid_token' | 'weak_password' | 'conflict' | 'not_found' | 'too_many_attempts' | 'invalid_request', message: string) { super(message); }
}

export const DURATION = { fullHours: 12, stepMinutes: 10, invitationHours: 72, lockMinutes: 15, maxAttempts: 5 };

export interface SessionUser {
  id: string; email: string; name: string; isPlatformAdmin: boolean;
  /** Interface language (ADR-007) */
  locale: Locale;
  memberships: Map<string, Role>;
  sessionId: string;
}

type Stage = 'mfa_pending' | 'mfa_setup' | 'full';

function checkPassword(p: string) {
  if (typeof p !== 'string' || p.length < PASSWORD_MIN_LENGTH) throw new AuthError('weak_password', `The password must be at least ${PASSWORD_MIN_LENGTH} characters`);
}

export async function createUser(db: Db, u: { email: string; name: string; password?: string; isPlatformAdmin?: boolean }) {
  if (u.password != null) checkPassword(u.password);
  const hash = u.password != null ? await hashPassword(u.password) : null;
  try {
    const r = await db.query('insert into app_user (email, name, password_hash, is_platform_admin) values ($1,$2,$3,$4) returning id',
      [u.email.trim(), u.name.trim(), hash, u.isPlatformAdmin ?? false]);
    return r.rows[0].id as string;
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new AuthError('conflict', 'A user with this email already exists');
    throw e;
  }
}

async function openSession(db: Db, userId: string, stage: Stage, ip?: string) {
  const token = randomToken(stage === 'full' ? 'gh' : 'ghp');
  const duration = stage === 'full' ? `${DURATION.fullHours} hours` : `${DURATION.stepMinutes} minutes`;
  const r = await db.query(
    `insert into user_session (user_id, token_hash, stage, expires_at, ip) values ($1,$2,$3, now() + $4::interval, $5) returning expires_at`,
    [userId, sha256(token), stage, duration, ip ?? null]);
  return { token, expiresAt: r.rows[0].expires_at as Date };
}

async function countFailure(db: Db, userId: string) {
  await db.query(
    `update app_user set
       failed_attempts = case when failed_attempts + 1 >= $2 then 0 else failed_attempts + 1 end,
       locked_until = case when failed_attempts + 1 >= $2 then now() + $3::interval else locked_until end
     where id = $1`, [userId, DURATION.maxAttempts, `${DURATION.lockMinutes} minutes`]);
}

export type LoginResult =
  | { status: 'mfa_required'; token: string; expiresAt: Date }
  | { status: 'mfa_setup_required'; token: string; expiresAt: Date };

/** A-01..A-03 */
export async function login(db: Db, email: string, password: string, ip?: string): Promise<LoginResult> {
  const r = await db.query(
    `select id, password_hash, status, totp_enabled, locked_until > now() as locked from app_user where lower(email) = lower($1)`, [email.trim()]);
  const u = r.rows[0];
  const ok = await verifyPassword(password ?? '', u?.password_hash ?? null); // same time when the user does not exist
  const generic = new AuthError('invalid_credentials', 'Wrong email or password, or the account is temporarily locked');
  if (!u || u.status !== 'active' || u.locked) throw generic;
  if (!ok) { await countFailure(db, u.id); throw generic; }
  await db.query('update app_user set failed_attempts = 0, locked_until = null where id = $1', [u.id]);
  if (u.totp_enabled) return { status: 'mfa_required', ...(await openSession(db, u.id, 'mfa_pending', ip)) };
  return { status: 'mfa_setup_required', ...(await openSession(db, u.id, 'mfa_setup', ip)) };
}

async function stepSession(db: Db, token: string, stage: 'mfa_pending' | 'mfa_setup') {
  const r = await db.query(
    `select s.id, s.user_id, u.email, u.totp_secret_encrypted, u.totp_last_step, u.locked_until > now() as locked
     from user_session s join app_user u on u.id = s.user_id
     where s.token_hash = $1 and s.stage = $2 and s.expires_at > now() and u.status = 'active'`, [sha256(token ?? ''), stage]);
  if (!r.rowCount) throw new AuthError('invalid_token', 'The sign-in step is invalid or has expired; log in again');
  return r.rows[0];
}

/** After login: the 6-digit code from the authenticator app, or a recovery code (A-04) */
export async function verifyMfa(db: Db, stepToken: string, code: string, ip?: string) {
  const s = await stepSession(db, stepToken, 'mfa_pending');
  if (s.locked) throw new AuthError('invalid_code', 'The account is temporarily locked');
  const given = String(code ?? '').trim();
  let passed = false;
  if (/^\d{6}$/.test(given)) {
    const secret = decrypt(s.totp_secret_encrypted).secret;
    const step = verifyTotp(secret, given, s.totp_last_step == null ? null : Number(s.totp_last_step));
    if (step != null) {
      // Conditional update: the same step cannot be used by two concurrent requests
      const u = await db.query('update app_user set totp_last_step = $2 where id = $1 and (totp_last_step is null or totp_last_step < $2)', [s.user_id, step]);
      passed = u.rowCount === 1;
    }
  } else if (given.length >= 10) {
    const u = await db.query('update recovery_code set used_at = now() where user_id = $1 and code_hash = $2 and used_at is null',
      [s.user_id, sha256(normalizeRecoveryCode(given))]);
    passed = u.rowCount === 1;
  }
  if (!passed) { await countFailure(db, s.user_id); throw new AuthError('invalid_code', 'Wrong code, or the code has already been used'); }
  await db.query('delete from user_session where id = $1', [s.id]);
  await db.query('update app_user set failed_attempts = 0, last_login_at = now() where id = $1', [s.user_id]);
  return openSession(db, s.user_id, 'full', ip);
}

/** 2FA setup step 1: a secret is generated, and a URL to add it to the app is returned (the client draws the QR code) */
export async function startMfaSetup(db: Db, stepToken: string) {
  const s = await stepSession(db, stepToken, 'mfa_setup');
  const secret = newTotpSecret();
  await db.query('update app_user set totp_secret_encrypted = $2, totp_enabled = false, totp_last_step = null where id = $1', [s.user_id, encrypt({ secret })]);
  return { secret, url: otpauthUrl(secret, s.email) };
}

/** 2FA setup step 2: once the app's code checks out, 2FA is on and the recovery codes are shown ONCE */
export async function completeMfaSetup(db: Db, stepToken: string, code: string, ip?: string) {
  const s = await stepSession(db, stepToken, 'mfa_setup');
  if (!s.totp_secret_encrypted) throw new AuthError('invalid_code', 'Start the setup first');
  const step = verifyTotp(decrypt(s.totp_secret_encrypted).secret, String(code ?? '').trim(), null);
  if (step == null) { await countFailure(db, s.user_id); throw new AuthError('invalid_code', 'Wrong code; enter the current code from the app'); }
  const codes = recoveryCodes();
  const c = await db.connect();
  try {
    await c.query('begin');
    await c.query('update app_user set totp_enabled = true, totp_last_step = $2, failed_attempts = 0, last_login_at = now() where id = $1', [s.user_id, step]);
    await c.query('delete from recovery_code where user_id = $1', [s.user_id]);
    for (const k of codes) await c.query('insert into recovery_code (user_id, code_hash) values ($1,$2)', [s.user_id, sha256(normalizeRecoveryCode(k))]);
    await c.query('delete from user_session where id = $1', [s.id]);
    await c.query('commit');
  } catch (e) { await c.query('rollback'); throw e; } finally { c.release(); }
  return { ...(await openSession(db, s.user_id, 'full', ip)), recoveryCodes: codes };
}

/** On every request: full session → user and memberships */
export async function resolveSession(db: Db, token: string): Promise<SessionUser | null> {
  if (!token) return null;
  const r = await db.query(
    `update user_session s set last_used_at = now()
     from app_user u
     where s.token_hash = $1 and s.stage = 'full' and s.expires_at > now() and u.id = s.user_id and u.status = 'active' and u.totp_enabled
     returning s.id as session_id, u.id, u.email, u.name, u.is_platform_admin, u.locale`, [sha256(token)]);
  if (!r.rowCount) return null;
  const u = r.rows[0];
  const m = await db.query('select hotel_id, role from membership where user_id = $1', [u.id]);
  return { id: u.id, email: u.email, name: u.name, isPlatformAdmin: u.is_platform_admin, locale: u.locale, sessionId: u.session_id, memberships: new Map(m.rows.map((x) => [x.hotel_id, x.role])) };
}

export const LOCALES = ['tr', 'en'] as const;
export type Locale = typeof LOCALES[number];

export async function setLocale(db: Db, userId: string, locale: Locale) {
  await db.query('update app_user set locale = $2 where id = $1', [userId, locale]);
}

export async function logout(db: Db, sessionId: string) {
  await db.query('delete from user_session where id = $1', [sessionId]);
}

/** A-06 */
export async function changePassword(db: Db, userId: string, current: string, next: string) {
  const r = await db.query('select password_hash from app_user where id = $1', [userId]);
  if (!(await verifyPassword(current ?? '', r.rows[0]?.password_hash ?? null))) {
    await countFailure(db, userId);
    throw new AuthError('invalid_credentials', 'The current password is wrong');
  }
  checkPassword(next);
  await db.query('update app_user set password_hash = $2 where id = $1', [userId, await hashPassword(next)]);
  await db.query('delete from user_session where user_id = $1', [userId]);
}

/** Lost phone: a platform admin resets 2FA; the user sets it up again at the next login (A-06) */
export async function resetMfa(db: Db, userId: string) {
  const r = await db.query('update app_user set totp_enabled = false, totp_secret_encrypted = null, totp_last_step = null where id = $1', [userId]);
  if (!r.rowCount) throw new AuthError('not_found', 'User not found');
  await db.query('delete from recovery_code where user_id = $1', [userId]);
  await db.query('delete from user_session where user_id = $1', [userId]);
}

// ── Memberships and invitations ─────────────────────────────────────────

export async function addMember(db: Db, m: { hotelId: string; email: string; name: string; role: Role; addedBy: string }) {
  const existing = await db.query('select id, password_hash from app_user where lower(email) = lower($1)', [m.email.trim()]);
  const userId = existing.rowCount ? existing.rows[0].id as string : await createUser(db, { email: m.email, name: m.name });
  let invitationToken: string | undefined;
  if (!existing.rowCount || !existing.rows[0].password_hash) {
    invitationToken = randomToken('ghi');
    await db.query(`insert into invitation (token_hash, user_id, expires_at) values ($1,$2, now() + $3::interval)`, [sha256(invitationToken), userId, `${DURATION.invitationHours} hours`]);
  }
  try {
    await db.query('insert into membership (user_id, hotel_id, role, added_by) values ($1,$2,$3,$4)', [userId, m.hotelId, m.role, m.addedBy]);
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new AuthError('conflict', 'This user is already a member of this hotel');
    throw e;
  }
  return { userId, invitationToken };
}

export async function acceptInvitation(db: Db, invitationToken: string, password: string, ip?: string) {
  checkPassword(password);
  const r = await db.query(
    `update invitation set used_at = now() where token_hash = $1 and used_at is null and expires_at > now() returning user_id`, [sha256(invitationToken ?? '')]);
  if (!r.rowCount) throw new AuthError('invalid_token', 'The invitation is invalid, used or expired');
  const id = r.rows[0].user_id;
  await db.query('update app_user set password_hash = $2 where id = $1', [id, await hashPassword(password)]);
  return { status: 'mfa_setup_required' as const, ...(await openSession(db, id, 'mfa_setup', ip)) };
}

export async function listMembers(db: Db, hotelId: string) {
  return (await db.query(
    `select u.id, u.email, u.name, m.role, u.totp_enabled, u.password_hash is not null as activated
     from membership m join app_user u on u.id = m.user_id where m.hotel_id = $1 order by u.name`, [hotelId])).rows;
}

export async function removeMember(db: Db, hotelId: string, userId: string) {
  const r = await db.query('delete from membership where hotel_id = $1 and user_id = $2 returning role', [hotelId, userId]);
  if (!r.rowCount) throw new AuthError('not_found', 'Membership not found');
  return r.rows[0].role as Role;
}

export async function ownerCount(db: Db, hotelId: string) {
  return (await db.query(`select count(*)::int n from membership where hotel_id = $1 and role = 'owner'`, [hotelId])).rows[0].n as number;
}

export async function hotelsByIds(db: Db, hotelIds: string[]) {
  if (!hotelIds.length) return [];
  return (await db.query('select id, name from hotel where id = any($1::uuid[])', [hotelIds])).rows;
}

export async function addMembership(db: Db, userId: string, hotelId: string, role: Role, addedBy: string) {
  await db.query('insert into membership (user_id, hotel_id, role, added_by) values ($1,$2,$3,$4)', [userId, hotelId, role, addedBy]);
}

// ── Self sign-up (ADR-026) ─────────────────────────────────────────────
/** S-01..S-08. Trial length is a business decision (K-51); the code and limits are security rules. */
export const SIGNUP = { codeMinutes: 30, maxCodeAttempts: 5, maxPerEmailPerHour: 5, trialDays: 30 };

export interface SignupInput { name: string; email: string; password: string; hotelName: string; roomCount: number; currency: 'EUR' | 'TRY'; locale: Locale }

/** S-01: nothing is created yet; a 6-digit code goes to the email address. Returns the browser's token and the code (the caller emails it). */
export async function startSignup(db: Db, x: SignupInput, ip?: string) {
  checkPassword(x.password);
  const email = (x.email ?? '').trim();
  const name = (x.name ?? '').trim(), hotelName = (x.hotelName ?? '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new AuthError('invalid_request', 'Enter a valid email address');
  if (!name || name.length > 120 || !hotelName || hotelName.length > 120) throw new AuthError('invalid_request', 'Name and hotel name are required');
  if (!Number.isInteger(x.roomCount) || x.roomCount < 1 || x.roomCount > 500) throw new AuthError('invalid_request', 'Room count must be between 1 and 500');
  // S-02: a flood of sign-ups for one address is refused (the route is also limited per IP)
  const recent = (await db.query(`select count(*)::int n from signup_request where lower(email) = lower($1) and created_at > now() - interval '1 hour'`, [email])).rows[0].n;
  if (recent >= SIGNUP.maxPerEmailPerHour) throw new AuthError('too_many_attempts', 'Too many sign-ups for this address; try again in an hour');
  const token = randomToken('ghs');
  const code = String(randomInt(100000, 1000000));
  const r = await db.query(
    `insert into signup_request (token_hash, code_hash, email, name, password_hash, hotel_name, room_count, reporting_currency, locale, expires_at, ip)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9, now() + $10::interval, $11) returning id, expires_at`,
    [sha256(token), sha256(`${token}:${code}`), email, name, await hashPassword(x.password), hotelName, x.roomCount, x.currency, x.locale, `${SIGNUP.codeMinutes} minutes`, ip ?? null]);
  return { id: r.rows[0].id as string, token, code, email, name, expiresAt: r.rows[0].expires_at as Date };
}

/**
 * S-03..S-06: the right code creates the user, the hotel (with its trial end) and the owner membership in one statement,
 * then opens the 2FA setup step: every account has 2FA from the start (ADR-006).
 */
export async function verifySignup(db: Db, token: string, code: string, ip?: string) {
  const r = await db.query(`select * from signup_request where token_hash = $1 and consumed_at is null and expires_at > now()`, [sha256(token ?? '')]);
  const s = r.rows[0];
  if (!s) throw new AuthError('invalid_token', 'The sign-up has expired or was already used; start again');
  if (s.attempts >= SIGNUP.maxCodeAttempts) throw new AuthError('too_many_attempts', 'Too many wrong codes; start the sign-up again');
  const given = String(code ?? '').replace(/\D/g, '');
  const ok = given.length === 6 && timingSafeEqual(Buffer.from(sha256(`${token}:${given}`)), Buffer.from(s.code_hash));
  if (!ok) { await db.query('update signup_request set attempts = attempts + 1 where id = $1', [s.id]); throw new AuthError('invalid_code', 'The code is wrong'); }
  let row: { user_id: string; hotel_id: string };
  try {
    row = (await db.query(
      `with u as (insert into app_user (email, name, password_hash, locale) values ($1,$2,$3,$4) returning id),
            h as (insert into hotel (name, room_count, reporting_currency, data_region, trial_ends_at) values ($5,$6,$7,$8, now() + $9::interval) returning id),
            m as (insert into membership (user_id, hotel_id, role, added_by) select u.id, h.id, 'owner', u.id from u, h returning user_id, hotel_id)
       select user_id, hotel_id from m`,
      [s.email, s.name, s.password_hash, s.locale, s.hotel_name, s.room_count, s.reporting_currency, dataRegion(), `${SIGNUP.trialDays} days`])).rows[0];
  } catch (e) {
    if ((e as { code?: string }).code === '23505') {
      await db.query('update signup_request set consumed_at = now() where id = $1', [s.id]);
      throw new AuthError('conflict', 'An account with this email already exists; log in instead');
    }
    throw e;
  }
  await db.query('update signup_request set consumed_at = now() where id = $1', [s.id]);
  const step = await openSession(db, row.user_id, 'mfa_setup', ip);
  return { ...step, userId: row.user_id, hotelId: row.hotel_id };
}
