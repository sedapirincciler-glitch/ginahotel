import pg from 'pg';
import { readFileSync, readdirSync } from 'node:fs';

export type Db = pg.Pool;
export type Tx = pg.PoolClient;

/** Restricted role used inside every transaction so that RLS applies (owners and superusers bypass it). ADR-006. */
const APP_ROLE = process.env.DB_APP_ROLE ?? 'gina_app';
if (!/^[a-z_][a-z0-9_]*$/.test(APP_ROLE)) throw new Error('DB_APP_ROLE is not a valid role name');

export function createDb(url = process.env.DATABASE_URL ?? 'postgres://gina:gina@localhost/gina'): Db {
  // Managed databases (Supabase) sign their TLS certificate with their own CA: give it as PEM in DATABASE_CA_CERT and the
  // connection is encrypted and verified. Leave sslmode out of DATABASE_URL then, or it overrides this.
  const ca = process.env.DATABASE_CA_CERT?.replace(/\\n/g, '\n').trim();
  const max = Number(process.env.DB_POOL_MAX ?? 10);
  const pool = new pg.Pool({ connectionString: url, max: Number.isInteger(max) && max > 0 ? max : 10, ...(ca ? { ssl: { ca, rejectUnauthorized: true } } : {}) });
  // A pooler (Supabase Supavisor) or the database may close an idle connection (restart, maintenance). pg then emits
  // 'error' on the pool; without a listener that crashes the process. The pool drops the broken client and opens a new one.
  pool.on('error', (e) => console.error('db: idle connection closed:', e.message));
  pg.types.setTypeParser(1700, (v) => Number(v)); // numeric → number (reading only; calculations use Decimal)
  return pool;
}

/**
 * Runs the .sql files under db/migrations once each, in order.
 * The API and the worker start together on deploy: an advisory lock lets only one of them migrate; the other waits, then finds nothing to do.
 */
export async function migrate(db: Db, dir = new URL('../db/migrations/', import.meta.url)) {
  const lock = await db.connect();
  try {
    await lock.query('select pg_advisory_lock(472716001)'); // GinaHotel migrations
    await db.query('create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())');
    const done = new Set((await db.query('select name from schema_migrations')).rows.map((r) => r.name));
    for (const f of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
      if (done.has(f)) continue;
      const c = await db.connect();
      try {
        await c.query('begin');
        await c.query(readFileSync(new URL(f, dir), 'utf8'));
        await c.query('insert into schema_migrations(name) values ($1)', [f]);
        await c.query('commit');
      } catch (e) {
        await c.query('rollback');
        throw e;
      } finally {
        c.release();
      }
    }
  } finally {
    await lock.query('select pg_advisory_unlock(472716001)').catch(() => {});
    lock.release();
  }
}

/**
 * Runs `fn` in a transaction that can only see the given hotels (architecture §4.1, ADR-006):
 * sets app.hotel_ids and switches to the restricted role, so the database enforces tenant isolation.
 */
export async function tx<T>(db: Db, hotelIds: string[], fn: (c: Tx) => Promise<T>): Promise<T> {
  const c = await db.connect();
  try {
    await c.query('begin');
    await c.query("select set_config('app.hotel_ids', $1, true)", [`{${hotelIds.join(',')}}`]);
    await c.query(`set local role ${APP_ROLE}`);
    const r = await fn(c);
    await c.query('commit');
    return r;
  } catch (e) {
    await c.query('rollback');
    throw e;
  } finally {
    c.release();
  }
}
