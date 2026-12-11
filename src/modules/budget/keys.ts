/**
 * Budget line and KPI keys — SINGLE SOURCE.
 *
 * Rules:
 *  - Once published, a key's NAME and MEANING never change and it is never deleted. Mark it `deprecated` instead.
 *  - Adding a key increments KEY_VERSION.
 *  - Codes R01..R03 and G01..G12 are already used in the budget Excel "Aktarım" sheet; do not touch them.
 *  - The budget skill's Excel generator uses this list too (exported as keys.json).
 *
 * `nameTr` is the Turkish label shown to users (and the standard expense category name used in the Excel).
 * Source: references/is-kurallari.md (ginahotel-butce skill), Is_Analisti_Faz1_Spec.md §A2, §A4.
 */

export const KEY_VERSION = 1;

export type KeyType = 'capacity' | 'kpi' | 'revenue' | 'revenue_deduction' | 'expense' | 'result';
export type Unit = 'days' | 'room_nights' | 'ratio' | 'money';

export interface KeyDefinition {
  key: string;
  nameTr: string;
  type: KeyType;
  unit: Unit;
  /** How the year (and week/month totals) is computed: 'sum', or a ratio of two keys */
  aggregation: 'sum' | { numerator: string; denominator: string };
  rule?: string;
  deprecated?: boolean;
}

export const CAPACITY_KPI_RESULT: KeyDefinition[] = [
  { key: 'CAP_OPEN_DAYS', nameTr: 'Açık gün', type: 'capacity', unit: 'days', aggregation: 'sum' },
  { key: 'CAP_CLOSED_RN', nameTr: 'Planlı kapalı/bakım oda gecesi', type: 'capacity', unit: 'room_nights', aggregation: 'sum' },
  { key: 'CAP_AVAILABLE_RN', nameTr: 'Satışa açık oda gecesi', type: 'capacity', unit: 'room_nights', aggregation: 'sum', rule: 'rooms × open days − closed room nights' },
  { key: 'CAP_SOLD_RN', nameTr: 'Satılan oda gecesi', type: 'capacity', unit: 'room_nights', aggregation: 'sum', rule: 'ROUND(available RN × occupancy)' },
  { key: 'KPI_OCCUPANCY', nameTr: 'Doluluk', type: 'kpi', unit: 'ratio', aggregation: { numerator: 'CAP_SOLD_RN', denominator: 'CAP_AVAILABLE_RN' }, rule: 'KPI-01' },
  { key: 'KPI_ADR', nameTr: 'ADR', type: 'kpi', unit: 'money', aggregation: { numerator: 'R01', denominator: 'CAP_SOLD_RN' }, rule: 'KPI-02, tax excluded' },
  { key: 'KPI_REVPAR', nameTr: 'RevPAR', type: 'kpi', unit: 'money', aggregation: { numerator: 'R01', denominator: 'CAP_AVAILABLE_RN' }, rule: 'KPI-03' },
  { key: 'RES_NET_ROOM_REVENUE', nameTr: 'Net oda geliri', type: 'result', unit: 'money', aggregation: 'sum', rule: 'KPI-05: R01 + R02 (R02 is negative)' },
  { key: 'RES_TOTAL_REVENUE', nameTr: 'Toplam gelir', type: 'result', unit: 'money', aggregation: 'sum' },
  { key: 'RES_TOTAL_EXPENSES', nameTr: 'Toplam gider', type: 'result', unit: 'money', aggregation: 'sum' },
  { key: 'RES_GROSS_PROFIT', nameTr: 'Brüt kâr', type: 'result', unit: 'money', aggregation: 'sum' },
  { key: 'RES_PROFIT_MARGIN', nameTr: 'Kâr marjı', type: 'result', unit: 'ratio', aggregation: { numerator: 'RES_GROSS_PROFIT', denominator: 'RES_TOTAL_REVENUE' } },
];

export const REVENUE_LINES: KeyDefinition[] = [
  { key: 'R01', nameTr: 'Oda geliri (brüt)', type: 'revenue', unit: 'money', aggregation: 'sum', rule: 'ADR × sold RN; tax excluded' },
  { key: 'R02', nameTr: 'OTA komisyonu', type: 'revenue_deduction', unit: 'money', aggregation: 'sum', rule: 'Deducted from revenue, not an expense (negative)' },
  { key: 'R03', nameTr: 'Diğer gelir', type: 'revenue', unit: 'money', aggregation: 'sum' },
];

/** Spec §A4.4 proposal (S-07: to be confirmed by Cenk). No food & beverage category. */
export const EXPENSE_CATEGORIES: KeyDefinition[] = [
  ['G01', 'Housekeeping personeli'],
  ['G02', 'Temizlik malzemesi ve çamaşır'],
  ['G03', 'Enerji ve su'],
  ['G04', 'Kira / bina'],
  ['G05', 'Bakım ve onarım'],
  ['G06', 'Self-servis giriş ve check-in hizmetleri'],
  ['G07', 'Yazılım ve abonelikler'],
  ['G08', 'Pazarlama'],
  ['G09', 'Sigorta'],
  ['G10', 'Muhasebe ve danışmanlık'],
  ['G11', 'Vergi ve harçlar'],
  ['G12', 'Diğer'],
].map(([key, nameTr]) => ({ key, nameTr, type: 'expense' as const, unit: 'money' as const, aggregation: 'sum' as const }));

export const ALL_KEYS: KeyDefinition[] = [...CAPACITY_KPI_RESULT, ...REVENUE_LINES, ...EXPENSE_CATEGORIES];

const CODE_BY_NAME = new Map(EXPENSE_CATEGORIES.map((k) => [k.nameTr, k.key]));

/** Code for a standard category name; undefined if it is not standard (category candidate). */
export function expenseCode(categoryName: string): string | undefined {
  return CODE_BY_NAME.get(categoryName);
}
