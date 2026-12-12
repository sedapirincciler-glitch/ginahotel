/**
 * Tasks and housekeeping (ADR-015). Rules:
 *  T-01 Check-out makes the room dirty and opens a check-out cleaning task for that day. It is high priority and due at
 *       the hotel's check-in time (Tesisim, default 14:00) when a guest arrives in that room the same day; otherwise 18:00.
 *  T-02 Stay-over cleaning: if the hotel sets "every N days", an in-house room gets a task on every Nth night,
 *       not on the arrival day, not on the departure day, and not while the room is marked do-not-disturb.
 *  T-03 Automatic tasks are made once per room, kind and day (running the job again changes nothing).
 *  T-04 Starting a cleaning task makes the room "cleaning"; finishing it makes the room "clean"; finishing an
 *       inspection makes it "inspected". A room can also be set by hand; every change is logged.
 *  T-05 A guest request (from the guest's link) opens a high-priority task due within the hotel's request time
 *       (default 60 minutes). Overdue guest requests and maintenance tasks open an alert (TSK-OVERDUE).
 *  T-06 Door code and room readiness (K-26, proposal): when the hotel requires it, the code is not sent for a room
 *       that is not clean or inspected; an alert says so and the code goes once the room is clean.
 *  T-07 Measures: rooms ready by the check-in time for arrivals, average cleaning minutes, tasks per person, open and overdue
 *       maintenance, average minutes to close maintenance and guest requests, repeated issues (same room, 2+ in 30 days).
 */
import { tx, type Db, type Tx } from '../../db.js';

export type TaskKind = 'checkout_clean' | 'stayover_clean' | 'touch_up' | 'inspection' | 'maintenance' | 'guest_request' | 'other';
export type HkStatus = 'dirty' | 'cleaning' | 'clean' | 'inspected';
const CLEANING: TaskKind[] = ['checkout_clean', 'stayover_clean', 'touch_up'];

export class TaskError extends Error {
  constructor(public code: 'not_found' | 'invalid_state' | 'invalid_request', message: string, public params: Record<string, unknown> = {}) { super(message); }
}

export async function tasksOn(c: Tx, hotelId: string) {
  return !!(await c.query(`select 1 from hotel_module where hotel_id = $1 and module = 'tasks'`, [hotelId])).rowCount;
}
async function today(c: Tx, hotelId: string): Promise<{ date: string; tz: string }> {
  const r = (await c.query(`select (now() at time zone time_zone)::date::text d, time_zone tz from hotel where id = $1`, [hotelId])).rows[0];
  return { date: r.d, tz: r.tz };
}
async function log(c: Tx, hotelId: string, taskId: string, kind: string, userId: string | null, data: Record<string, unknown> = {}) {
  await c.query('insert into task_event (hotel_id, task_id, kind, user_id, data) values ($1,$2,$3,$4,$5)', [hotelId, taskId, kind, userId, data]);
}
async function setRoom(c: Tx, roomId: string, status: HkStatus) {
  await c.query('update room set hk_status = $2, hk_updated_at = now() where id = $1', [roomId, status]);
}

/** T-01: called inside the check-out transaction */
export async function onCheckout(c: Tx, hotelId: string, reservationId: string) {
  if (!(await tasksOn(c, hotelId))) return;
  const { date, tz } = await today(c, hotelId);
  const cin = (await c.query(`select coalesce(to_char(check_in_from, 'HH24:MI'), '14:00') t from hotel h left join property_profile p on p.hotel_id = h.id where h.id = $1`, [hotelId])).rows[0].t as string;
  const rooms = (await c.query(`select rr.room_id, ro.number from reservation_room rr join room ro on ro.id = rr.room_id where rr.reservation_id = $1`, [reservationId])).rows;
  for (const r of rooms) {
    await setRoom(c, r.room_id, 'dirty');
    const arriving = (await c.query(`select 1 from reservation_room rr join reservation x on x.id = rr.reservation_id
      where rr.room_id = $1 and x.check_in = $2::date and x.status = 'confirmed' and x.id <> $3`, [r.room_id, date, reservationId])).rowCount;
    const t = (await c.query(`insert into task (hotel_id, room_id, reservation_id, kind, title, priority, source, for_date, due_at)
      values ($1,$2,$3,'checkout_clean',$4,$5,'auto',$6::date, ($6::date + $7::time) at time zone $8)
      on conflict do nothing returning id`,
      [hotelId, r.room_id, reservationId, `Room ${r.number}`, arriving ? 'high' : 'normal', date, arriving ? cin : '18:00', tz])).rows[0];
    if (t) await log(c, hotelId, t.id, 'created', null, { rule: 'T-01', arriving: !!arriving });
  }
}

