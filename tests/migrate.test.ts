/** The API and the worker start at the same time on deploy; both run migrate. Only one may apply the files. */
import { describe, expect, it } from 'vitest';
import pg from 'pg';
import { migrate } from '../src/db.js';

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
});
