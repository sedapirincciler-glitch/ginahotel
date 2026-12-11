import { buildApp } from './api/app.js';
import { createDb, migrate } from './db.js';
import { dataRegion } from './config.js';

console.log(`GinaHotel API · data region ${dataRegion()}`); // R-03: an unknown region stops the start

const db = createDb();
await migrate(db);
const app = await buildApp({ logger: true, db, trustProxy: process.env.TRUST_PROXY === '1' });
await app.listen({ port: Number(process.env.PORT ?? 3000), host: '0.0.0.0' });