/** T-02, T-03: the day's automatic tasks (safe to run again) */
export async function generateDaily(c: Tx, hotelId: string, date?: string) {
  if (!(await tasksOn(c, hotelId))) return 0;
  const h = (await c.query('select hk_stayover_days n, time_zone tz from hotel where id = $1', [hotelId])).rows[0];
  if (!h.n) return 0;
  const day = date ?? (await today(c, hotelId)).date;
  const rows = (await c.query(`select rr.room_id, ro.number, x.id res from reservation x join reservation_room rr on rr.reservation_id = x.id join room ro on ro.id = rr.room_id
    where x.hotel_id = $1 and x.status = 'confirmed' and x.checked_in_at is not null and x.checked_out_at is null
      and x.check_in < $2::date and x.check_out > $2::date and (($2::date - x.check_in) % $3) = 0 and not ro.dnd`, [hotelId, day, h.n])).rows;
  let n = 0;
  for (const r of rows) {
    const t = (await c.query(`insert into task (hotel_id, room_id, reservation_id, kind, title, source, for_date, due_at)
      values ($1,$2,$3,'stayover_clean',$4,'auto',$5::date, ($5::date + time '16:00') at time zone $6) on conflict do nothing returning id`,
      [hotelId, r.room_id, r.res, `Room ${r.number}`, day, h.tz])).rows[0];
    if (t) { n++; await log(c, hotelId, t.id, 'created', null, { rule: 'T-02' }); }
  }
  return n;
}

export interface NewTask { kind: TaskKind; title: string; note?: string; room_id?: string | null; priority?: 'normal' | 'high' | 'urgent'; assigned_to?: string | null; due_at?: string | null }
export async function createTask(c: Tx, hotelId: string, t: NewTask, userId: string | null, source: 'staff' | 'guest' = 'staff', reservationId?: string) {
  if (t.assigned_to && !(await c.query('select 1 from membership where user_id = $1 and hotel_id = $2', [t.assigned_to, hotelId])).rowCount)
    throw new TaskError('invalid_request', "The person is not in this hotel's team");
  if (t.room_id && !(await c.query('select 1 from room where id = $1 and hotel_id = $2', [t.room_id, hotelId])).rowCount) throw new TaskError('not_found', 'Room not found');
  const { date } = await today(c, hotelId);
  const id = (await c.query(`insert into task (hotel_id, room_id, reservation_id, kind, title, note, priority, source, assigned_to, for_date, due_at, created_by)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::date,$11,$12) returning id`,
    [hotelId, t.room_id ?? null, reservationId ?? null, t.kind, t.title, t.note ?? null, t.priority ?? 'normal', source, t.assigned_to ?? null, date, t.due_at ?? null, userId])).rows[0].id;
  await log(c, hotelId, id, 'created', userId, { source });
  return id as string;
}

/** T-05 */
export async function guestRequest(c: Tx, hotelId: string, reservationId: string, text: string, category: 'request' | 'issue') {
  const room = (await c.query('select rr.room_id, ro.number from reservation_room rr left join room ro on ro.id = rr.room_id where rr.reservation_id = $1 order by rr.id limit 1', [reservationId])).rows[0];
  const mins = (await c.query('select hk_request_minutes m from hotel where id = $1', [hotelId])).rows[0].m;
  const title = `${category === 'issue' ? 'Guest issue' : 'Guest request'}${room?.number ? ` · Room ${room.number}` : ''}`;
  return createTask(c, hotelId, { kind: category === 'issue' ? 'maintenance' : 'guest_request', title, note: text, room_id: room?.room_id ?? null, priority: 'high',
    due_at: new Date(Date.now() + mins * 60000).toISOString() }, null, 'guest', reservationId);
}

