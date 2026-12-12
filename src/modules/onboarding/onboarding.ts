/**
 * Onboarding (ADR-017). Rules:
 *  O-01 The GinaHotel team opens the hotel account and invites the owner (K-20). The owner goes through the wizard;
 *       it can be left at any step and resumed (the state is saved).
 *  O-02 First question: a new hotel (not open yet) or an operating one. The rest of the wizard follows from it.
 *  O-03 Modules are suggested from the answers (suggestModules); the owner turns them on or off before applying.
 *  O-04 Room types and prices can be read from the hotel's own document by AI (K-22). The AI only proposes; nothing is
 *       created until the owner approves the rows, and only the approved rows are created.
 *  O-05 Consulting (K-21): a "call me" request is stored and opens an alert for the GinaHotel team.
 *  O-06 The checklist shows what is done; it never blocks. The wizard ends when the owner says so.
 */
import type { Db, Tx } from '../../db.js';
import { setModule, CATALOG, type ModuleKey } from '../platform/modules.js';
import * as setup from '../pms/setup.js';
import type { DocumentExtractor } from '../../integration/contracts/document-ai.js';
import { getProfile } from '../property/property.js';
import { queueConsultingEmail } from '../notify/guest-mail.js';

export interface Answers {
  has_pms?: 'none' | 'other' | 'paper';
  reception?: 'yes' | 'no' | 'partly';
  uses_otas?: boolean;
  wants_website?: boolean;
  rooms_count?: number;
  opening_date?: string;
}

export class OnboardingError extends Error {
  constructor(public code: 'invalid_request' | 'conflict', message: string, public params: Record<string, unknown> = {}) { super(message); }
}

/** O-03 */
export function suggestModules(stage: 'new' | 'operating' | null, a: Answers) {
  const on = new Set<ModuleKey>(['budget']);
  const later: ModuleKey[] = ['revenue'];
  const notes: string[] = [];
  const ownPms = a.has_pms !== 'other';
  if (ownPms) {
    on.add('pms'); on.add('tasks');
    if (a.uses_otas !== false || stage === 'new') on.add('distribution');
    if (a.reception === 'no' || a.reception === 'partly') on.add('self_checkin');
  } else notes.push('external_pms');
  if (a.wants_website) on.add('website');
  if (stage === 'new') notes.push('consulting_new');
  later.push('guest_chat', 'reviews');
  return { on: CATALOG.map((m) => m.key).filter((k) => on.has(k)), later, notes };
}

export async function getState(c: Tx, hotelId: string) {
  await c.query('insert into onboarding (hotel_id) values ($1) on conflict do nothing', [hotelId]);
  const s = (await c.query('select stage, answers, step, completed_at, updated_at from onboarding where hotel_id = $1', [hotelId])).rows[0];
  const modules = (await c.query('select module from hotel_module where hotel_id = $1', [hotelId])).rows.map((r) => r.module as string);
  const counts = (await c.query(`select (select count(*)::int from room_type where hotel_id = $1 and active) types, (select count(*)::int from room where hotel_id = $1 and active) rooms,
      (select count(*)::int from rate_plan where hotel_id = $1) plans, (select count(*)::int from membership where hotel_id = $1) members,
      (select count(*)::int from budget where hotel_id = $1) budgets, (select count(*)::int from consulting_request where hotel_id = $1) requests,
      (select room_count from hotel where id = $1) room_count, (select name from hotel where id = $1) hotel_name`, [hotelId])).rows[0];
  const property = await getProfile(c, hotelId);
  // O-06
  const checklist = [
    { key: 'modules', done: modules.length > 0 },
    { key: 'rooms', done: counts.types > 0 && counts.rooms > 0 },
    ...(modules.includes('pms') ? [{ key: 'prices', done: counts.plans > 0 }] : []),
    { key: 'property', done: property.score >= 70, value: property.score },
    { key: 'team', done: counts.members > 1 },
    ...(modules.includes('budget') ? [{ key: 'budget', done: counts.budgets > 0 }] : []),
  ];
  return { ...s, hotel_name: counts.hotel_name, room_count: counts.room_count, modules, counts, checklist, suggestion: suggestModules(s.stage, s.answers) };
}

export async function saveState(c: Tx, hotelId: string, b: { stage?: 'new' | 'operating'; answers?: Answers; step?: string }, userId: string) {
  await c.query('insert into onboarding (hotel_id) values ($1) on conflict do nothing', [hotelId]);
  await c.query(`update onboarding set stage = coalesce($2, stage), answers = case when $3::jsonb is null then answers else answers || $3::jsonb end,
    step = coalesce($4, step), updated_at = now(), updated_by = $5 where hotel_id = $1`, [hotelId, b.stage ?? null, b.answers ? JSON.stringify(b.answers) : null, b.step ?? null, userId]);
  return getState(c, hotelId);
}

