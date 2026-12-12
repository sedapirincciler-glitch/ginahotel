/**
 * Modules (ADR-014): a hotel picks the modules it uses and builds its own app.
 *  M-01 The catalog below is the only list of modules. Core (rooms, prices, alerts, team, modules) is always on.
 *  M-02 A hotel's modules are rows in hotel_module. A new hotel starts with every available module on; onboarding
 *       turns off what the hotel does not take (K-32, to be confirmed).
 *  M-03 A module can be turned on only when the modules it needs are on, and off only when no module that needs it is on.
 *  M-04 The API refuses a request that belongs to a module the hotel has not turned on: 403 module_disabled for members,
 *       404 for public links (booking engine, guest check-in), so a link does not tell which modules a hotel uses.
 *  M-05 Background work (door codes) runs only for hotels with the module on.
 *  M-06 Owners and consultants turn modules on and off; every change records who and when (module_event).
 */
import { createHash } from 'node:crypto';
import { tx, type Db, type Tx } from '../../db.js';

export type ModuleKey = 'budget' | 'revenue' | 'pms' | 'distribution' | 'self_checkin' | 'tasks' | 'website' | 'guest_chat' | 'voice' | 'reviews';

export interface ModuleInfo {
  key: ModuleKey;
  /** available = can be turned on now; soon = on the roadmap, shown but not switchable */
  status: 'available' | 'soon';
  requires: ModuleKey[];
}

export const CATALOG: ModuleInfo[] = [
  { key: 'budget', status: 'available', requires: [] },
  { key: 'revenue', status: 'available', requires: ['budget', 'pms'] },
  { key: 'pms', status: 'available', requires: [] },
  { key: 'distribution', status: 'available', requires: ['pms'] },
  { key: 'self_checkin', status: 'available', requires: ['pms'] },
  { key: 'tasks', status: 'available', requires: ['pms'] },
  { key: 'website', status: 'available', requires: [] },
  { key: 'guest_chat', status: 'available', requires: ['self_checkin'] },
  { key: 'voice', status: 'soon', requires: [] },
  { key: 'reviews', status: 'available', requires: [] },
];
const byKey = new Map(CATALOG.map((m) => [m.key, m]));
export const isModuleKey = (k: string): k is ModuleKey => byKey.has(k as ModuleKey);

export class ModuleError extends Error {
  constructor(public code: 'unknown_module' | 'not_available' | 'requires' | 'required_by', message: string, public params: Record<string, unknown> = {}) { super(message); }
}

export async function enabledModules(c: Tx | Db, hotelId: string): Promise<Set<ModuleKey>> {
  const rows = (await c.query('select module from hotel_module where hotel_id = $1', [hotelId])).rows;
  return new Set(rows.map((r) => r.module as ModuleKey).filter(isModuleKey));
}

export async function listModules(c: Tx, hotelId: string) {
  const rows = new Map((await c.query('select module, enabled_at from hotel_module where hotel_id = $1', [hotelId])).rows.map((r) => [r.module, r.enabled_at]));
  return CATALOG.map((m) => ({ key: m.key, status: m.status, requires: m.requires,
    required_by: CATALOG.filter((x) => x.requires.includes(m.key)).map((x) => x.key),
    enabled: rows.has(m.key), enabled_at: rows.get(m.key) ?? null }));
}

/** M-03 */
export async function setModule(db: Db, hotelId: string, key: string, enabled: boolean, userId: string | null) {
  if (!isModuleKey(key)) throw new ModuleError('unknown_module', `Unknown module ${key}`);
  const info = byKey.get(key)!;
  return tx(db, [hotelId], async (c) => {
    await c.query('select id from hotel where id = $1 for update', [hotelId]); // one change at a time per hotel
    const on = await enabledModules(c, hotelId);
    if (enabled) {
      if (info.status !== 'available') throw new ModuleError('not_available', 'This module is not available yet', { module: key });
      const missing = info.requires.filter((r) => !on.has(r));
      if (missing.length) throw new ModuleError('requires', 'Turn on the modules this one needs first', { module: key, missing });
      if (!on.has(key)) {
        await c.query('insert into hotel_module (hotel_id, module, enabled_by) values ($1,$2,$3)', [hotelId, key, userId]);
        await c.query('insert into module_event (hotel_id, module, enabled, user_id) values ($1,$2,true,$3)', [hotelId, key, userId]);
      }
    } else {
      const dependents = CATALOG.filter((m) => m.requires.includes(key) && on.has(m.key)).map((m) => m.key);
      if (dependents.length) throw new ModuleError('required_by', 'Turn off the modules that need this one first', { module: key, dependents });
      if (on.has(key)) {
        await c.query('delete from hotel_module where hotel_id = $1 and module = $2', [hotelId, key]);
        await c.query('insert into module_event (hotel_id, module, enabled, user_id) values ($1,$2,false,$3)', [hotelId, key, userId]);
      }
    }
    return listModules(c, hotelId);
  });
}

