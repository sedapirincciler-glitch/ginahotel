import pg from 'pg';
import { readFileSync, readdirSync } from 'node:fs';

export type Db = pg.Pool;
export type Tx = pg.PoolClient;

const RLS_ROLU = process.env.RLS_ROLU ?? 'gina_app';
if (!/^[a-z_][a-z0-9_]*$/.test(RLS_ROLU)) throw new Error('RLS_ROLU geçersiz');

export function createDb(url = process.env.DATABASE_URL ?? 'postgres://gina:gina@localhost/gina'): Db {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  pg.types.setTypeParser(1700, (v) => Number(v)); // numeric → number (yalnızca okuma; hesap Decimal ile yapılır)
  return pool;
}

/** db/migrations altındaki .sql dosyalarını sırayla, bir kez çalıştırır. */
export async function migrate(db: Db, dir = new URL('../db/migrations/', import.meta.url)) {
  await db.query('create table if not exists _goc (ad text primary key, calisti timestamptz not null default now())');
  const done = new Set((await db.query('select ad from _goc')).rows.map((r) => r.ad));
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (done.has(f)) continue;
    const c = await db.connect();
    try {
      await c.query('begin');
      await c.query(readFileSync(new URL(f, dir), 'utf8'));
      await c.query('insert into _goc(ad) values ($1)', [f]);
      await c.query('commit');
    } catch (e) {
      await c.query('rollback');
      throw e;
    } finally {
      c.release();
    }
  }
}

/** İşlem içinde çalıştırır; RLS için izinli otelleri ayarlar (mimari §4.1). */
export async function tx<T>(db: Db, otelIds: string[], fn: (c: Tx) => Promise<T>): Promise<T> {
  const c = await db.connect();
  try {
    await c.query('begin');
    await c.query("select set_config('app.otel_ids', $1, true)", [`{${otelIds.join(',')}}`]);
    // Tablo sahibi ve süper kullanıcı RLS'i atlar; kısıtlı role geçerek otel ayrımını veritabanına uygulatırız (ADR-006).
    await c.query(`set local role ${RLS_ROLU}`);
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
