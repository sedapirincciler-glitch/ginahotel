import { buildApp } from './api/app.js';
import { createDb, migrate } from './db.js';
import { dataRegion } from './config.js';

console.log(`GinaHotel API · data region ${dataRegion()}`); // R-03: an unknown region stops the start

const db = createDb();
await migrate(db);
const app = await buildApp({
  logger: true, db, trustProxy: process.env.TRUST_PROXY === '1',
  webDir: process.env.WEB_DIR ?? new URL('../web/dist-app/', import.meta.url).pathname,
});
await app.listen({ port: Number(process.env.PORT ?? 3000), host: '0.0.0.0' });

// The hosting platform sends SIGTERM before replacing the instance: finish open requests, then close the pool
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, async () => {
    app.log.info(`${signal}: shutting down`);
    const timer = setTimeout(() => process.exit(1), 10_000).unref();
    await app.close();
    await db.end();
    clearTimeout(timer);
    process.exit(0);
  });
}