/** T-04: start, done, reopen, cancel, assign. Returns the room that became ready (for the door code, T-06). */
export async function actOnTask(c: Tx, hotelId: string, id: string, action: 'start' | 'done' | 'reopen' | 'cancel' | 'assign', userId: string, assignTo?: string | null) {
  const t = (await c.query('select * from task where id = $1 and hotel_id = $2 for update', [id, hotelId])).rows[0];
  if (!t) throw new TaskError('not_found', 'Task not found');
  const bad = () => new TaskError('invalid_state', `The task is ${t.status}`, { status: t.status });
  let ready: string | null = null;
  if (action === 'assign') {
    if (assignTo && !(await c.query('select 1 from membership where user_id = $1 and hotel_id = $2', [assignTo, hotelId])).rowCount) throw new TaskError('invalid_request', "The person is not in this hotel's team");
    await c.query('update task set assigned_to = $2 where id = $1', [id, assignTo ?? null]);
  } else if (action === 'start') {
    if (t.status !== 'open') throw bad();
    await c.query(`update task set status = 'in_progress', started_at = now(), assigned_to = coalesce(assigned_to, $2) where id = $1`, [id, userId]);
    if (t.room_id && CLEANING.includes(t.kind)) await setRoom(c, t.room_id, 'cleaning');
  } else if (action === 'done') {
    if (t.status !== 'open' && t.status !== 'in_progress') throw bad();
    await c.query(`update task set status = 'done', done_at = now(), done_by = $2, started_at = coalesce(started_at, now()), assigned_to = coalesce(assigned_to, $2) where id = $1`, [id, userId]);
    if (t.room_id && CLEANING.includes(t.kind)) { await setRoom(c, t.room_id, 'clean'); ready = t.room_id; }
    if (t.room_id && t.kind === 'inspection') { await setRoom(c, t.room_id, 'inspected'); ready = t.room_id; }
    await c.query(`update alert set status = 'closed' where hotel_id = $1 and dedupe_key = $2 and status = 'open'`, [hotelId, `task_overdue:${id}`]);
  } else if (action === 'reopen') {
    if (t.status !== 'done' && t.status !== 'cancelled') throw bad();
    await c.query(`update task set status = 'open', done_at = null, done_by = null where id = $1`, [id]);
  } else if (action === 'cancel') {
    if (t.status === 'done' || t.status === 'cancelled') throw bad();
    await c.query(`update task set status = 'cancelled' where id = $1`, [id]);
  }
  await log(c, hotelId, id, action, userId, assignTo !== undefined ? { assigned_to: assignTo } : {});
  return { ready };
}

/** T-04: set by hand (e.g. after a check without a task) */
export async function setRoomStatus(c: Tx, hotelId: string, roomId: string, s: { hk_status?: HkStatus; dnd?: boolean }, userId: string) {
  const r = (await c.query('select id, hk_status from room where id = $1 and hotel_id = $2 for update', [roomId, hotelId])).rows[0];
  if (!r) throw new TaskError('not_found', 'Room not found');
  if (s.hk_status) await setRoom(c, roomId, s.hk_status);
  if (s.dnd !== undefined) await c.query('update room set dnd = $2 where id = $1', [roomId, s.dnd]);
  await c.query('insert into room_status_event (hotel_id, room_id, from_status, to_status, dnd, user_id) values ($1,$2,$3,$4,$5,$6)',
    [hotelId, roomId, r.hk_status, s.hk_status ?? null, s.dnd ?? null, userId]);
  return { ready: s.hk_status === 'clean' || s.hk_status === 'inspected' ? roomId : null };
}

const TASK_COLS = `t.id, t.room_id, ro.number room, t.kind, t.title, t.note, t.priority, t.status, t.source, t.assigned_to, u.name assignee,
  t.for_date::text, t.due_at, t.created_at, t.started_at, t.done_at, t.reservation_id, (t.due_at < now() and t.status in ('open','in_progress')) overdue`;

