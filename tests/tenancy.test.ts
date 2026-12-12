/**
 * Tenant isolation audit: inspects the database itself, so tables added later are covered too.
 *
 *  T-1 Every table with hotel data has hotel_id, RLS on, and a policy that shows only permitted hotels.
 *  T-2 Tables without hotel_id are only those on the known list (every new exception must be a conscious decision).
 *  T-3 A hotel transaction cannot read or write another hotel's rows, nor see platform-level rows.
 *  T-4 A child row cannot point at another hotel's parent row (composite foreign keys).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tx, type Db } from '../src/db.js';
import { tempDb } from './helpers.js';

/** Tables without hotel_id, and why */
const EXCEPTIONS: Record<string, string> = {
  hotel: 'the hotel itself; RLS on id',
  account: 'company record, no hotel data',
  app_user: 'a person; access to hotels comes through membership',
  user_session: 'auth module, no hotel data',
  recovery_code: 'auth module, no hotel data',
  invitation: 'auth module, no hotel data',
  signup_request: 'auth module: a sign-up waiting for its email code; the hotel does not exist yet',
  schema_migrations: 'migration log',
};
/** Tables whose hotel_id may be null: only the system sees null rows (T-3) */
const NULLABLE = new Set(['integration_connection', 'integration_call_log', 'integration_inbox', 'integration_job']);

let db: Db, closeDb: () => Promise<void>;
beforeAll(async () => { ({ db, close: closeDb } = await tempDb('tenancy')); });
afterAll(async () => { await closeDb?.(); });

describe('tenant isolation audit', () => {
  it('T-1/T-2: every table either carries hotel_id with RLS, or is a known exception', async () => {
    const r = await db.query(`
      select c.relname as tbl, c.relrowsecurity as rls,
        (select is_nullable from information_schema.columns i where i.table_schema='public' and i.table_name=c.relname and i.column_name='hotel_id') as nullable,
        coalesce((select string_agg(pg_get_expr(p.polqual, p.polrelid), ' ') from pg_policy p where p.polrelid = c.oid), '') as policy
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p')`);
    const problems: string[] = [];
    for (const t of r.rows) {
      if (t.nullable == null) { if (!(t.tbl in EXCEPTIONS)) problems.push(`${t.tbl}: no hotel_id and not on the exception list`); continue; }
      if (!t.rls) problems.push(`${t.tbl}: RLS is off`);
      if (!/hotel_id = ANY \(app_hotel_ids\(\)\)/.test(t.policy)) problems.push(`${t.tbl}: the policy does not check hotel_id`);
      if (/IS NULL/i.test(t.policy)) problems.push(`${t.tbl}: the policy shows hotel-less rows to everyone`);
      if (t.nullable === 'YES' && !NULLABLE.has(t.tbl)) problems.push(`${t.tbl}: hotel_id may be null`);
    }
    expect(r.rows.find((t) => t.tbl === 'hotel')?.rls).toBe(true);
    expect(problems).toEqual([]);
  });

  let a: string, b: string, typeA: string;

  it('T-3: a hotel transaction cannot read or write another hotel, nor see platform-level rows', async () => {
    a = (await db.query(`insert into hotel (name, room_count, reporting_currency) values ('A', 10, 'EUR') returning id`)).rows[0].id;
    b = (await db.query(`insert into hotel (name, room_count, reporting_currency) values ('B', 10, 'EUR') returning id`)).rows[0].id;
    typeA = (await db.query(`insert into room_type (hotel_id, code, name) values ($1, 'DBL', 'Double') returning id`, [a])).rows[0].id;
    await db.query(`insert into integration_connection (hotel_id, domain, provider, name) values (null, 'channel_manager', 'fake', 'Platform account')`);
    await db.query(`insert into integration_connection (hotel_id, domain, provider, name) values ($1, 'channel_manager', 'fake', 'A connection')`, [a]);

    const seen = await tx(db, [b], async (c) => ({
      roomTypes: (await c.query('select count(*)::int n from room_type')).rows[0].n,
      connections: (await c.query('select name from integration_connection')).rows.map((x) => x.name),
      hotels: (await c.query('select name from hotel')).rows.map((x) => x.name),
    }));
    expect(seen).toEqual({ roomTypes: 0, connections: [], hotels: ['B'] });

    // cannot update another hotel's row (0 rows), cannot write in another hotel's name (RLS error)
    const u = await tx(db, [b], (c) => c.query(`update hotel set name = 'taken' where id = $1`, [a]));
    expect(u.rowCount).toBe(0);
    await expect(tx(db, [b], (c) => c.query(`insert into integration_connection (hotel_id, domain, provider, name) values ($1, 'payment', 'fake', 'x')`, [a]))).rejects.toThrow(/row-level security/);
    await expect(tx(db, [b], (c) => c.query(`insert into integration_connection (hotel_id, domain, provider, name) values (null, 'payment', 'fake', 'x')`))).rejects.toThrow(/row-level security/);

    // the system (outside tx) sees the platform row
    expect((await db.query(`select count(*)::int n from integration_connection where hotel_id is null`)).rows[0].n).toBe(1);
  });

  it("T-4: a child row cannot point at another hotel's parent, even for the system", async () => {
    // Hotel B's room may not use hotel A's room type
    await expect(db.query(`insert into room (hotel_id, room_type_id, number) values ($1, $2, '101')`, [b, typeA])).rejects.toThrow(/foreign key/);
    await expect(db.query(`insert into rate_plan (hotel_id, room_type_id, code, name, currency) values ($1, $2, 'BAR', 'BAR', 'EUR')`, [b, typeA])).rejects.toThrow(/foreign key/);
    // the same hotel is fine
    await db.query(`insert into room (hotel_id, room_type_id, number) values ($1, $2, '101')`, [a, typeA]);
  });

  it('T-3: an empty permission list sees nothing at all', async () => {
    const n = await tx(db, [], async (c) => (await c.query(`select (select count(*) from hotel) + (select count(*) from integration_connection) + (select count(*) from membership) as n`)).rows[0].n);
    expect(Number(n)).toBe(0);
  });
});
