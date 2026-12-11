/**
 * Saving, updating, approving and revising budgets (spec §A4.7 VER-01..04).
 *  - VER-01: one budget per hotel and year; one active version at a time.
 *  - VER-02: draft → approved; an approved budget is locked. Only the hotel owner approves (checked in the API: budget.approve).
 *  - VER-03: changing an approved budget opens a new version (number + 1) with a reason; the old one is archived, never deleted.
 */
import { dataRegion } from '../../config.js';
import { tx, type Db, type Tx } from '../../db.js';
import { calculateBudget, type ApiInput } from '../../api/v1/budgets.js';
import { ALL_KEYS } from './keys.js';

export class BudgetError extends Error {
  constructor(public code: 'not_found' | 'conflict' | 'locked', message: string) { super(message); }
}

export interface ValueSource { src: 'pms' | 'suggestion' | 'user' | 'excel'; by?: string; was?: number | string | null; was_src?: ValueSource['src'] }
/** sources (K-02) and assumptions are stored with the input; the calculation ignores them. */
export type BudgetBody = Omit<ApiInput, 'hotel'> & {
  adr_currency?: 'EUR' | 'TRY';
  sources?: Record<string, ValueSource>;
  assumptions?: { adr_change?: number; occupancy_change_pts?: number; profit_target?: number | null };
};

interface Hotel { id: string; name: string; room_count: number; reporting_currency: 'EUR' | 'TRY' }

async function getHotel(c: Tx, hotelId: string): Promise<Hotel> {
  const r = await c.query('select id, name, room_count, reporting_currency from hotel where id = $1', [hotelId]);
  if (!r.rowCount) throw new BudgetError('not_found', 'Hotel not found');
  return r.rows[0];
}

/** Hotel details always come from the hotel record; the request only gives months, channels and expenses. */
function compute(hotel: Hotel, year: number, body: BudgetBody) {
  const input: ApiInput = {
    hotel: { name: hotel.name, year, room_count: hotel.room_count, reporting_currency: hotel.reporting_currency, adr_currency: body.adr_currency ?? hotel.reporting_currency },
    months: body.months, channels: body.channels, expenses: body.expenses,
  };
  const result = calculateBudget(input); // a business-rule error throws BudgetInputError
  return { input: { ...input, sources: body.sources ?? {}, assumptions: body.assumptions ?? {} } as ApiInput, result };
}

const KEY = new Map(ALL_KEYS.map((k) => [k.key, k]));

/** "Aktarım" format: R01..R03 and expense lines, one row per month. */
async function writeLines(c: Tx, versionId: string, hotelId: string, input: ApiInput, result: ReturnType<typeof calculateBudget>) {
  await c.query('delete from budget_line where version_id = $1', [versionId]);
  const rows: unknown[][] = [];
  for (const code of ['R01', 'R02', 'R03']) {
    const k = KEY.get(code)!;
    result.lines[code].months.forEach((amount, i) => {
      const m = input.months[i];
      const occupancy = code === 'R01' && m.occupancy != null ? (m.occupancy > 1 ? m.occupancy / 100 : m.occupancy) : null;
      rows.push([versionId, hotelId, i + 1, code, k.nameTr, k.type, amount, result.currency, occupancy, code === 'R01' ? m.adr ?? null : null]);
    });
  }
  for (const e of result.expenses) {
    e.amount.months.forEach((amount, i) => rows.push([versionId, hotelId, i + 1, e.code, e.category, 'expense', amount, result.currency, null, null]));
  }
  for (const row of rows) {
    // Two expense lines with the same code (e.g. two "Diğer") are added together.
    await c.query(
      `insert into budget_line (version_id, hotel_id, month, line_code, line_name, line_type, amount, currency, target_occupancy, target_adr)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       on conflict (version_id, line_code, month) do update set amount = budget_line.amount + excluded.amount`, row);
  }
}

/** Creates a hotel. Runs as the system (before anyone is a member of it). */
export async function createHotel(db: Db, h: { name: string; room_count: number; reporting_currency: 'EUR' | 'TRY' }) {
  // R-02: a hotel is created in the region of the deployment that serves it (ADR-010)
  const r = await db.query('insert into hotel (name, room_count, reporting_currency, data_region) values ($1,$2,$3,$4) returning id',
    [h.name, h.room_count, h.reporting_currency, dataRegion()]);
  return r.rows[0].id as string;
}

export interface Actor { name: string; userId?: string }

export async function createBudget(db: Db, hotelId: string, year: number, body: BudgetBody, by?: Actor) {
  return tx(db, [hotelId], async (c) => {
    const hotel = await getHotel(c, hotelId);
    const existing = await c.query('select id from budget where hotel_id = $1 and year = $2', [hotelId, year]);
    if (existing.rowCount) throw new BudgetError('conflict', `This hotel already has a ${year} budget (VER-01). Update the draft or open a revision.`);
    const { input, result } = compute(hotel, year, body);
    const b = await c.query('insert into budget (hotel_id, year) values ($1,$2) returning id', [hotelId, year]);
    const budgetId = b.rows[0].id;
    const v = await c.query(
      `insert into budget_version (budget_id, hotel_id, number, status, key_version, reporting_currency, input, result, warnings, created_by_name, created_by_user_id)
       values ($1,$2,1,'draft',$3,$4,$5,$6,$7,$8,$9) returning id`,
      [budgetId, hotelId, result.key_version, result.currency, input, result, JSON.stringify(result.warnings), by?.name ?? null, by?.userId ?? null]);
    await writeLines(c, v.rows[0].id, hotelId, input, result);
    return budgetId as string;
  });
}