export async function listTasks(c: Tx, hotelId: string, f: { status?: 'active' | 'done' | 'all'; assignee?: string; roomId?: string; date?: string }) {
  const where = ['t.hotel_id = $1'], p: unknown[] = [hotelId];
  if (f.status === 'active' || !f.status) where.push(`t.status in ('open','in_progress')`);
  if (f.status === 'done') { where.push(`t.status = 'done'`); if (f.date) { p.push(f.date); where.push(`t.done_at::date = $${p.length}::date`); } }
  if (f.assignee) { p.push(f.assignee); where.push(`t.assigned_to = $${p.length}`); }
  if (f.roomId) { p.push(f.roomId); where.push(`t.room_id = $${p.length}`); }
  return (await c.query(`select ${TASK_COLS} from task t left join room ro on ro.id = t.room_id left join app_user u on u.id = t.assigned_to
    where ${where.join(' and ')} order by case t.priority when 'urgent' then 0 when 'high' then 1 else 2 end, t.due_at nulls last, t.created_at limit 300`, p)).rows;
}

export async function taskDetail(c: Tx, hotelId: string, id: string) {
  const t = (await c.query(`select ${TASK_COLS} from task t left join room ro on ro.id = t.room_id left join app_user u on u.id = t.assigned_to where t.id = $1 and t.hotel_id = $2`, [id, hotelId])).rows[0];
  if (!t) throw new TaskError('not_found', 'Task not found');
  const events = (await c.query(`select e.kind, e.at, e.data, u.name who from task_event e left join app_user u on u.id = e.user_id where e.task_id = $1 order by e.at desc, e.id desc`, [id])).rows;
  return { ...t, events };
}

/** The room board: what is going on in every room today */
export async function roomBoard(c: Tx, hotelId: string, date: string) {
  const rooms = (await c.query(`select ro.id, ro.number, rt.code type, rt.name type_name, ro.hk_status, ro.dnd, ro.hk_updated_at,
      (select json_build_object('id', x.id, 'guest', x.guest_name, 'check_out', x.check_out::text) from reservation_room rr join reservation x on x.id = rr.reservation_id
        where rr.room_id = ro.id and x.status = 'confirmed' and x.check_in < $2::date and x.check_out > $2::date limit 1) staying,
      (select json_build_object('id', x.id, 'guest', x.guest_name, 'out', x.checked_out_at is not null) from reservation_room rr join reservation x on x.id = rr.reservation_id
        where rr.room_id = ro.id and x.status = 'confirmed' and x.check_out = $2::date limit 1) departing,
      (select json_build_object('id', x.id, 'guest', x.guest_name, 'in', x.checked_in_at is not null) from reservation_room rr join reservation x on x.id = rr.reservation_id
        where rr.room_id = ro.id and x.status = 'confirmed' and x.check_in = $2::date limit 1) arriving,
      exists (select 1 from room_closure rc where rc.room_id = ro.id and rc.start_date <= $2::date and rc.end_date > $2::date) closed
    from room ro join room_type rt on rt.id = ro.room_type_id where ro.hotel_id = $1 and ro.active order by ro.number`, [hotelId, date])).rows;
  const tasks = (await c.query(`select t.room_id, t.id, t.kind, t.status, t.priority, u.name assignee, (t.due_at < now()) overdue from task t left join app_user u on u.id = t.assigned_to
    where t.hotel_id = $1 and t.status in ('open','in_progress') and t.room_id is not null`, [hotelId])).rows;
  const unassignedArrivals = (await c.query(`select count(*)::int n from reservation x join reservation_room rr on rr.reservation_id = x.id
    where x.hotel_id = $1 and x.status = 'confirmed' and x.check_in = $2::date and rr.room_id is null`, [hotelId, date])).rows[0].n;
  return {
    unassigned_arrivals: unassignedArrivals,
    rooms: rooms.map((r) => {
      const open = tasks.filter((t) => t.room_id === r.id);
      const ready = r.hk_status === 'clean' || r.hk_status === 'inspected';
      return { ...r, tasks: open, ready, at_risk: !!r.arriving && !r.arriving.in && !ready };
    }),
  };
}

