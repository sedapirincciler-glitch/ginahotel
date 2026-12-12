/**
 * Background worker: the same image as the web server, started with `npm run worker` (modular monolith, ADR-003).
 * Every 15 seconds: expire booking holds (B-03, B-10), run due integration jobs (refunds, pushes, email).
 * Channel inbox processing and ARI pushes are added here when the first real channel manager adapter is connected.
 */
import { createDb, migrate } from './db.js';
import { dataRegion } from './config.js';
import { runDueJobs } from './integration/jobs.js';
import { expireHolds, registerPaymentJobs } from './modules/booking/engine.js';
import { emailConfig, emailProvider, registerEmailJobs, setEmailOn } from './modules/notify/email.js';
import { issueDuePins, registerCheckinJobs } from './modules/checkin/checkin.js';
import { runTaskJobs } from './modules/tasks/tasks.js';
import { runAlertRules } from './modules/finance/alerts.js';
import { runRecommendations } from './modules/revenue/auto.js';
import { runScheduledShops } from './modules/revenue/shop.js';
import { purgeOldChats } from './modules/guestchat/chat.js';
import { sendWeeklyReports } from './modules/finance/weekly.js';

dataRegion(); // R-03
const db = createDb();
await migrate(db);
registerPaymentJobs(db);
registerCheckinJobs(db);
const email = emailConfig(); // ADR-012: off unless EMAIL_PROVIDER is set
setEmailOn(email);
if (email) registerEmailJobs(await emailProvider(email), email);

const INTERVAL_MS = Number(process.env.WORKER_INTERVAL_MS ?? 15_000);
let stopping = false;
let lastRules = 0;
let lastRecs = '';
for (const s of ['SIGINT', 'SIGTERM'] as const) process.on(s, () => { stopping = true; });

while (!stopping) {
  try {
    const expired = await expireHolds(db);
    const pins = await issueDuePins(db); // ADR-013 C-06: door codes due at 14:00 on the arrival day
    const jobs = await runDueJobs(db);
    const tasks = await runTaskJobs(db); // ADR-015 T-02, T-05
    // ADR-020: alert rules once an hour (UYR-01..05, 08); the weekly P&L email on Monday morning (BUD-07)
    if (Date.now() - lastRules > 3_600_000) { lastRules = Date.now(); await runAlertRules(db); await sendWeeklyReports(db); await purgeOldChats(db); }
    // RV-12: competitor price scans that are due (each hotel's own interval); the check itself is cheap
    await runScheduledShops(db);
    // RV-07: recommendations once a day (first run after 05:00 UTC), before owners look at them
    const recDay = new Date().toISOString().slice(0, 10);
    if (lastRecs !== recDay && new Date().getUTCHours() >= 5) { lastRecs = recDay; await runRecommendations(db); }
    if (expired || pins || jobs.done || jobs.retry || jobs.failed || tasks.created || tasks.overdue) console.log(JSON.stringify({ at: new Date().toISOString(), expired, pins, jobs, tasks }));
  } catch (e) {
    console.error('worker tick failed', e); // the next tick tries again; nothing is lost (state is in the database)
  }
  await new Promise((r) => setTimeout(r, INTERVAL_MS));
}
await db.end();
