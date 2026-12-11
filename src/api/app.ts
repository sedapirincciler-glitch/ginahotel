import Fastify from 'fastify';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import rateLimit from '@fastify/rate-limit';
import { budgetRoutes } from './v1/budgets.js';
import { storedBudgetRoutes } from './v1/stored-budgets.js';
import { channelRoutes } from './v1/channels.js';
import { authRoutes } from './v1/auth.js';
import { hataYakala } from './kimlik.js';
import type { Db } from '../db.js';

export interface AppSecenekleri {
  logger?: boolean;
  db?: Db;
  /** Dakikada istek sınırı, IP başına. giris: login, 2FA, davet uçları */
  hizSiniri?: { genel: number; giris: number };
  /** Ters vekil (barındırma) arkasında gerçek istemci IP'si için */
  trustProxy?: boolean;
}

export async function buildApp(opts: AppSecenekleri = {}) {
  const sinir = opts.hizSiniri ?? { genel: 300, giris: 10 };
  const app = Fastify({ logger: opts.logger ?? false, trustProxy: opts.trustProxy ?? false, ajv: { customOptions: { coerceTypes: false } } });
  app.decorateRequest('kullanici', null);
  await app.register(rateLimit, { max: sinir.genel, timeWindow: '1 minute' });
  await app.register(swagger, {
    openapi: {
      info: { title: 'GinaHotel API', version: '0.2.0', description: 'Owner dashboard platform API. Keys are stable and versioned (GET /v1/budget-keys). Log in with /v1/auth/login, then send Authorization: Bearer <token>.' },
      components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } },
    },
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });
  app.setErrorHandler((e, _req, reply) => {
    if (hataYakala(e, reply)) return;
    reply.send(e);
  });
  app.get('/health', async () => ({ ok: true }));
  await app.register(budgetRoutes); // giriş gerektirmez: saklama yok, yalnızca hesap
  if (opts.db) {
    await app.register(authRoutes(opts.db, sinir.giris));
    await app.register(storedBudgetRoutes(opts.db));
    await app.register(channelRoutes(opts.db)); // kendi kapsamında: ham gövde, imzayla doğrulanır
  }
  return app;
}
