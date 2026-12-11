/** Budget input (the public API shape) and calculation result. */

export type Currency = 'EUR' | 'TRY';

export interface BudgetInput {
  hotel: { name: string; year: number; room_count: number; reporting_currency: Currency; adr_currency?: Currency };
  /** Exactly 12 items, January → December */
  months: Array<{
    open_days: number;
    closed_room_nights?: number;
    /** 72 or 0.72 */
    occupancy?: number;
    adr?: number;
    other_revenue?: number;
    /** 1 EUR = ? TRY */
    fx_rate?: number | null;
  }>;
  channels?: Array<{ name: string; share: number; commission: number }>;
  expenses?: Array<{ category: string; code?: string; behavior?: 'fixed' | 'variable'; currency?: Currency; monthly: number | number[] }>;
}

/** 12 months + year. An undefined ratio (denominator 0) is null; shown as "–". */
export interface Series {
  months: (number | null)[];
  year: number | null;
}

export interface ExpenseResult {
  code: string;
  category: string;
  behavior: 'fixed' | 'variable';
  categoryCandidate: boolean;
  amount: Series;
}

export interface BudgetResult {
  currency: Currency;
  /** Key → series. Keys live in `keys.ts`. */
  lines: Record<string, Series>;
  expenses: ExpenseResult[];
  warnings: string[];
}

/** A business-rule violation in the input (HTTP 422) */
export class BudgetInputError extends Error {}