/** O-03: turn on the chosen available modules and off the others, in dependency order */
export async function applyModules(db: Db, hotelId: string, wanted: string[], userId: string) {
  const avail = CATALOG.filter((m) => m.status === 'available');
  const want = new Set(wanted);
  for (const m of avail) for (const r of m.requires) if (want.has(m.key) && !want.has(r)) want.add(r); // a module brings what it needs
  const depth = (k: ModuleKey): number => Math.max(0, ...CATALOG.find((m) => m.key === k)!.requires.map((r) => depth(r) + 1));
  const order = [...avail].sort((a, b) => depth(a.key) - depth(b.key));
  for (const m of order) if (want.has(m.key)) await setModule(db, hotelId, m.key, true, userId);
  for (const m of [...order].reverse()) if (!want.has(m.key)) await setModule(db, hotelId, m.key, false, userId);
  return [...want];
}

/** O-04: AI proposes, nothing saved */
export async function extract(extractor: DocumentExtractor, text: string, locale: 'tr' | 'en') {
  if (text.trim().length < 5) throw new OnboardingError('invalid_request', 'The text is too short');
  return extractor.extractRoomsAndPrices({ text: text.slice(0, 20000), locale });
}

/** O-04: create the approved rows: room type, rooms, a flexible rate plan with the price for the next 180 days */
export interface ImportRow { name: string; code: string; rooms: number; adults?: number; children?: number; price?: string; currency?: 'EUR' | 'TRY' }
export async function importRooms(c: Tx, hotelId: string, rows: ImportRow[]) {
  const created: { code: string; rooms: string[] }[] = [];
  const today = (await c.query(`select (now() at time zone time_zone)::date::text d from hotel where id = $1`, [hotelId])).rows[0].d as string;
  const until = new Date(today + 'T00:00:00Z'); until.setUTCDate(until.getUTCDate() + 180);
  const taken = new Set((await c.query('select number from room where hotel_id = $1', [hotelId])).rows.map((r) => r.number));
  let floor = Math.max(0, ...[...taken].map((n) => Math.floor(Number(n) / 100)).filter((x) => Number.isFinite(x)));
  for (const r of rows) {
    const code = String(r.code).toUpperCase();
    if (!/^[A-Z0-9]{2,8}$/.test(code)) throw new OnboardingError('invalid_request', `Room type code "${r.code}" must be 2–8 letters or digits`, { code: r.code });
    const typeId = await setup.createRoomType(c, hotelId, { code, name: r.name, adultCapacity: r.adults ?? 2, childCapacity: r.children ?? 0 });
    floor++;
    const numbers: string[] = [];
    for (let i = 1; numbers.length < r.rooms; i++) {
      const no = String(floor * 100 + i);
      if (taken.has(no)) continue;
      await setup.createRoom(c, hotelId, { roomTypeId: typeId, number: no }); taken.add(no); numbers.push(no);
    }
    if (r.price) {
      const plan = await setup.createRatePlan(c, hotelId, { roomTypeId: typeId, code: `${code}-BAR`, name: 'Esnek / Flexible', currency: r.currency ?? 'EUR', refundable: true, prepaymentRatio: 0.3 });
      await setup.setRates(c, hotelId, plan, { from: today, to: until.toISOString().slice(0, 10), price: String(r.price) });
    }
    created.push({ code, rooms: numbers });
  }
  await c.query('update hotel set room_count = (select count(*) from room where hotel_id = $1 and active) where id = $1', [hotelId]);
  return created;
}

/** O-05 */
export async function requestConsulting(c: Tx, hotelId: string, r: { topic: string; message?: string; phone?: string; preferred_time?: string }, userId: string) {
  const id = (await c.query(`insert into consulting_request (hotel_id, topic, message, phone, preferred_time, created_by) values ($1,$2,$3,$4,$5,$6) returning id`,
    [hotelId, r.topic, r.message ?? null, r.phone ?? null, r.preferred_time ?? null, userId])).rows[0].id;
  await c.query(`insert into alert (hotel_id, rule_code, priority, dedupe_key, message, reason) values ($1,'CNS-REQUEST','medium',$2,$3,$4)`,
    [hotelId, `consulting:${id}`, 'A consulting request was sent to the GinaHotel team; they will call you.', JSON.stringify({ requestId: id, topic: r.topic })]);
  await queueConsultingEmail(c, hotelId, id);
  return id as string;
}

export async function complete(c: Tx, hotelId: string, userId: string) {
  await c.query(`update onboarding set completed_at = coalesce(completed_at, now()), step = 'done', updated_by = $2 where hotel_id = $1`, [hotelId, userId]);
  return getState(c, hotelId);
}

