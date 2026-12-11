/**
 * Login, 2FA (authenticator app), roles, hotel isolation and RLS (ADR-006, A-01..A-06).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/api/app.js';
import { tx, type Db } from '../src/db.js';
import { base32, base32Decode, hotp, totp, verifyTotp } from '../src/modules/auth/crypto.js';
import { canAssignRole, isAllowed } from '../src/modules/auth/permissions.js';
import { createUser } from '../src/modules/auth/repository.js';
import { acceptInviteAndLogIn, bearer, createAndLogIn, tempDb, type TestUser } from './helpers.js';

describe('TOTP (RFC 6238 test vectors)', () => {
  const secret = base32(Buffer.from('12345678901234567890'));
  it('base32 round trip', () => {
    expect(secret).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(base32Decode(secret).toString()).toBe('12345678901234567890');
  });
  it('matches the RFC 6238 SHA-1 vectors', () => {
    const k = Buffer.from('12345678901234567890');
    expect(hotp(k, Math.floor(59 / 30), 8)).toBe('94287082');
    expect(hotp(k, Math.floor(1111111109 / 30), 8)).toBe('07081804');
    expect(hotp(k, Math.floor(2000000000 / 30), 8)).toBe('69279037');
  });
  it('accepts ±1 step, refuses reuse and older codes (A-04)', () => {
    const t = 1_800_000_000_000;
    const code = totp(secret, t);
    const step = verifyTotp(secret, code, null, t);
    expect(step).toBe(Math.floor(t / 1000 / 30));
    expect(verifyTotp(secret, code, step, t)).toBeNull();                         // same code again
    expect(verifyTotp(secret, totp(secret, t - 30_000), null, t)).not.toBeNull(); // clock drift
    expect(verifyTotp(secret, totp(secret, t - 90_000), null, t)).toBeNull();     // too old
    expect(verifyTotp(secret, 'abcdef', null, t)).toBeNull();
  });
});

describe('role matrix', () => {
  it('only the owner approves budgets; staff sees no financials', () => {
    expect(isAllowed('owner', 'budget.approve')).toBe(true);
    expect(isAllowed('consultant', 'budget.approve')).toBe(false);
    expect(isAllowed('staff', 'budget.read')).toBe(false);
    expect(isAllowed('staff', 'reservations.write')).toBe(true);
    expect(canAssignRole({ role: 'consultant', isPlatformAdmin: false }, 'owner')).toBe(false);
    expect(canAssignRole({ role: 'consultant', isPlatformAdmin: false }, 'staff')).toBe(true);
  });
});

/** The next code after the last used step that is still valid now (even across a 30-second boundary) */
const nextCode = (secret: string, last: number) => hotp(base32Decode(secret), Math.max(last + 1, Math.floor(Date.now() / 30_000)));
const lastStep = async (db: Db, email: string) => Number((await db.query('select totp_last_step from app_user where email = $1', [email])).rows[0].totp_last_step);
const resetAttempts = (db: Db, email: string) => db.query('update app_user set failed_attempts = 0 where email = $1', [email]);

let db: Db, closeDb: () => Promise<void>, app: Awaited<ReturnType<typeof buildApp>>;
let cenk: TestUser;
const sampleBudget = {
  months: Array.from({ length: 12 }, (_, i) => ({ open_days: i >= 4 && i <= 9 ? 30 : 0, closed_room_nights: 0, occupancy: 0.6, adr: 150, other_revenue: 0, fx_rate: 50 })),
  channels: [{ name: 'Direct', share: 1, commission: 0 }],
  expenses: [{ category: 'Staff', behavior: 'fixed', currency: 'TRY', monthly: Array(12).fill(100000) }],
};

beforeAll(async () => {
  ({ db, close: closeDb } = await tempDb('auth'));
  app = await buildApp({ db, rateLimit: { general: 10_000, login: 10_000 } });
  cenk = await createAndLogIn(app, db, { email: 'cenk@ginahotel.test', name: 'Cenk', admin: true });
});
afterAll(async () => { await app?.close(); await closeDb?.(); });

