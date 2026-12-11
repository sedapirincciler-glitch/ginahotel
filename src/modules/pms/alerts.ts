/** Alerts for the hotel's screens (rule codes are translation keys, reason holds the parameters; ADR-007) */
import type { Tx } from '../../db.js';
import { PmsError } from './setup.js';

export async function listAlerts(c: Tx, hotelId: string, status: 'open' | 'closed' | 'all' = 'open') {
  return (await c.query(
    `select id, rule_code, priority, status, message, reason, dedupe_key, created_at from alert
     where hotel_id = $1 and ($2 = 'all' or status = $2)
     order by case priority when 'high' then 0 when 'medium' then 1 else 2 end, created_at desc limit 200`, [hotelId, status])).rows
    .map((a) => ({ ...a, id: Number(a.id) }));
}

export async function closeAlert(c: Tx, hotelId: string, id: number) {
  const r = await c.query(`update alert set status = 'closed' where id = $1 and hotel_id = $2 and status = 'open'`, [id, hotelId]);
  if (!r.rowCount) throw new PmsError('not_found', 'Open alert not found');
}