// ---------------------------------------------------------------- which request belongs to which module (M-04)
/** Route pattern → module. Routes not listed are core. One list for the API and the browser demo. */
const ROUTE_MODULE: [RegExp, ModuleKey][] = [
  [/^\/v1\/hotels\/:hotelId\/(budgets|budget-suggestion)$/, 'budget'],
  [/^\/v1\/budgets\/:id(\/.*)?$/, 'budget'],
  [/^\/v1\/hotels\/:hotelId\/(performance|pnl|actuals)(\/.*)?$/, 'budget'],
  [/^\/v1\/hotels\/:hotelId\/(revenue|competitors|competitor-rates)(\/.*)?$/, 'revenue'],
  [/^\/v1\/hotels\/:hotelId\/rate-plans\/:id\/bounds$/, 'revenue'],
  [/^\/v1\/hotels\/:hotelId\/(calendar|room-closures)(\/.*)?$/, 'pms'],
  [/^\/v1\/hotels\/:hotelId\/reservations\/:id\/checkin-link$/, 'self_checkin'],
  [/^\/v1\/hotels\/:hotelId\/reservations(\/.*)?$/, 'pms'],
  [/^\/v1\/hotels\/:hotelId\/checkins(\/.*)?$/, 'self_checkin'],
  [/^\/v1\/checkin\/:token\/requests$/, 'tasks'],
  [/^\/v1\/checkin\/:token\/chat$/, 'guest_chat'],
  [/^\/v1\/hotels\/:hotelId\/reviews(\/.*)?$/, 'reviews'],
  [/^\/v1\/hotels\/:hotelId\/(conversations|chat-settings)(\/.*)?$/, 'guest_chat'],
  [/^\/v1\/checkin\/:token(\/.*)?$/, 'self_checkin'],
  [/^\/v1\/booking\//, 'distribution'],
  [/^\/v1\/hotels\/:hotelId\/(tasks|task-measures|task-people|room-board|housekeeping)(\/.*)?$/, 'tasks'],
];
export function moduleForRoute(pattern: string): ModuleKey | null {
  for (const [re, m] of ROUTE_MODULE) if (re.test(pattern)) return m;
  return null;
}

/** The hotel a request is about, from its path parameters (owner role: runs before the hotel is known) */
export async function hotelForRequest(db: Db, pattern: string, params: Record<string, string>): Promise<string | null> {
  if (params.hotelId) return params.hotelId;
  const uuid = /^[0-9a-f-]{36}$/i;
  if (pattern.startsWith('/v1/budgets/:id') && uuid.test(params.id ?? '')) return (await db.query('select hotel_id from budget where id = $1', [params.id])).rows[0]?.hotel_id ?? null;
  if (pattern.startsWith('/v1/booking/reservations/:id') && uuid.test(params.id ?? '')) return (await db.query('select hotel_id from reservation where id = $1', [params.id])).rows[0]?.hotel_id ?? null;
  if (pattern.startsWith('/v1/checkin/:token') && params.token) {
    const hash = createHash('sha256').update(params.token).digest('hex');
    return (await db.query('select hotel_id from checkin where token_hash = $1', [hash])).rows[0]?.hotel_id ?? null;
  }
  return null;
}

/** null = allowed; otherwise the reply. `member`: undefined for public routes, else whether the user belongs to the hotel. */
export async function moduleGate(db: Db, pattern: string, params: Record<string, string>, member: ((hotelId: string) => boolean) | undefined) {
  const mod = moduleForRoute(pattern);
  if (!mod) return null;
  const hotelId = await hotelForRequest(db, pattern, params);
  if (!hotelId || !/^[0-9a-f-]{36}$/i.test(hotelId)) return null; // the route answers not found itself
  if (member && !member(hotelId)) return null; // not a member: the route answers 404, nothing leaks
  const on = (await db.query('select 1 from hotel_module where hotel_id = $1 and module = $2', [hotelId, mod])).rowCount;
  if (on) return null;
  return member
    ? { status: 403, body: { error: 'module_disabled', message: 'This module is not turned on for this hotel', params: { module: mod } } }
    : { status: 404, body: { error: 'not_found', message: 'Not found', params: {} } };
}
