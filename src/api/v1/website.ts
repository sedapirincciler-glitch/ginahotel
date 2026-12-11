/** Hotel website and embedded booking engine (ADR-019): settings (staff), public site data, embed script. */
import type { FastifyInstance, FastifyReply } from 'fastify';
import { tx, type Db } from '../../db.js';
import { requireHotelPermission, requireSession, sessionUser } from '../guard.js';
import { getSettings, publicSite, saveSettings, WebsiteError } from '../../modules/website/website.js';

const uuid = { type: 'string', format: 'uuid' } as const;
const slug = { type: 'string', pattern: '^[a-z0-9]([a-z0-9-]{1,38}[a-z0-9])$' } as const;
const handle = (e: unknown, reply: FastifyReply) => {
  if (e instanceof WebsiteError) return reply.code(e.code === 'conflict' ? 409 : e.code === 'not_found' ? 404 : 422).send({ error: e.code === 'conflict' ? 'slug_taken' : e.code, message: e.message, params: e.params });
  throw e;
};

/** The script a hotel pastes into its own site: a "Book now" button that opens our engine in a frame (W-03, W-04) */
export function embedScript(origin: string) {
  return `/* GinaHotel booking engine · ${origin}/embed.js */
(function () {
  var s = document.currentScript; if (!s) return;
  var slug = s.getAttribute('data-hotel'); if (!slug || !/^[a-z0-9-]{3,40}$/.test(slug)) return;
  var label = s.getAttribute('data-label') || (document.documentElement.lang === 'en' ? 'Book now' : 'Rezervasyon yap');
  var color = s.getAttribute('data-color') || '#1f5eff';
  var b = document.createElement('button'); b.type = 'button'; b.textContent = label;
  b.style.cssText = 'font:600 16px system-ui,sans-serif;padding:12px 22px;border:0;border-radius:10px;background:' + color + ';color:#fff;cursor:pointer';
  b.onclick = function () {
    var o = document.createElement('div');
    o.style.cssText = 'position:fixed;inset:0;background:#0009;z-index:2147483646;display:flex;align-items:center;justify-content:center';
    var f = document.createElement('iframe'); f.src = '${origin}/book/' + slug + '?lang=' + (document.documentElement.lang || 'tr').slice(0, 2);
    f.title = label; f.style.cssText = 'width:min(560px,100vw);height:min(760px,100vh);border:0;border-radius:14px;background:#fff';
    var x = document.createElement('button'); x.type = 'button'; x.textContent = '×'; x.setAttribute('aria-label', 'Close');
    x.style.cssText = 'position:absolute;top:12px;right:16px;font:700 28px system-ui;color:#fff;background:none;border:0;cursor:pointer';
    x.onclick = function () { o.remove(); }; o.onclick = function (e) { if (e.target === o) o.remove(); };
    o.appendChild(f); o.appendChild(x); document.body.appendChild(o);
  };
  s.parentNode.insertBefore(b, s);
})();
`;
}

export function websiteRoutes(db: Db) {
  return async (app: FastifyInstance) => {
    await app.register(async (a) => {
      a.addHook('onRequest', requireSession(db));
      const tags = ['website'];
      const security = [{ bearer: [] }];
      const hp = { type: 'object', properties: { hotelId: uuid } };
      a.get<{ Params: { hotelId: string } }>('/v1/hotels/:hotelId/website', { schema: { tags, security, params: hp } }, (req) => {
        requireHotelPermission(req, req.params.hotelId, 'reservations.read');
        return tx(db, [req.params.hotelId], (c) => getSettings(c, req.params.hotelId));
      });
      a.put<{ Params: { hotelId: string }; Body: any }>('/v1/hotels/:hotelId/website', {
        schema: { tags, security, params: hp, body: { type: 'object', additionalProperties: false, properties: {
          slug, published: { type: 'boolean' }, theme: { enum: ['stone', 'sea', 'olive'] },
          headline: { type: 'object', additionalProperties: false, properties: { tr: { type: 'string', maxLength: 160 }, en: { type: 'string', maxLength: 160 } } },
          allowed_domains: { type: 'array', items: { type: 'string', maxLength: 120 }, maxItems: 10 } } } },
      }, async (req, reply) => {
        requireHotelPermission(req, req.params.hotelId, 'pms.setup');
        try { return await tx(db, [req.params.hotelId], (c) => saveSettings(c, req.params.hotelId, req.body as any, sessionUser(req).id)); } catch (e) { return handle(e, reply); }
      });
    });
    // public
    app.get<{ Params: { slug: string }; Querystring: { lang?: 'tr' | 'en' } }>('/v1/public/sites/:slug', {
      config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
      schema: { tags: ['website (public)'], summary: 'Public hotel information for the website and the booking engine', params: { type: 'object', properties: { slug } },
        querystring: { type: 'object', properties: { lang: { enum: ['tr', 'en'] } } } },
    }, async (req, reply) => {
      const s = await publicSite(db, req.params.slug, req.query.lang ?? 'tr');
      if (!s) return reply.code(404).send({ error: 'not_found', message: 'Not found', params: {} });
      reply.header('cache-control', 'public, max-age=60');
      return s;
    });
    app.get('/embed.js', async (req, reply) => {
      const origin = process.env.APP_URL ?? `${req.protocol}://${req.headers.host}`;
      reply.header('content-type', 'text/javascript; charset=utf-8').header('cache-control', 'public, max-age=300').header('access-control-allow-origin', '*');
      return embedScript(origin.replace(/\/$/, ''));
    });
  };
}
