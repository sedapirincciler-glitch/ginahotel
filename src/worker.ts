/**
 * Background worker: the same image as the web server, started with `npm run worker` (modular monolith, ADR-003).
 * Every 15 seconds: expire booking holds (B-03, B-10), run due integration jobs (refunds, pushes).
 * Channel inbox processing and ARI pushes are added here when the first real channel manager adapter is connected.
 */
import { createDb, migrate } from './db.js';
import { dataRegion } from './config.js';
import { runDueJobs } from './integration/jobs.js';
import { expireHolds, registerPaymentJobs } from './modules/booking/engine.js';

dataRegion(); // R-03
const db = createDb();
await migrate(db);
registerPaymentJobs(db);

const INTERVAL_MS = Number(process.env.WORKER_INTERVAL_MS ?? 15_000);
let stopping = false;
for (const s of ['SIGINT', 'SIGTERM'] as const) process.on(s, () => { stopping = true; });

while (!stopping) {
  try {
    const expired = await expireHolds(db);
    const jobs = await runDueJobs(db);
    if (expired || jobs.done || jobs.retry || jobs.failed) console.log(JSON.stringify({ at: new Date().toISOString(), expired, jobs }));
  } catch (e) {
    console.error('worker tick failed', e); // the next tick tries again; nothing is lost (state is in the database)
  }
  await new Promise((r) => setTimeout(r, INTERVAL_MS));
}
await db.end();
