import Fastify from 'fastify';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { budgetRoutes } from './v1/budgets.js';
import { storedBudgetRoutes } from './v1/stored-budgets.js';
import { channelRoutes } from './v1/channels.js';
import type { Db } from '../db.js';

export async function buildApp(opts: { logger?: boolean; db?: Db } = {}) {
  const app = Fastify({ logger: opts.logger ?? false, ajv: { customOptions: { coerceTypes: false } } });
  await app.register(swagger, {
    openapi: { info: { title: 'GinaHotel API', version: '0.1.0', description: 'Owner dashboard platform API. Keys are stable and versioned (GET /v1/budget-keys).' } },
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });
  app.get('/health', async () => ({ ok: true }));
  await app.register(budgetRoutes);
  if (opts.db) {
    await app.register(storedBudgetRoutes(opts.db));
    await app.register(channelRoutes(opts.db)); // kendi kapsamında: ham gövde
  }
  return app;
}
