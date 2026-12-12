/** The API and the worker start at the same time on deploy; both run migrate. Only one may apply the files. */
import { describe, expect, it } from 'vitest';
import pg from 'pg';
import { createDb, migrate } from '../src/db.js';

describe('migrations', () => {
  it('two processes migrating at once: each file is applied exactly once', async () => {
    const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL ?? 'postgres://gina:gina@localhost/gina', max: 1 });
    const name = `gina_mig_${Date.now()}`;
    await admin.query(`create database ${name}`);
    const url = (process.env.DATABASE_URL ?? 'postgres://gina:gina@localhost/gina').replace(/\/[^/]*$/, `/${name}`);
    const a = new pg.Pool({ connectionString: url, max: 3 }), b = new pg.Pool({ connectionString: url, max: 3 });
    try {
      await Promise.all([migrate(a), migrate(b)]);
      const rows = (await a.query('select name, count(*)::int n from schema_migrations group by name')).rows;
      expect(rows.length).toBeGreaterThanOrEqual(8);
      expect(rows.every((r) => r.n === 1)).toBe(true);
    } finally {
      await a.end(); await b.end();
      await admin.query(`drop database ${name}`);
      await admin.end();
    }
  });

  it('an idle connection closed by the pooler does not crash the process; the next query opens a new one', async () => {
    const db = createDb();
    try {
      const c = await db.connect();
      const pid = (await c.query('select pg_backend_pid() pid')).rows[0].pid;
      c.release();
      const admin = new pg.Client({ connectionString: process.env.DATABASE_URL ?? 'postgres://gina:gina@localhost/gina' });
      await admin.connect();
      await admin.query('select pg_terminate_backend($1)', [pid]);
      await admin.end();
      await new Promise((r) => setTimeout(r, 200));
      expect((await db.query('select 1 as ok')).rows[0].ok).toBe(1);
    } finally {
      await db.end();
    }
  });
});
