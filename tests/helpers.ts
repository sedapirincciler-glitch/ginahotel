/** Test helpers: temporary database and end-to-end login (password + authenticator code). */
import pg from 'pg';
import { readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { createDb, migrate, type Db } from '../src/db.js';
import { createUser } from '../src/modules/auth/repository.js';
import { totp } from '../src/modules/auth/crypto.js';

const ADMIN = process.env.DATABASE_ADMIN_URL ?? 'postgres://gina:gina@localhost/gina';

/** A fresh database per test file, dropped at the end */
export async function tempDb(name: string): Promise<{ db: Db; close: () => Promise<void> }> {
  const dbName = `gina_test_${name}_${process.pid}`;
  const a = new pg.Client(ADMIN); await a.connect(); await a.query(`drop database if exists ${dbName}`); await a.query(`create database ${dbName}`); await a.end();
  const db = createDb(ADMIN.replace(/\/[^/]+$/, `/${dbName}`));
  await migrate(db);
  return {
    db,
    close: async () => {
      await db.end();
      const b = new pg.Client(ADMIN); await b.connect(); await b.query(`drop database if exists ${dbName}`); await b.end();
    },
  };
}

export interface TestUser { token: string; secret: string; email: string; password: string; recoveryCodes: string[] }

/** Sets up 2FA with a setup token and opens a full session */
export async function setUpMfa(app: FastifyInstance, setupToken: string) {
  const s = await app.inject({ method: 'POST', url: '/v1/auth/mfa/setup', payload: { setup_token: setupToken } });
  if (s.statusCode !== 200) throw new Error(`setup ${s.statusCode} ${s.body}`);
  const secret = s.json().secret as string;
  const a = await app.inject({ method: 'POST', url: '/v1/auth/mfa/activate', payload: { setup_token: setupToken, code: totp(secret) } });
  if (a.statusCode !== 200) throw new Error(`activate ${a.statusCode} ${a.body}`);
  return { token: a.json().token as string, secret, recoveryCodes: a.json().recovery_codes as string[] };
}

/** Creates the user, logs in with the password, sets up 2FA → full token */
export async function createAndLogIn(app: FastifyInstance, db: Db, u: { email: string; name: string; password?: string; admin?: boolean }): Promise<TestUser> {
  const password = u.password ?? 'very-secret-password-123';
  await createUser(db, { email: u.email, name: u.name, password, isPlatformAdmin: u.admin });
  const l = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: u.email, password } });
  if (l.json().status !== 'mfa_setup_required') throw new Error(`login ${l.body}`);
  return { ...(await setUpMfa(app, l.json().setup_token)), email: u.email, password };
}

/** Accepts an invitation and sets up 2FA */
export async function acceptInviteAndLogIn(app: FastifyInstance, inviteToken: string, email: string, password = 'invited-password-123'): Promise<TestUser> {
  const r = await app.inject({ method: 'POST', url: '/v1/auth/accept-invite', payload: { invite_token: inviteToken, password } });
  if (r.statusCode !== 200) throw new Error(`accept ${r.statusCode} ${r.body}`);
  return { ...(await setUpMfa(app, r.json().setup_token)), email, password };
}

export const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

const read = (f: string) => JSON.parse(readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8'));
/** Sample budget in the API format, and the values the budget Excel gives for it */
export function budgetFixtures() {
  const { _note, ...input } = read('sample_budget_input.json');
  return { input, expected: read('expected_excel.json') as { lines: Record<string, { months: (number | null)[]; year: number | null }>; expenses: Record<string, { months: number[]; year: number }> } };
}
