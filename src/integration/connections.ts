/**
 * Connections and health (ADR-003). Credentials are stored encrypted and decrypted only when handed to an adapter.
 * Every external call goes through `call()`: duration is measured, the result recorded, health updated.
 */
import type { Db } from '../db.js';
import { decrypt, mask, encrypt } from './encryption.js';
import { classify, IntegrationError } from './errors.js';
import { info, type Domain } from './registry.js';

export interface IntegrationConnection {
  id: string;
  hotel_id: string | null;
  domain: Domain;
  provider: string;
  name: string;
  status: 'active' | 'paused' | 'broken';
  sandbox: boolean;
  settings: Record<string, unknown>;
  last_cursor: string | null;
}

/** After this many consecutive errors the connection is "broken" and an alert opens */
export const BROKEN_THRESHOLD = 5;

export async function createConnection(db: Db, c: { hotelId: string | null; domain: Domain; provider: string; name: string; sandbox?: boolean; settings?: Record<string, unknown>; credentials?: Record<string, string> }) {
  const p = info(c.domain, c.provider);
  if (p) {
    const missing = p.credentialFields.filter((f) => !c.credentials?.[f]);
    if (missing.length) throw new IntegrationError('permanent', `Missing credentials: ${missing.join(', ')}`);
  }
  const r = await db.query(
    `insert into integration_connection (hotel_id, domain, provider, name, sandbox, settings, credentials_encrypted)
     values ($1,$2,$3,$4,$5,$6,$7) returning id`,
    [c.hotelId, c.domain, c.provider.toLowerCase(), c.name, c.sandbox ?? false, c.settings ?? {}, c.credentials ? encrypt(c.credentials) : null]);
  return r.rows[0].id as string;
}

export async function getConnection(db: Db, id: string, domain?: Domain): Promise<IntegrationConnection> {
  const r = await db.query(
    `select id, hotel_id, domain, provider, name, status, sandbox, settings, last_cursor from integration_connection where id = $1 and ($2::text is null or domain = $2)`,
    [id, domain ?? null]);
  if (!r.rowCount) throw new IntegrationError('permanent', 'Integration connection not found');
  return r.rows[0];
}

/** Called only when handing credentials to an adapter; never logged, never returned by the API. */
export async function credentials(db: Db, id: string): Promise<Record<string, string> | undefined> {
  const r = await db.query('select credentials_encrypted from integration_connection where id = $1', [id]);
  const s = r.rows[0]?.credentials_encrypted;
  return s ? decrypt(s) : undefined;
}

/** Masked credentials for display */
export async function credentialsSummary(db: Db, id: string) {
  const c = await credentials(db, id);
  return c ? Object.fromEntries(Object.entries(c).map(([k, v]) => [k, mask(v)])) : {};
}

/**
 * Wraps an external call: duration, result and error class are recorded; health is updated.
 * No payload or personal data is recorded. The error is rethrown (classified).
 */
export async function call<T>(db: Db, conn: Pick<IntegrationConnection, 'id' | 'hotel_id' | 'domain'>, operation: string, fn: () => Promise<T>): Promise<T> {
  const t0 = Date.now();
  try {
    const result = await fn();
    await db.query(`insert into integration_call_log (connection_id, hotel_id, domain, operation, success, duration_ms) values ($1,$2,$3,$4,true,$5)`,
      [conn.id, conn.hotel_id, conn.domain, operation, Date.now() - t0]);
    await db.query(`update integration_connection set last_success_at = now(), consecutive_errors = 0, last_error = null,
                      status = case when status = 'broken' then 'active' else status end where id = $1`, [conn.id]);
    return result;
  } catch (e) {
    const err = classify(e);
    await db.query(`insert into integration_call_log (connection_id, hotel_id, domain, operation, success, error_class, duration_ms) values ($1,$2,$3,$4,false,$5,$6)`,
      [conn.id, conn.hotel_id, conn.domain, operation, err.kind, Date.now() - t0]);
    const r = await db.query(
      `update integration_connection set consecutive_errors = consecutive_errors + 1, last_error = $2,
         status = case when $3 or consecutive_errors + 1 >= $4 then 'broken' else status end
       where id = $1 returning status, consecutive_errors`, [conn.id, `${err.kind}: ${err.message}`.slice(0, 500), err.kind === 'auth', BROKEN_THRESHOLD]);
    if (r.rows[0]?.status === 'broken' && conn.hotel_id) {
      await db.query(
        `insert into alert (hotel_id, rule_code, priority, dedupe_key, message, reason) values ($1,'INT-BROKEN','high',$2,$3,$4)
         on conflict (dedupe_key) do update set status = 'open', message = excluded.message`,
        [conn.hotel_id, `broken:${conn.id}`, `The ${conn.domain} connection is not working (${err.kind}). Check the connection settings.`, JSON.stringify({ connectionId: conn.id, consecutiveErrors: r.rows[0].consecutive_errors })]);
    }
    throw err;
  }
}

/** Health panel for a hotel: its own connections plus platform-level ones (names and status only) */
export async function health(db: Db, hotelId: string) {
  return (await db.query(
    `select c.id, c.domain, c.provider, c.name, c.status, c.sandbox, c.last_success_at, c.consecutive_errors, c.last_error,
            (select count(*)::int from integration_job j where j.connection_id = c.id and j.status = 'pending') as pending_jobs,
            (select count(*)::int from integration_job j where j.connection_id = c.id and j.status = 'failed') as failed_jobs
     from integration_connection c where c.hotel_id = $1 or c.hotel_id is null order by c.domain, c.name`, [hotelId])).rows;
}
