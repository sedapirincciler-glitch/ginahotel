/**
 * Hotel website and embedded booking engine (ADR-019). Rules:
 *  W-01 Every hotel has a web address (slug), made from its name and unique; the hotel can change it.
 *  W-02 The hotel website shows only public information from "Tesisim" (never the Wi-Fi password or the house manual)
 *       and only when the hotel has the website module on and has published it.
 *  W-03 The booking engine works on the website and embedded in the hotel's own site when the Distribution module is on.
 *       Prices are always computed on the server (booking engine rules).
 *  W-04 Only the domains the hotel lists may show the engine inside their pages (browser frame rule); the list holds
 *       https origins only.
 *  W-05 "From" prices are the lowest price of the next 60 days among sellable plans; shown as indication only.
 */
import { tx, type Db, type Tx } from '../../db.js';
import { guestInfo } from '../property/property.js';

export class WebsiteError extends Error {
  constructor(public code: 'invalid_request' | 'conflict' | 'not_found', message: string, public params: Record<string, unknown> = {}) { super(message); }
}

const TR: Record<string, string> = { ç: 'c', ğ: 'g', ı: 'i', ö: 'o', ş: 's', ü: 'u', â: 'a', î: 'i', û: 'u' };
export const slugify = (name: string) => name.toLowerCase().replace(/[çğıöşüâîû]/g, (ch) => TR[ch] ?? ch).normalize('NFD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'otel';

/** W-01 */
export async function getSettings(c: Tx, hotelId: string) {
  let w = (await c.query('select slug, published, theme, headline, allowed_domains, updated_at from website where hotel_id = $1', [hotelId])).rows[0];
  if (!w) {
    const name = (await c.query('select name from hotel where id = $1', [hotelId])).rows[0].name as string;
    const base = slugify(name).padEnd(3, '0');
    for (let i = 0; !w && i < 50; i++) {
      const slug = i === 0 ? base : `${base.slice(0, 36)}-${i + 1}`;
      if ((await c.query('select website_slug_taken($1) t', [slug])).rows[0].t) continue;
      w = (await c.query(`insert into website (hotel_id, slug) values ($1, $2) returning slug, published, theme, headline, allowed_domains, updated_at`, [hotelId, slug])).rows[0];
    }
  }
  const mods = (await c.query(`select module from hotel_module where hotel_id = $1 and module in ('website', 'distribution')`, [hotelId])).rows.map((r) => r.module);
  return { ...w, site_module: mods.includes('website'), booking_module: mods.includes('distribution') };
}

export async function saveSettings(c: Tx, hotelId: string, b: { slug?: string; published?: boolean; theme?: string; headline?: { tr?: string; en?: string }; allowed_domains?: string[] }, userId: string) {
  await getSettings(c, hotelId);
  if (b.allowed_domains) {
    const bad = b.allowed_domains.filter((d) => !/^https:\/\/[a-z0-9.-]+\.[a-z]{2,}(:\d{2,5})?$/i.test(d));
    if (bad.length) throw new WebsiteError('invalid_request', 'Give each site as https://domain (no path)', { bad });
    b.allowed_domains = [...new Set(b.allowed_domains.map((d) => d.toLowerCase()))];
  }
  const sets: string[] = [], vals: unknown[] = [hotelId];
  for (const k of ['slug', 'published', 'theme', 'headline', 'allowed_domains'] as const) if (k in b) { vals.push((b as any)[k]); sets.push(`${k} = $${vals.length}`); }
  vals.push(userId); sets.push(`updated_by = $${vals.length}`, 'updated_at = now()');
  if (b.slug && (await c.query('select website_slug_taken($1) and not exists (select 1 from website where hotel_id = $2 and slug = $1) t', [b.slug, hotelId])).rows[0].t)
    throw new WebsiteError('conflict', 'This address is taken');
  await c.query(`update website set ${sets.join(', ')} where hotel_id = $1`, vals);
  return getSettings(c, hotelId);
}

/** W-02, W-03, W-05: what anyone may see (runs without a hotel context: owner role, explicit columns only) */
export async function publicSite(db: Db, slug: string, locale: 'tr' | 'en') {
  const w = (await db.query(`select w.hotel_id, w.slug, w.published, w.theme, w.headline, w.allowed_domains, h.name, h.reporting_currency,
      exists (select 1 from hotel_module m where m.hotel_id = h.id and m.module = 'website') site_module,
      exists (select 1 from hotel_module m where m.hotel_id = h.id and m.module = 'distribution') booking_module
    from website w join hotel h on h.id = w.hotel_id where w.slug = $1`, [slug])).rows[0];
  if (!w) return null;
  const site = w.published && w.site_module, booking = w.booking_module;
  if (!site && !booking) return null;
  return tx(db, [w.hotel_id], async (c) => {
    const p = (await c.query('select description from property_profile where hotel_id = $1', [w.hotel_id])).rows[0];
    const pick = (l: any) => (l ? (locale === 'en' ? l.en || l.tr : l.tr || l.en) || null : null);
    const info = await guestInfo(c, w.hotel_id, locale, false); // W-02: never the stay-only fields
    const rooms = (await c.query(`select rt.id, rt.name, rt.adult_capacity, rt.child_capacity, rt.size_m2, rt.beds, rt.view, rt.amenities, rt.description,
        (select min(dr.price) from rate_plan rp join daily_rate dr on dr.rate_plan_id = rp.id where rp.room_type_id = rt.id and rp.active
           and dr.day between current_date and current_date + 60 and dr.price is not null and not coalesce(dr.stop_sell, false)) from_price,
        (select rp.currency from rate_plan rp where rp.room_type_id = rt.id and rp.active order by rp.code limit 1) currency
      from room_type rt where rt.hotel_id = $1 and rt.active order by rt.code`, [w.hotel_id])).rows;
    return {
      hotel_id: w.hotel_id, slug: w.slug, name: w.name, theme: w.theme, headline: pick(w.headline), description: pick(p?.description),
      site_enabled: site, booking_enabled: booking, info,
      room_types: rooms.map((r) => ({ ...r, description: pick(r.description), from_price: r.from_price == null ? null : String(r.from_price) })),
    };
  });
}

/** W-04: the frame rule for the embedded engine of this hotel */
export async function frameAncestors(db: Db, slug: string) {
  const w = (await db.query('select allowed_domains from website where slug = $1', [slug])).rows[0];
  return ["'self'", ...((w?.allowed_domains as string[]) ?? [])].join(' ');
}