describe('login and 2FA (A-01..A-04)', () => {
  it('wrong password and unknown email give the same answer (A-03)', async () => {
    const a = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: 'cenk@ginahotel.test', password: 'wrong-password-0000' } });
    const b = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: 'nobody@ginahotel.test', password: 'wrong-password-0000' } });
    expect(a.statusCode).toBe(401); expect(b.statusCode).toBe(401);
    expect(a.json()).toEqual(b.json());
    await resetAttempts(db, 'cenk@ginahotel.test');
  });

  it('a setup token cannot be used as a session; a wrong first code is refused (A-01)', async () => {
    await createUser(db, { email: 'new@ginahotel.test', name: 'New', password: 'very-secret-password-123' });
    const l = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: 'new@ginahotel.test', password: 'very-secret-password-123' } });
    expect(l.json().status).toBe('mfa_setup_required');
    const st = l.json().setup_token;
    expect((await app.inject({ method: 'GET', url: '/v1/me', headers: bearer(st) })).statusCode).toBe(401);
    const s = await app.inject({ method: 'POST', url: '/v1/auth/mfa/setup', payload: { setup_token: st } });
    expect(s.json().otpauth_url).toMatch(/^otpauth:\/\/totp\/GinaHotel%3Anew%40ginahotel\.test\?secret=[A-Z2-7]+&issuer=GinaHotel/);
    expect((await app.inject({ method: 'POST', url: '/v1/auth/mfa/activate', payload: { setup_token: st, code: '000000' } })).statusCode).toBe(401);
    const ok = await app.inject({ method: 'POST', url: '/v1/auth/mfa/activate', payload: { setup_token: st, code: totp(s.json().secret) } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().recovery_codes).toHaveLength(10);
    // the setup token is single-use
    expect((await app.inject({ method: 'POST', url: '/v1/auth/mfa/setup', payload: { setup_token: st } })).statusCode).toBe(401);
  });

  it('after 2FA is on: login asks for the code; the same code cannot be reused (A-04)', async () => {
    const me = await app.inject({ method: 'GET', url: '/v1/me', headers: bearer(cenk.token) });
    expect(me.json()).toMatchObject({ email: 'cenk@ginahotel.test', is_platform_admin: true });

    const l = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: cenk.email, password: cenk.password } });
    expect(l.json().status).toBe('mfa_required');
    const last = await lastStep(db, cenk.email);
    const used = hotp(base32Decode(cenk.secret), last); // the last accepted code
    expect((await app.inject({ method: 'POST', url: '/v1/auth/mfa/verify', payload: { mfa_token: l.json().mfa_token, code: used } })).statusCode).toBe(401);
    const v = await app.inject({ method: 'POST', url: '/v1/auth/mfa/verify', payload: { mfa_token: l.json().mfa_token, code: nextCode(cenk.secret, last) } });
    expect(v.statusCode).toBe(200);
    expect(v.json().token).toMatch(/^gh_/);
    await resetAttempts(db, cenk.email);
  });

  it('a recovery code works exactly once', async () => {
    const code = cenk.recoveryCodes[0];
    const step1 = async () => (await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: cenk.email, password: cenk.password } })).json().mfa_token;
    expect((await app.inject({ method: 'POST', url: '/v1/auth/mfa/verify', payload: { mfa_token: await step1(), code: code.toUpperCase() } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/v1/auth/mfa/verify', payload: { mfa_token: await step1(), code } })).statusCode).toBe(401);
    await resetAttempts(db, cenk.email);
  });

  it('5 wrong passwords lock the account for 15 minutes, even for the right password (A-02)', async () => {
    const u = await createAndLogIn(app, db, { email: 'lock@ginahotel.test', name: 'Lock' });
    for (let i = 0; i < 5; i++) await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: u.email, password: 'wrong-password-0000' } });
    expect((await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: u.email, password: u.password } })).statusCode).toBe(401);
    await db.query("update app_user set locked_until = now() - interval '1 second' where email = $1", [u.email]);
    expect((await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: u.email, password: u.password } })).statusCode).toBe(200);
  });

  it('logout ends the session; a password change ends all sessions (A-06)', async () => {
    const u = await createAndLogIn(app, db, { email: 'logout@ginahotel.test', name: 'Logout' });
    expect((await app.inject({ method: 'POST', url: '/v1/auth/logout', headers: bearer(u.token) })).statusCode).toBe(204);
    expect((await app.inject({ method: 'GET', url: '/v1/me', headers: bearer(u.token) })).statusCode).toBe(401);

    const l = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: u.email, password: u.password } });
    const v = await app.inject({ method: 'POST', url: '/v1/auth/mfa/verify', payload: { mfa_token: l.json().mfa_token, code: nextCode(u.secret, await lastStep(db, u.email)) } });
    const t = v.json().token;
    expect((await app.inject({ method: 'POST', url: '/v1/auth/password', headers: bearer(t), payload: { current_password: u.password, new_password: 'short' } })).statusCode).toBe(422);
    expect((await app.inject({ method: 'POST', url: '/v1/auth/password', headers: bearer(t), payload: { current_password: u.password, new_password: 'brand-new-password-456' } })).statusCode).toBe(204);
    expect((await app.inject({ method: 'GET', url: '/v1/me', headers: bearer(t) })).statusCode).toBe(401);
  });

  it('a platform admin can reset a lost 2FA; the user must set it up again', async () => {
    const u = await createAndLogIn(app, db, { email: 'phone@ginahotel.test', name: 'Phone' });
    const me = (await app.inject({ method: 'GET', url: '/v1/me', headers: bearer(u.token) })).json();
    expect((await app.inject({ method: 'POST', url: `/v1/users/${me.id}/mfa/reset`, headers: bearer(u.token) })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: `/v1/users/${me.id}/mfa/reset`, headers: bearer(cenk.token) })).statusCode).toBe(204);
    expect((await app.inject({ method: 'GET', url: '/v1/me', headers: bearer(u.token) })).statusCode).toBe(401);
    const l = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: u.email, password: u.password } });
    expect(l.json().status).toBe('mfa_setup_required');
  });
});

