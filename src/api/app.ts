import Fastify from 'fastify';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import rateLimit from '@fastify/rate-limit';
import { budgetRoutes } from './v1/budgets.js';
import { storedBudgetRoutes } from './v1/stored-budgets.js';
import { channelRoutes } from './v1/channels.js';
import { authRoutes } from './v1/auth.js';
import { bookingRoutes } from './v1/booking.js';
import { pmsRoutes } from './v1/pms.js';
import { paymentWebhookRoutes } from './v1/payment-webhooks.js';
import { handleKnownError } from './guard.js';
import type { Db } from '../db.js';

export interface AppOptions {
  logger?: boolean;
  db?: Db;
  /** Requests per minute per IP. login: login, 2FA and invitation endpoints */
  rateLimit?: { general: number; login: number; booking?: number };
  /** Behind a reverse proxy (hosting), to see the real client IP */
  trustProxy?: boolean;
}

export async function buildApp(opts: AppOptions = {}) {
  const limit = opts.rateLimit ?? { general: 300, login: 10 };
  const app = Fastify({ logger: opts.logger ?? false, trustProxy: opts.trustProxy ?? false, ajv: { customOptions: { coerceTypes: false } } });
  app.decorateRequest('user', null);
  await app.register(rateLimit, { max: limit.general, timeWindow: '1 minute' });
  await app.register(swagger, {
    openapi: {
      info: { title: 'GinaHotel API', version: '0.2.0', description: 'Owner dashboard platform API. Keys are stable and versioned (GET /v1/budget-keys). Log in with /v1/auth/login, then send Authorization: Bearer <token>.' },
      components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } },
    },
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });
  app.setErrorHandler((e, _req, reply) => {
    if (handleKnownError(e, reply)) return;
    reply.send(e);
  });
  app.get('/health', async () => ({ ok: true }));
  await app.register(budgetRoutes); // no login: nothing is stored, calculation only
  if (opts.db) {
    await app.register(authRoutes(opts.db, limit.login));
    await app.register(storedBudgetRoutes(opts.db));
    await app.register(channelRoutes(opts.db)); // own scope: raw body, verified by signature
    await app.register(paymentWebhookRoutes(opts.db)); // own scope: raw body, verified by signature
    await app.register(bookingRoutes(opts.db, limit.booking ?? 30));
    await app.register(pmsRoutes(opts.db));
  }
  return app;
}
