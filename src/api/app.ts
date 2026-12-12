import Fastify from 'fastify';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { budgetRoutes } from './v1/budgets.js';
import { storedBudgetRoutes } from './v1/stored-budgets.js';
import { channelRoutes } from './v1/channels.js';
import { authRoutes } from './v1/auth.js';
import { bookingRoutes } from './v1/booking.js';
import { emailConfig, setEmailOn, type EmailConfig } from '../modules/notify/email.js';
import { checkinRoutes } from './v1/checkin.js';
import { moduleRoutes } from './v1/modules.js';
import { taskRoutes } from './v1/tasks.js';
import { propertyRoutes } from './v1/property.js';
import { onboardingRoutes } from './v1/onboarding.js';
import { websiteRoutes } from './v1/website.js';
import { financeRoutes } from './v1/finance.js';
import { revenueRoutes } from './v1/revenue.js';
import { chatRoutes } from './v1/chat.js';
import { reviewRoutes } from './v1/reviews.js';
import { frameAncestors } from '../modules/website/website.js';
import { moduleGate } from '../modules/platform/modules.js';
import { performanceRoutes } from './v1/performance.js';
import { pmsRoutes } from './v1/pms.js';
import { paymentWebhookRoutes } from './v1/payment-webhooks.js';
import { handleKnownError } from './guard.js';
import type { Db } from '../db.js';

export interface AppOptions {
  /** Outgoing email (ADR-012). Default: from the environment (EMAIL_PROVIDER, EMAIL_FROM, APP_URL); null = off */
  email?: EmailConfig | null;
  logger?: boolean;
  db?: Db;
  /** Requests per minute per IP. login: login, 2FA and invitation endpoints */
  rateLimit?: { general: number; login: number; booking?: number };
  /** Behind a reverse proxy (hosting), to see the real client IP */
  trustProxy?: boolean;
  /** Built front end (web/dist-app) served at /; app. and api. point to the same service. Missing folder → API only */
  webDir?: string;
}

/** The front end may load only its own files and Google Fonts; no other site, no framing (clickjacking) */
const APP_CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' https://fonts.googleapis.com", "font-src https://fonts.gstatic.com",
  "img-src 'self' data:", "connect-src 'self'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'self'",
].join('; ');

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
  app.addHook('onSend', async (req, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains');
    const book = /^\/book\/([a-z0-9-]{3,40})(\?|$)/.exec(req.url);
    if (book && opts.db && String(reply.getHeader('content-type') ?? '').startsWith('text/html')) {
      // W-04: the booking page may be framed only by the hotel's own sites
      reply.header('content-security-policy', APP_CSP.replace("frame-ancestors 'none'", `frame-ancestors ${await frameAncestors(opts.db, book[1])}`));
    } else if (!req.url.startsWith('/docs')) {
      reply.header('x-frame-options', 'DENY');
      if (String(reply.getHeader('content-type') ?? '').startsWith('text/html')) reply.header('content-security-policy', APP_CSP);
    }
  });
  // Health check for the hosting platform: the process is up and the database answers
  app.get('/health', async (_req, reply) => {
    if (!opts.db) return { ok: true };
    try { await opts.db.query('select 1'); return { ok: true }; } catch { return reply.code(503).send({ ok: false }); }
  });
  await app.register(budgetRoutes); // no login: nothing is stored, calculation only
  if (opts.db) {
    const db = opts.db;
    // M-04: a request that belongs to a module the hotel has not turned on is refused (after login, before the route)
    app.addHook('preHandler', async (req, reply) => {
      const pattern = req.routeOptions?.url;
      if (!pattern) return;
      const u = req.user;
      const gate = await moduleGate(db, pattern, (req.params ?? {}) as Record<string, string>, u ? (h) => u.memberships.has(h) : undefined);
      if (gate) return reply.code(gate.status).send(gate.body);
    });
    await app.register(moduleRoutes(opts.db));
    const emailCfg = opts.email === undefined ? emailConfig() : opts.email;
    setEmailOn(emailCfg); // E-05
    await app.register(authRoutes(opts.db, limit.login, emailCfg));
    await app.register(storedBudgetRoutes(opts.db));
    await app.register(channelRoutes(opts.db)); // own scope: raw body, verified by signature
    await app.register(paymentWebhookRoutes(opts.db)); // own scope: raw body, verified by signature
    await app.register(bookingRoutes(opts.db, limit.booking ?? 30));
    await app.register(pmsRoutes(opts.db));
    await app.register(performanceRoutes(opts.db));
    await app.register(checkinRoutes(opts.db));
    await app.register(taskRoutes(opts.db));
    await app.register(propertyRoutes(opts.db));
    await app.register(onboardingRoutes(opts.db));
    await app.register(websiteRoutes(opts.db));
    await app.register(financeRoutes(opts.db));
    await app.register(revenueRoutes(opts.db));
    await app.register(chatRoutes(opts.db));
    await app.register(reviewRoutes(opts.db));
  }
  const webDir = opts.webDir && resolve(opts.webDir);
  if (webDir && existsSync(resolve(webDir, 'index.html'))) {
    await app.register(fastifyStatic, { root: webDir, prefix: '/', index: ['index.html'], cacheControl: true, maxAge: '1h' });
    // Single-page app: any other GET that is not an API path gets the app; API paths keep their JSON 404
    app.setNotFoundHandler((req, reply) => {
      if (req.method === 'GET' && !/^\/(v1|docs|health)(\/|$)/.test(req.url)) return reply.header('cache-control', 'no-cache').sendFile('index.html');
      return reply.code(404).send({ error: 'not_found', message: `${req.method} ${req.url.split('?')[0]}` });
    });
  }
  return app;
}