/** T-07 */
export async function measures(c: Tx, hotelId: string, from: string, to: string) {
  const tz = (await c.query('select time_zone from hotel where id = $1', [hotelId])).rows[0].time_zone;
  const q = async (sql: string, p: unknown[] = []) => (await c.query(sql, [hotelId, from, to, ...p])).rows;
  const [ready] = await q(`select count(*)::int arrivals,
      count(*) filter (where exists (select 1 from task t where t.room_id = rr.room_id and t.kind in ('checkout_clean','touch_up','inspection') and t.status = 'done'
        and t.for_date = x.check_in and t.done_at <= (x.check_in + coalesce((select p.check_in_from from property_profile p where p.hotel_id = x.hotel_id), time '14:00')) at time zone $4)
        or not exists (select 1 from task t where t.room_id = rr.room_id and t.kind = 'checkout_clean' and t.for_date = x.check_in))::int ready
    from reservation x join reservation_room rr on rr.reservation_id = x.id
    where x.hotel_id = $1 and x.status = 'confirmed' and x.check_in between $2::date and $3::date and rr.room_id is not null`, [tz]);
  const cleaning = await q(`select rt.code type, count(*)::int n, round(avg(extract(epoch from t.done_at - t.started_at) / 60))::int minutes
    from task t join room ro on ro.id = t.room_id join room_type rt on rt.id = ro.room_type_id
    where t.hotel_id = $1 and t.kind = 'checkout_clean' and t.status = 'done' and t.started_at is not null and t.done_at::date between $2::date and $3::date
    group by rt.code order by rt.code`);
  const people = await q(`select u.name, count(*)::int done from task t join app_user u on u.id = t.done_by
    where t.hotel_id = $1 and t.status = 'done' and t.done_at::date between $2::date and $3::date group by u.name order by done desc`);
  const [issues] = await q(`select
      count(*) filter (where t.status in ('open','in_progress'))::int open,
      count(*) filter (where t.status in ('open','in_progress') and t.due_at < now())::int overdue,
      round(avg(extract(epoch from t.done_at - t.created_at) / 60) filter (where t.status = 'done' and t.done_at::date between $2::date and $3::date))::int close_minutes
    from task t where t.hotel_id = $1 and t.kind in ('maintenance', 'guest_request')`);
  const repeated = (await c.query(`select ro.number room, count(*)::int n from task t join room ro on ro.id = t.room_id
    where t.hotel_id = $1 and t.kind = 'maintenance' and t.created_at > now() - interval '30 days' group by ro.number having count(*) >= 2 order by n desc`, [hotelId])).rows;
  return { ready_by_14: { arrivals: ready.arrivals, ready: ready.ready }, cleaning, people, issues, repeated };
}

/** T-05: overdue guest requests and maintenance → alert. Worker: every hotel with the module, each tick. */
export async function overdueTasks(c: Tx, hotelId: string) {
  const rows = (await c.query(`select t.id, t.title, ro.number from task t left join room ro on ro.id = t.room_id where t.hotel_id = $1 and t.kind in ('guest_request','maintenance')
    and t.status in ('open','in_progress') and t.due_at < now()`, [hotelId])).rows;
  for (const r of rows) await c.query(
    `insert into alert (hotel_id, rule_code, priority, dedupe_key, message, reason) values ($1,'TSK-OVERDUE','high',$2,$3,$4) on conflict (dedupe_key) do nothing`,
    [hotelId, `task_overdue:${r.id}`, 'A guest request or a repair is overdue.', JSON.stringify({ taskId: r.id, title: r.title, room: r.number })]);
  return rows.length;
}

/** Worker tick: the day's automatic tasks and overdue alerts for every hotel with the module on */
export async function runTaskJobs(db: Db) {
  const hotels = (await db.query(`select hotel_id from hotel_module where module = 'tasks'`)).rows.map((r) => r.hotel_id as string);
  let created = 0, overdue = 0;
  for (const h of hotels) await tx(db, [h], async (c) => { created += await generateDaily(c, h); overdue += await overdueTasks(c, h); });
  return { created, overdue };
}