describe('roles and hotel isolation', () => {
  let hotelA: string, hotelB: string, budgetA: string;
  let ownerA: TestUser, staffA: TestUser, ownerB: TestUser;

  it('only a platform admin creates hotels; the creator joins as consultant', async () => {
    const r = await app.inject({ method: 'POST', url: '/v1/hotels', headers: bearer(cenk.token), payload: { name: 'Hotel A', room_count: 12, reporting_currency: 'EUR' } });
    expect(r.statusCode).toBe(201);
    hotelA = r.json().id;
    hotelB = (await app.inject({ method: 'POST', url: '/v1/hotels', headers: bearer(cenk.token), payload: { name: 'Hotel B', room_count: 20, reporting_currency: 'TRY' } })).json().id;
    const me = (await app.inject({ method: 'GET', url: '/v1/me', headers: bearer(cenk.token) })).json();
    expect(me.memberships).toEqual(expect.arrayContaining([{ hotel_id: hotelA, hotel_name: 'Hotel A', role: 'consultant' }]));
    const other = await createAndLogIn(app, db, { email: 'anyone@ginahotel.test', name: 'Anyone' });
    expect((await app.inject({ method: 'POST', url: '/v1/hotels', headers: bearer(other.token), payload: { name: 'X', room_count: 1, reporting_currency: 'EUR' } })).statusCode).toBe(403);
  });

  it('invitation: the owner sets a password and 2FA, then sees the hotel as owner', async () => {
    const m = await app.inject({ method: 'POST', url: `/v1/hotels/${hotelA}/members`, headers: bearer(cenk.token), payload: { email: 'owner@hotela.test', name: 'Ayşe Owner', role: 'owner' } });
    expect(m.statusCode).toBe(201);
    expect(m.json().invite_token).toMatch(/^ghi_/);
    expect((await app.inject({ method: 'POST', url: '/v1/auth/accept-invite', payload: { invite_token: m.json().invite_token, password: 'short' } })).statusCode).toBe(422);
    ownerA = await acceptInviteAndLogIn(app, m.json().invite_token, 'owner@hotela.test');
    // the invitation is single-use
    expect((await app.inject({ method: 'POST', url: '/v1/auth/accept-invite', payload: { invite_token: m.json().invite_token, password: 'another-password-1234' } })).statusCode).toBe(401);
    const me = (await app.inject({ method: 'GET', url: '/v1/me', headers: bearer(ownerA.token) })).json();
    expect(me.memberships).toEqual([{ hotel_id: hotelA, hotel_name: 'Hotel A', role: 'owner' }]);

    const mb = await app.inject({ method: 'POST', url: `/v1/hotels/${hotelB}/members`, headers: bearer(cenk.token), payload: { email: 'owner@hotelb.test', name: 'Mehmet Owner', role: 'owner' } });
    ownerB = await acceptInviteAndLogIn(app, mb.json().invite_token, 'owner@hotelb.test');
  });

  it('a consultant may add staff but not owners; an owner may add staff', async () => {
    // Cenk is a platform admin and may assign any role; try with a consultant who is not
    const d = await app.inject({ method: 'POST', url: `/v1/hotels/${hotelA}/members`, headers: bearer(cenk.token), payload: { email: 'consultant@ginahotel.test', name: 'Consultant', role: 'consultant' } });
    const consultant = await acceptInviteAndLogIn(app, d.json().invite_token, 'consultant@ginahotel.test');
    expect((await app.inject({ method: 'POST', url: `/v1/hotels/${hotelA}/members`, headers: bearer(consultant.token), payload: { email: 'x@hotela.test', name: 'X', role: 'owner' } })).statusCode).toBe(403);
    const p = await app.inject({ method: 'POST', url: `/v1/hotels/${hotelA}/members`, headers: bearer(ownerA.token), payload: { email: 'reception@hotela.test', name: 'Reception', role: 'staff' } });
    expect(p.statusCode).toBe(201);
    staffA = await acceptInviteAndLogIn(app, p.json().invite_token, 'reception@hotela.test');
    expect((await app.inject({ method: 'POST', url: `/v1/hotels/${hotelA}/members`, headers: bearer(ownerA.token), payload: { email: 'reception@hotela.test', name: 'Reception', role: 'staff' } })).statusCode).toBe(409);
  });

  it('staff cannot see members or budgets; the consultant prepares, only the owner approves (VER-02)', async () => {
    expect((await app.inject({ method: 'GET', url: `/v1/hotels/${hotelA}/members`, headers: bearer(staffA.token) })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: `/v1/hotels/${hotelA}/budgets`, headers: bearer(staffA.token), payload: { year: 2027, ...sampleBudget } })).statusCode).toBe(403);
    const b = await app.inject({ method: 'POST', url: `/v1/hotels/${hotelA}/budgets`, headers: bearer(cenk.token), payload: { year: 2027, ...sampleBudget } });
    expect(b.statusCode).toBe(201);
    budgetA = b.json().id;
    expect((await app.inject({ method: 'GET', url: `/v1/budgets/${budgetA}`, headers: bearer(staffA.token) })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: `/v1/budgets/${budgetA}/approve`, headers: bearer(cenk.token) })).statusCode).toBe(403);
    const a = await app.inject({ method: 'POST', url: `/v1/budgets/${budgetA}/approve`, headers: bearer(ownerA.token) });
    expect(a.statusCode).toBe(200);
    expect(a.json().active_version.approved_by).toBe('Ayşe Owner');
    const row = await db.query('select approved_by_user_id, created_by_user_id from budget_version where budget_id = $1', [budgetA]);
    expect(row.rows[0].approved_by_user_id).toBeTruthy();
    expect(row.rows[0].created_by_user_id).toBeTruthy();
  });

  it("another hotel's owner gets 404 for budget and members (no leak)", async () => {
    expect((await app.inject({ method: 'GET', url: `/v1/budgets/${budgetA}`, headers: bearer(ownerB.token) })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/v1/hotels/${hotelA}/members`, headers: bearer(ownerB.token) })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: `/v1/budgets/${budgetA}/approve`, headers: bearer(ownerB.token) })).statusCode).toBe(404);
  });

  it('the last owner cannot be removed', async () => {
    const members = (await app.inject({ method: 'GET', url: `/v1/hotels/${hotelA}/members`, headers: bearer(ownerA.token) })).json().members;
    const owner = members.find((u: any) => u.role === 'owner');
    expect(members.find((u: any) => u.role === 'staff')).toMatchObject({ mfa_enabled: true, activated: true });
    expect((await app.inject({ method: 'DELETE', url: `/v1/hotels/${hotelA}/members/${owner.user_id}`, headers: bearer(cenk.token) })).statusCode).toBe(409);
    const staff = members.find((u: any) => u.role === 'staff');
    expect((await app.inject({ method: 'DELETE', url: `/v1/hotels/${hotelA}/members/${staff.user_id}`, headers: bearer(ownerA.token) })).statusCode).toBe(204);
    expect((await app.inject({ method: 'GET', url: '/v1/me', headers: bearer(staffA.token) })).json().memberships).toEqual([]);
  });

  it('RLS is enforced at runtime: a transaction sees only its hotels', async () => {
    const seen = await tx(db, [hotelB], async (c) => ({
      hotels: (await c.query('select id from hotel')).rows.map((r) => r.id),
      budgets: (await c.query('select id from budget')).rows.length,
    }));
    expect(seen.hotels).toEqual([hotelB]);
    expect(seen.budgets).toBe(0); // hotel A's budget is invisible
    await expect(tx(db, [hotelB], (c) => c.query('insert into budget (hotel_id, year) values ($1, 2030)', [hotelA]))).rejects.toThrow(/row-level security/);
  });
});

describe('access without a session', () => {
  it('stored data needs login; the stateless calculator does not', async () => {
    expect((await app.inject({ method: 'GET', url: '/v1/budgets/00000000-0000-0000-0000-000000000000' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/v1/me', headers: { authorization: 'Bearer gh_fake' } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/v1/budget-keys' })).statusCode).toBe(200);
  });

  it('login is rate limited per IP', async () => {
    const limited = await buildApp({ db, rateLimit: { general: 1000, login: 3 } });
    const codes = [];
    for (let i = 0; i < 4; i++) codes.push((await limited.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: 'nobody@x.test', password: 'wrong-password-0000' } })).statusCode);
    expect(codes).toEqual([401, 401, 401, 429]);
    await limited.close();
  });
});