async function activeVersion(c: Tx, budgetId: string) {
  const r = await c.query(
    `select v.*, b.year from budget_version v join budget b on b.id = v.budget_id
     where v.budget_id = $1 and v.status in ('draft','approved') for update of v`, [budgetId]);
  if (!r.rowCount) throw new BudgetError('not_found', 'Budget not found');
  return r.rows[0];
}

/** The budget's hotel. The API looks this up first, checks the session's membership (ADR-006), then opens the RLS transaction. */
export async function budgetHotel(db: Db, budgetId: string): Promise<string> {
  const r = await db.query('select hotel_id from budget where id = $1', [budgetId]).catch(() => ({ rowCount: 0, rows: [] as any[] }));
  if (!r.rowCount) throw new BudgetError('not_found', 'Budget not found');
  return r.rows[0].hotel_id;
}

export async function updateDraft(db: Db, budgetId: string, body: BudgetBody) {
  const hotelId = await budgetHotel(db, budgetId);
  return tx(db, [hotelId], async (c) => {
    const v = await activeVersion(c, budgetId);
    if (v.status !== 'draft') throw new BudgetError('locked', 'The budget is approved and locked (VER-02). Open a revision with a reason to change it (VER-03).');
    const { input, result } = compute(await getHotel(c, hotelId), v.year, body);
    await c.query(
      `update budget_version set input=$2, result=$3, warnings=$4, key_version=$5, reporting_currency=$6, updated_at=now() where id=$1`,
      [v.id, input, result, JSON.stringify(result.warnings), result.key_version, result.currency]);
    await writeLines(c, v.id, hotelId, input, result);
  });
}

export async function approve(db: Db, budgetId: string, by: Actor) {
  const hotelId = await budgetHotel(db, budgetId);
  return tx(db, [hotelId], async (c) => {
    const v = await activeVersion(c, budgetId);
    if (v.status === 'approved') throw new BudgetError('conflict', 'The budget is already approved');
    await c.query("update budget_version set status='approved', approved_by_name=$2, approved_by_user_id=$3, approved_at=now(), updated_at=now() where id=$1",
      [v.id, by.name, by.userId ?? null]);
  });
}

export async function openRevision(db: Db, budgetId: string, r: { reason: string; requested_by: string }, body?: BudgetBody, by?: Actor) {
  const hotelId = await budgetHotel(db, budgetId);
  return tx(db, [hotelId], async (c) => {
    const v = await activeVersion(c, budgetId);
    if (v.status !== 'approved') throw new BudgetError('conflict', 'A revision is only opened on an approved budget; update the draft directly.');
    const old = v.input as ApiInput & Pick<BudgetBody, 'sources' | 'assumptions'>;
    const newBody: BudgetBody = body ?? { months: old.months, channels: old.channels, expenses: old.expenses, adr_currency: old.hotel.adr_currency, sources: old.sources, assumptions: old.assumptions };
    const { input, result } = compute(await getHotel(c, hotelId), v.year, newBody);
    await c.query("update budget_version set status='archived', updated_at=now() where id=$1", [v.id]);
    const n = await c.query(
      `insert into budget_version (budget_id, hotel_id, number, status, key_version, reporting_currency, input, result, warnings, created_by_name, revision_reason, revision_requested_by, created_by_user_id)
       values ($1,$2,$3,'draft',$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`,
      [budgetId, hotelId, v.number + 1, result.key_version, result.currency, input, result, JSON.stringify(result.warnings), by?.name ?? null, r.reason, r.requested_by, by?.userId ?? null]);
    await writeLines(c, n.rows[0].id, hotelId, input, result);
    return v.number + 1;
  });
}

export async function getBudget(db: Db, budgetId: string) {
  const hotelId = await budgetHotel(db, budgetId);
  return tx(db, [hotelId], async (c) => {
    const r = await c.query(
      `select b.id, b.hotel_id, b.year, v.number, v.status, v.key_version, v.reporting_currency, v.input, v.result,
              v.approved_by_name, v.approved_at, v.revision_reason, v.revision_requested_by
       from budget b join budget_version v on v.budget_id = b.id where b.id = $1 order by v.number`, [budgetId]);
    const active = r.rows.find((x) => x.status !== 'archived');
    return {
      id: budgetId, hotel_id: hotelId, year: active.year,
      active_version: {
        number: active.number, status: active.status, key_version: active.key_version, currency: active.reporting_currency,
        approved_by: active.approved_by_name, approved_at: active.approved_at, input: active.input, result: active.result,
      },
      versions: r.rows.map((x) => ({ number: x.number, status: x.status, approved_by: x.approved_by_name, approved_at: x.approved_at, revision_reason: x.revision_reason, revision_requested_by: x.revision_requested_by })),
    };
  });
}

/** Same long format as the Excel "Aktarım" sheet. */
export async function budgetLines(db: Db, budgetId: string) {
  const hotelId = await budgetHotel(db, budgetId);
  return tx(db, [hotelId], async (c) => (await c.query(
    `select l.month, l.line_code as code, l.line_name as name, l.line_type as type, l.amount, l.currency,
            l.target_occupancy, l.target_adr
     from budget_line l join budget_version v on v.id = l.version_id
     where v.budget_id = $1 and v.status in ('draft','approved') order by l.line_code, l.month`, [budgetId])).rows);
}

/** The hotel's budgets with their active version (for the performance screen). */
export async function listBudgets(db: Db, hotelId: string) {
  return tx(db, [hotelId], async (c) => (await c.query(
    `select b.id, b.year, v.number as version, v.status from budget b join budget_version v on v.budget_id = b.id and v.status in ('draft','approved')
     where b.hotel_id = $1 order by b.year desc`, [hotelId])).rows);
}
