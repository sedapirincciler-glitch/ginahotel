/**
 * Budget API v1.
 *
 *   GET  /v1/budget-keys        → key registry (stable keys, versioned)
 *   POST /v1/budgets/calculate  → stateless calculation of an annual budget (no login: nothing is stored)
 */
import type { FastifyInstance } from 'fastify';
import { ALL_KEYS, KEY_VERSION } from '../../modules/budget/keys.js';
import { calculate } from '../../modules/budget/calculate.js';
import { BudgetInputError, type BudgetInput, type Series } from '../../modules/budget/types.js';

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

export type ApiInput = BudgetInput;

/** Pure: the same function runs in the server route and in the browser test console. */
export function calculateBudget(body: ApiInput) {
  const r = calculate(body);
  return {
    key_version: KEY_VERSION,
    currency: r.currency,
    lines: r.lines as Record<string, Series>,
    expenses: r.expenses.map((e) => ({ code: e.code, category: e.category, behavior: e.behavior, category_candidate: e.categoryCandidate, amount: e.amount })),
    warnings: r.warnings,
  };
}

export function budgetKeys() {
  return {
    version: KEY_VERSION,
    keys: ALL_KEYS.map((k) => ({
      key: k.key,
      name_tr: k.nameTr,
      type: k.type,
      unit: k.unit,
      aggregation: k.aggregation === 'sum' ? { method: 'sum' } : { method: 'ratio', numerator: k.aggregation.numerator, denominator: k.aggregation.denominator },
      deprecated: k.deprecated ?? false,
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
      if (e instanceof BudgetInputError) return reply.code(422).send({ error: 'invalid_budget_input', message: e.message });
      throw e;
    }
  });
}
