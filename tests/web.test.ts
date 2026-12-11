/** The API serves the built front end at / (one service for app. and api.), with security headers and a health check. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../src/db.js';
import { buildApp } from '../src/api/app.js';
import { tempDb } from './helpers.js';

let app: FastifyInstance, db: Db, close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await tempDb('web'));
  const dir = mkdtempSync(join(tmpdir(), 'web-'));
  writeFileSync(join(dir, 'index.html'), '<!DOCTYPE html><title>GinaHotel PMS</title><div id="root"></div>');
  writeFileSync(join(dir, 'app.js'), 'console.log(1)');
  app = await buildApp({ db, webDir: dir, rateLimit: { general: 1000, login: 1000 } });
});
afterAll(async () => { await app?.close(); await close?.(); });

describe('front end and health', () => {
  it('serves the app with a strict content security policy and no framing', async () => {
    const r = await app.inject({ method: 'GET', url: '/' });
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('GinaHotel PMS');
    expect(r.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(r.headers['content-security-policy']).toContain("connect-src 'self'");
    expect(r.headers['x-frame-options']).toBe('DENY');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect((await app.inject({ method: 'GET', url: '/app.js' })).statusCode).toBe(200);
  });

  it('other page addresses get the app; unknown API paths stay JSON 404', async () => {
    const page = await app.inject({ method: 'GET', url: '/reservations' });
    expect(page.statusCode).toBe(200);
    expect(page.headers['content-type']).toContain('text/html');
    const api = await app.inject({ method: 'GET', url: '/v1/nothing-here' });
    expect(api.statusCode).toBe(404);
    expect(api.json()).toMatchObject({ error: 'not_found' });
  });

  it('health check answers when the database answers', async () => {
    expect((await app.inject({ method: 'GET', url: '/health' })).json()).toEqual({ ok: true });
  });
});
