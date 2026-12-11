/**
 * Lets the server modules run on PGlite (PostgreSQL compiled to WebAssembly) in the browser, for the demo.
 * Same migrations, same RLS (set local role gina_app), same module code; only the driver differs.
 * PGlite has one connection: the demo server runs one request at a time (see server.ts).
 */
import type { PGlite } from '@electric-sql/pglite';
import type { Db } from '../../../src/db.js';

export function pgliteDb(pg: PGlite): Db {
  const query = async (sql: string, params?: unknown[]) => {
    const r = await pg.query<any>(sql, params as any[]);
    // like pg: rowCount is the number of rows returned for a query with a result, otherwise the rows affected
    return { rows: r.rows, rowCount: r.fields.length ? r.rows.length : (r.affectedRows ?? 0), fields: r.fields };
  };
  const client = { query, release() {} };
  return { query, connect: async () => client, end: async () => {} } as unknown as Db;
}

/** Runs the migration files (multi-statement SQL) in order */
export async function migrateInBrowser(pg: PGlite, files: [string, string][]) {
  for (const [, sql] of files) {
    // gen_random_uuid() is part of PostgreSQL since v13; the pgcrypto extension is not bundled in the browser build
    await pg.exec(sql.replace(/create extension if not exists pgcrypto;/i, ''));
  }
}
