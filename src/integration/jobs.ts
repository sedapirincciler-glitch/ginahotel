/**
 * Outgoing job queue (ADR-003). Every outgoing call is a job.
 *  - Idempotency key: the same job is never queued twice.
 *  - Several workers run safely (FOR UPDATE SKIP LOCKED).
 *  - By error class: transient/rate_limited → wait and retry; auth/permanent/not_supported → failed + alert.
 *  - Adding a job inside a transaction commits with the rest of it (outbox): the job is saved or nothing is.
 */
import type { Db, Tx } from '../db.js';
import { classify, isRetryable, type IntegrationError } from './errors.js';

export interface Job { id: number; connection_id: string | null; hotel_id: string | null; kind: string; payload: any; attempts: number; max_attempts: number }
export type JobHandler = (job: Job) => Promise<void>;

const handlers = new Map<string, JobHandler>();
export function registerHandler(kind: string, fn: JobHandler) { handlers.set(kind, fn); }

export const RETRY_POLICY = { baseSec: 30, maxSec: 3600 };

export function backoff(attempt: number, err?: IntegrationError, random = Math.random): number {
  if (err?.kind === 'rate_limited' && err.retryAfterSec) return err.retryAfterSec;
  const s = Math.min(RETRY_POLICY.baseSec * 2 ** (attempt - 1), RETRY_POLICY.maxSec);
  return Math.round(s * (0.9 + 0.2 * random())); // ±10% jitter: not everything retries at the same moment
}

export async function enqueue(c: Tx | Db, job: { kind: string; idempotencyKey: string; connectionId?: string | null; hotelId?: string | null; payload?: unknown; maxAttempts?: number; at?: Date }) {
  const r = await c.query(
    `insert into integration_job (connection_id, hotel_id, kind, idempotency_key, payload, max_attempts, next_attempt_at)
     values ($1,$2,$3,$4,$5,$6,coalesce($7, now())) on conflict (idempotency_key) do nothing returning id`,
    [job.connectionId ?? null, job.hotelId ?? null, job.kind, job.idempotencyKey, JSON.stringify(job.payload ?? {}), job.maxAttempts ?? 8, job.at ?? null]);
  return (r.rows[0]?.id as number | undefined) ?? null;
}

/** Picks due jobs and runs them. The worker calls this in a loop. Runs as the system (not inside a hotel transaction). */
export async function runDueJobs(db: Db, limit = 20): Promise<{ done: number; retry: number; failed: number }> {
  const result = { done: 0, retry: 0, failed: 0 };
  const c = await db.connect();
  let jobs: Job[];
  try {
    await c.query('begin');
    jobs = (await c.query(
      `update integration_job set status = 'running', updated_at = now()
       where id in (select id from integration_job where status = 'pending' and next_attempt_at <= now()
                    order by next_attempt_at limit $1 for update skip locked)
       returning id, connection_id, hotel_id, kind, payload, attempts, max_attempts`, [limit])).rows;
    await c.query('commit');
  } catch (e) { await c.query('rollback'); throw e; } finally { c.release(); }

  for (const job of jobs) {
    const fn = handlers.get(job.kind);
    try {
      if (!fn) throw Object.assign(new Error(`No handler: ${job.kind}`), { kind: 'not_supported' });
      await fn(job);
      await db.query(`update integration_job set status = 'done', attempts = attempts + 1, last_error = null, updated_at = now() where id = $1`, [job.id]);
      result.done++;
    } catch (e) {
      const err = (e as { kind?: string }).kind === 'not_supported' && !(e instanceof Error && 'retryAfterSec' in e)
        ? Object.assign(classify(e), { kind: 'not_supported' as const }) : classify(e);
      const attempt = job.attempts + 1;
      const retry = isRetryable(err.kind) && attempt < job.max_attempts;
      await db.query(
        `update integration_job set status = $2, attempts = $3, last_error = $4, last_error_class = $5,
           next_attempt_at = now() + make_interval(secs => $6), updated_at = now() where id = $1`,
        [job.id, retry ? 'pending' : 'failed', attempt, err.message.slice(0, 500), err.kind, retry ? backoff(attempt, err) : 0]);
      if (retry) result.retry++;
      else {
        result.failed++;
        if (job.hotel_id) await db.query(
          `insert into alert (hotel_id, rule_code, priority, dedupe_key, message, reason) values ($1,'INT-JOB-FAILED','high',$2,$3,$4)
           on conflict (dedupe_key) do update set status = 'open', message = excluded.message`,
          [job.hotel_id, `job:${job.id}`, `Integration job failed (${job.kind}, ${err.kind}): ${err.message}`.slice(0, 500), JSON.stringify({ jobId: job.id, attempt })]);
      }
    }
  }
  return result;
}

/** Re-queue a failed job by hand ("Retry" in the panel) */
export async function requeue(db: Db, jobId: number) {
  await db.query(`update integration_job set status = 'pending', attempts = 0, next_attempt_at = now(), updated_at = now() where id = $1 and status = 'failed'`, [jobId]);
}
