/**
 * Budget API v1 (public contract is English; internal modules keep Turkish names).
 *
 *   GET  /v1/budget-keys        → key registry (stable keys, versioned)
 *   POST /v1/budgets/calculate  → stateless calculation of an annual budget
 *
 * Persistence (create / version / approve budgets) comes next, once the database is in place.
 */
import type { FastifyInstance } from 'fastify';
import { ANAHTAR_SURUMU, TUM_ANAHTARLAR } from '../../moduller/butce/anahtarlar.js';
import { butceHesapla } from '../../moduller/butce/hesapla.js';
import { ButceGirdiHatasi, type ButceGirdisi, type Seri } from '../../moduller/butce/tipler.js';

const currency = { type: 'string', enum: ['EUR', 'TRY'] } as const;
const num = { type: 'number' } as const;
const series = {
  type: 'object',
  properties: { months: { type: 'array', items: { type: ['number', 'null'] }, minItems: 12, maxItems: 12 }, year: { type: ['number', 'null'] } },
} as const;

export const budgetInputSchema = {
  type: 'object',
  required: ['hotel', 'months'],
  properties: {
    hotel: {
      type: 'object',
      required: ['name', 'year', 'room_count', 'reporting_currency'],
      properties: {
        name: { type: 'string', minLength: 1 },
        year: { type: 'integer', minimum: 2000, maximum: 2100 },
        room_count: { type: 'integer', minimum: 1 },
        reporting_currency: currency,
        adr_currency: currency,
      },
    },
    months: {
      type: 'array', minItems: 12, maxItems: 12,
      description: 'January → December',
      items: {
        type: 'object',
        required: ['open_days'],
        properties: {
          open_days: { type: 'integer', minimum: 0, maximum: 31 },
          closed_room_nights: num,
          occupancy: { ...num, description: '72 or 0.72' },
          adr: { ...num, description: 'Excluding VAT and accommodation tax, in adr_currency' },
          other_revenue: num,
          fx_rate: { type: ['number', 'null'], description: '1 EUR = ? TRY' },
        },
      },
    },
    channels: {
      type: 'array',
      items: { type: 'object', required: ['name', 'share', 'commission'], properties: { name: { type: 'string' }, share: num, commission: num } },
    },
    expenses: {
      type: 'array',
      items: {
        type: 'object',
        required: ['category', 'monthly'],
        properties: {
          category: { type: 'string' },
          code: { type: 'string' },
          behavior: { type: 'string', enum: ['fixed', 'variable'], default: 'fixed', description: 'variable = cost per sold room night' },
          currency,
          monthly: { oneOf: [num, { type: 'array', items: num, minItems: 12, maxItems: 12 }] },
        },
      },
    },
  },
} as const;

export interface ApiInput {
  hotel: { name: string; year: number; room_count: number; reporting_currency: 'EUR' | 'TRY'; adr_currency?: 'EUR' | 'TRY' };
  months: Array<{ open_days: number; closed_room_nights?: number; occupancy?: number; adr?: number; other_revenue?: number; fx_rate?: number | null }>;
  channels?: Array<{ name: string; share: number; commission: number }>;
  expenses?: Array<{ category: string; code?: string; behavior?: 'fixed' | 'variable'; currency?: 'EUR' | 'TRY'; monthly: number | number[] }>;
}

export function toInternal(b: ApiInput): ButceGirdisi {
  return {
    otel: { ad: b.hotel.name, yil: b.hotel.year, oda_sayisi: b.hotel.room_count, raporlama_pb: b.hotel.reporting_currency, adr_pb: b.hotel.adr_currency },
    aylar: b.months.map((m) => ({
      acik_gun: m.open_days, kapali_oda_gecesi: m.closed_room_nights, doluluk: m.occupancy, adr: m.adr, diger_gelir: m.other_revenue, kur: m.fx_rate,
    })),
    kanallar: b.channels?.map((c) => ({ ad: c.name, pay: c.share, komisyon: c.commission })),
    giderler: b.expenses?.map((e) => ({
      kategori: e.category, kod: e.code, davranis: e.behavior === 'variable' ? 'degisken' : 'sabit', pb: e.currency, aylik: e.monthly,
    })),
  };
}

const toSeries = (s: Seri) => ({ months: s.aylar, year: s.yil });

/** Pure: same function runs in the server route and in the browser test console. */
export function calculateBudget(body: ApiInput) {
  const r = butceHesapla(toInternal(body));
  return {
    key_version: ANAHTAR_SURUMU,
    currency: r.raporlama_pb,
    lines: Object.fromEntries(Object.entries(r.satirlar).map(([k, s]) => [k, toSeries(s)])),
    expenses: r.giderler.map((g) => ({
      code: g.kod, category: g.kategori, behavior: g.davranis === 'sabit' ? 'fixed' : 'variable', category_candidate: g.kategori_adayi, amount: toSeries(g.tutar),
    })),
    warnings: r.uyarilar,
  };
}

export function budgetKeys() {
  return {
    version: ANAHTAR_SURUMU,
    keys: TUM_ANAHTARLAR.map((k) => ({
      key: k.anahtar,
      name_tr: k.ad,
      type: k.tur,
      unit: k.birim,
      aggregation: k.toplama === 'topla' ? { method: 'sum' } : { method: 'ratio', numerator: k.toplama.pay, denominator: k.toplama.payda },
      deprecated: k.kullanimdan_kalkti ?? false,
    })),
  };
}

export async function budgetRoutes(app: FastifyInstance) {
  app.get('/v1/budget-keys', {
    schema: { tags: ['budgets'], summary: 'Stable budget line and KPI keys' },
  }, async () => budgetKeys());

  app.post<{ Body: ApiInput }>('/v1/budgets/calculate', {
    schema: {
      tags: ['budgets'],
      summary: 'Calculate an annual budget (same rules as the budget Excel)',
      body: budgetInputSchema,
      response: {
        200: {
          type: 'object',
          properties: {
            key_version: { type: 'integer' },
            currency,
            lines: { type: 'object', additionalProperties: series },
            expenses: {
              type: 'array',
              items: { type: 'object', properties: { code: { type: 'string' }, category: { type: 'string' }, behavior: { type: 'string' }, category_candidate: { type: 'boolean' }, amount: series } },
            },
            warnings: { type: 'array', items: { type: 'string' } },
          },
        },
        422: { type: 'object', properties: { error: { type: 'string' }, message: { type: 'string' } } },
      },
    },
  }, async (req, reply) => {
    try {
      return calculateBudget(req.body);
    } catch (e) {
      if (e instanceof ButceGirdiHatasi) return reply.code(422).send({ error: 'invalid_budget_input', message: e.message });
      throw e;
    }
  });
}
