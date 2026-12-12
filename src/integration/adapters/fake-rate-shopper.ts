/**
 * Stand-in rate shopper: deterministic prices from the competitor's name and the date, so tests and the demo can
 * exercise "scan now" end to end. Real provider later; same contract (K-49).
 */
import type { RateShopper } from '../contracts/rate-shopping.js';

const hash = (s: string) => { let h = 2166136261; for (const ch of s) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
export function fakeRateShopper(opts: { shift?: number } = {}): RateShopper {
  return {
    async shop(req) {
      const rates = req.competitors.flatMap((c) => Array.from({ length: req.days }, (_, i) => {
        const d = new Date(req.from + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + i);
        const day = d.toISOString().slice(0, 10), wd = d.getUTCDay();
        const base = 120 + (hash(c.name) % 60), noise = (hash(c.name + day) % 21) - 10;
        const price = Math.round((base + noise) * (wd === 5 || wd === 6 ? 1.15 : 1) * (1 + (opts.shift ?? 0)));
        return { competitor_id: c.id, day, price: hash(c.name + day + 'x') % 17 === 0 ? null : price, sold_out: hash(c.name + day + 'x') % 17 === 0, currency: req.currency, channel: 'fake' };
      }));
      return { rates, shopped_at: new Date().toISOString() };
    },
  };
}
