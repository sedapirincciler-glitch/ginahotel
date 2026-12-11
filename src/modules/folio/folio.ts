/**
 * Folio = the guest account of a reservation (ADR-008).
 *  F-01 One folio per reservation, in the reservation currency.
 *  F-02 Lines are never changed or deleted. A correction is a reversing line (amount negated), and a line can be reversed once.
 *  F-03 Amounts are signed by their effect on the balance: charges and refunds +, payments −. Balance = sum of lines.
 *  F-04 A closed folio takes no new lines. It closes only at a zero balance.
 *  F-05 A line with an idempotency key is written once (POS receipt, payment webhook, retried request).
 * All functions run inside a hotel transaction (tx), so RLS applies.
 */
import { Decimal } from 'decimal.js';
import type { Tx } from '../../db.js';

export class FolioError extends Error {
  constructor(public code: 'not_found' | 'folio_closed' | 'balance_not_zero' | 'already_reversed' | 'invalid_amount', message: string) { super(message); }
}

export type PaymentMethod = 'online' | 'pos' | 'cash' | 'bank_transfer' | 'ota_collected' | 'ota_virtual_card';

export interface LineInput {
  hotelId: string;
  folioId: string;
  kind: 'charge' | 'payment' | 'refund';
  description: string;
  /** Positive amount as entered; the sign is applied by kind (F-03) */
  amount: string;
  currency: string;
  netAmount?: string | null;
  vatRate?: number | null;
  accommodationTaxRate?: number | null;
  serviceDate?: string;
  method?: PaymentMethod;
  paymentId?: string;
  idempotencyKey?: string;
  userId?: string;
}

export async function ensureFolio(c: Tx, hotelId: string, reservationId: string): Promise<string> {
  const existing = await c.query('select id from folio where reservation_id = $1', [reservationId]);
  if (existing.rowCount) return existing.rows[0].id;
  const r = await c.query(
    `insert into folio (hotel_id, reservation_id, currency) select hotel_id, id, currency from reservation where id = $1 and hotel_id = $2
     on conflict (reservation_id) do update set reservation_id = excluded.reservation_id returning id`, [reservationId, hotelId]);
  if (!r.rowCount) throw new FolioError('not_found', 'Reservation not found');
  return r.rows[0].id;
}

async function openFolio(c: Tx, folioId: string) {
  const f = (await c.query('select id, status, currency from folio where id = $1 for update', [folioId])).rows[0];
  if (!f) throw new FolioError('not_found', 'Folio not found');
  if (f.status !== 'open') throw new FolioError('folio_closed', 'The folio is closed');
  return f;
}

export async function postLine(c: Tx, l: LineInput): Promise<number> {
  const amount = new Decimal(l.amount);
  if (!amount.isFinite() || amount.lte(0) || amount.decimalPlaces() > 2) throw new FolioError('invalid_amount', 'Amount must be positive with at most 2 decimals');
  const f = await openFolio(c, l.folioId);
  if (f.currency !== l.currency) throw new FolioError('invalid_amount', `The folio currency is ${f.currency}`);
  if (l.idempotencyKey) {
    const dup = await c.query('select id from folio_line where hotel_id = $1 and idempotency_key = $2', [l.hotelId, l.idempotencyKey]);
    if (dup.rowCount) return Number(dup.rows[0].id);
  }
  const signed = l.kind === 'payment' ? amount.neg() : amount;
  const r = await c.query(
    `insert into folio_line (hotel_id, folio_id, kind, description, amount, currency, net_amount, vat_rate, accommodation_tax_rate, service_date, method, payment_id, idempotency_key, posted_by_user_id)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) returning id`,
    [l.hotelId, l.folioId, l.kind, l.description, signed.toFixed(2), l.currency, l.netAmount ?? null, l.vatRate ?? null, l.accommodationTaxRate ?? null,
      l.serviceDate ?? null, l.kind === 'payment' ? l.method ?? null : null, l.paymentId ?? null, l.idempotencyKey ?? null, l.userId ?? null]);
  return Number(r.rows[0].id);
}

/** F-02: a reversing line; the original stays */
export async function reverseLine(c: Tx, hotelId: string, folioId: string, lineId: number, reason: string, userId?: string): Promise<number> {
  await openFolio(c, folioId);
  const o = (await c.query('select * from folio_line where id = $1 and folio_id = $2', [lineId, folioId])).rows[0];
  if (!o) throw new FolioError('not_found', 'Line not found');
  if (o.reverses_line_id) throw new FolioError('already_reversed', 'A reversal cannot be reversed');
  try {
    const r = await c.query(
      `insert into folio_line (hotel_id, folio_id, kind, description, amount, currency, net_amount, vat_rate, accommodation_tax_rate, service_date, method, payment_id, reverses_line_id, posted_by_user_id)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) returning id`,
      [hotelId, folioId, o.kind, `Reversal: ${o.description} (${reason})`, new Decimal(o.amount).neg().toFixed(2), o.currency,
        o.net_amount == null ? null : new Decimal(o.net_amount).neg().toFixed(2), o.vat_rate, o.accommodation_tax_rate, o.service_date, o.method, o.payment_id, lineId, userId ?? null]);
    return Number(r.rows[0].id);
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new FolioError('already_reversed', 'This line has already been reversed');
    throw e;
  }
}

export async function folioSummary(c: Tx, folioId: string) {
  const f = (await c.query('select id, reservation_id, status, currency, closed_at from folio where id = $1', [folioId])).rows[0];
  if (!f) throw new FolioError('not_found', 'Folio not found');
  const lines = (await c.query(
    `select id, kind, description, amount, currency, net_amount, vat_rate, accommodation_tax_rate, service_date::text, method, payment_id, reverses_line_id,
            (select r.id from folio_line r where r.reverses_line_id = l.id) as reversed_by, posted_at
     from folio_line l where folio_id = $1 order by id`, [folioId])).rows;
  const sum = (k?: string) => lines.filter((l) => !k || l.kind === k).reduce((s, l) => s.add(l.amount), new Decimal(0));
  return {
    id: f.id, reservation_id: f.reservation_id, status: f.status as 'open' | 'closed', currency: f.currency, closed_at: f.closed_at,
    charges: sum('charge').toFixed(2), payments: sum('payment').neg().toFixed(2), refunds: sum('refund').toFixed(2), balance: sum().toFixed(2),
    lines: lines.map((l) => ({ ...l, id: Number(l.id), reverses_line_id: l.reverses_line_id == null ? null : Number(l.reverses_line_id), reversed_by: l.reversed_by == null ? null : Number(l.reversed_by) })),
  };
}

/** F-04 */
export async function closeFolio(c: Tx, folioId: string, userId?: string) {
  await openFolio(c, folioId);
  const s = await folioSummary(c, folioId);
  if (!new Decimal(s.balance).isZero()) throw new FolioError('balance_not_zero', `The balance is ${s.balance} ${s.currency}; it must be 0 to close`);
  await c.query(`update folio set status = 'closed', closed_at = now(), closed_by_user_id = $2 where id = $1`, [folioId, userId ?? null]);
}
