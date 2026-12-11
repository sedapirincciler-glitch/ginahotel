/** Tasks and housekeeping (ADR-015): the room board and the task list. Built for the phone too: cards, big buttons. */
import React, { useEffect, useMemo, useState } from 'react';
import { useApp } from './ctx.js';
import { Chip, Drawer, Empty, Field, Modal } from './ui.js';
import { addDays, dateLabel, timeLabel } from './util.js';

type Tone = 'slate' | 'amber' | 'green' | 'blue' | 'red';
const HK_TONE: Record<string, Tone> = { dirty: 'red', cleaning: 'amber', clean: 'green', inspected: 'blue' };
const PRIO_TONE: Record<string, Tone> = { urgent: 'red', high: 'amber', normal: 'slate' };
/** Automatic and guest tasks carry a stored English title; the room and the kind say it better */
const headline = (x: any, t: (k: string, p?: Record<string, unknown>) => string) =>
  x.source === 'staff' ? [x.room && t('hk.room', { n: x.room }), x.title].filter(Boolean).join(' · ') : [x.room && t('hk.room', { n: x.room }), t(`tk.k.${x.kind}`)].filter(Boolean).join(' · ');
const KINDS = ['checkout_clean', 'stayover_clean', 'touch_up', 'inspection', 'maintenance', 'guest_request', 'other'] as const;

function usePeople() {
  const { api, hotelId } = useApp();
  const [people, setPeople] = useState<{ id: string; name: string; role: string }[]>([]);
  useEffect(() => { api('GET', `/v1/hotels/${hotelId}/task-people`).then((d) => setPeople(d.people)).catch(() => {}); }, [hotelId]);
  return people;
}

// ---------------------------------------------------------------- room board
export function HousekeepingPage() {
  const { api, hotelId, today, t, locale, version, fail, changed } = useApp();
  const [date, setDate] = useState(today);
  const [board, setBoard] = useState<any>(null);
  const [filter, setFilter] = useState<'all' | 'dirty' | 'arriving' | 'tasks' | 'dnd'>('all');
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => { api('GET', `/v1/hotels/${hotelId}/room-board?date=${date}`).then(setBoard).catch(fail); }, [date, version]);
  const rooms: any[] = board?.rooms ?? [];
  const shown = rooms.filter((r) => filter === 'all' || (filter === 'dirty' && !r.ready) || (filter === 'arriving' && r.arriving) || (filter === 'tasks' && r.tasks.length) || (filter === 'dnd' && r.dnd));
  const k = {
    arriving: rooms.filter((r) => r.arriving).length, risk: rooms.filter((r) => r.at_risk).length,
    dirty: rooms.filter((r) => !r.ready).length, issues: rooms.reduce((n, r) => n + r.tasks.filter((x: any) => x.kind === 'maintenance' || x.kind === 'guest_request').length, 0),
  };
  const room = rooms.find((r) => r.id === open);
  return (
    <section className="page">
      <header className="page-head">
        <h1>{t('hk.title', { d: dateLabel(date, locale, { weekday: 'long', day: 'numeric', month: 'long' }) })}</h1>
        <div className="toolbar">
          <button onClick={() => setDate(addDays(date, -1))} aria-label={t('common.prev')}>‹</button>
          <button onClick={() => setDate(today)}>{t('common.today')}</button>
          <button onClick={() => setDate(addDays(date, 1))} aria-label={t('common.next')}>›</button>
        </div>
      </header>
      <p className="lead">{t('hk.lead')}</p>
      {!board ? <Empty>{t('common.loading')}</Empty> : (
        <>
          <div className="kpi-row">
            <div className="kpi"><span>{t('hk.k.arriving')}</span><b>{k.arriving}</b></div>
            <div className="kpi"><span>{t('hk.k.risk')}</span><b className={k.risk ? 'neg' : ''}>{k.risk}</b></div>
            <div className="kpi"><span>{t('hk.k.dirty')}</span><b>{k.dirty}</b></div>
            <div className="kpi"><span>{t('hk.k.issues')}</span><b className={k.issues ? 'neg' : ''}>{k.issues}</b></div>
            <div className="kpi"><span>{t('hk.k.unassigned')}</span><b>{board.unassigned_arrivals}</b></div>
          </div>
          <div className="seg" role="group">
            {(['all', 'dirty', 'arriving', 'tasks', 'dnd'] as const).map((f) => <button key={f} className={filter === f ? 'on' : ''} aria-pressed={filter === f} onClick={() => setFilter(f)}>{t(`hk.f.${f}`)}</button>)}
          </div>
          {shown.length === 0 ? <Empty>{t('hk.empty')}</Empty> : (
            <div className="room-grid">
              {shown.map((r) => (
                <button key={r.id} className={'room-card' + (r.at_risk ? ' risk' : '') + (r.closed ? ' closed' : '')} onClick={() => setOpen(r.id)}>
                  <div className="rc-top"><b>{r.number}</b><span className="muted">{r.type}</span>{r.dnd && <Chip tone="slate">{t('hk.dnd')}</Chip>}</div>
                  <Chip tone={HK_TONE[r.hk_status]}>{t(`hk.s.${r.hk_status}`)}</Chip>
                  <div className="rc-lines">
                    {r.closed && <span>{t('hk.closed')}</span>}
                    {r.departing && <span>↗ {r.departing.guest}{r.departing.out ? ` · ${t('hk.left')}` : ''}</span>}
                    {r.arriving && <span>↘ {r.arriving.guest}{r.arriving.in ? ` · ${t('hk.arrived')}` : ''}</span>}
                    {r.staying && <span>● {r.staying.guest} · {t('hk.until', { d: dateLabel(r.staying.check_out, locale) })}</span>}
                    {!r.closed && !r.departing && !r.arriving && !r.staying && <span className="muted">{t('hk.vacant')}</span>}
                  </div>
                  {r.tasks.length > 0 && (
                    <ul className="rc-tasks">
                      {r.tasks.map((x: any) => <li key={x.id} className={x.overdue ? 'late' : ''}>{t(`tk.k.${x.kind}`)}{x.assignee ? ` · ${x.assignee}` : ''}{x.status === 'in_progress' ? ` · ${t('tk.s.in_progress')}` : ''}</li>)}
                    </ul>
                  )}
                  {r.at_risk && <em className="rc-risk">{t('hk.atRisk')}</em>}
                </button>
              ))}
            </div>
          )}
        </>
      )}
      {room && <RoomDrawer room={room} onClose={() => setOpen(null)} onChanged={changed} />}
    </section>
  );
}

function RoomDrawer({ room, onClose, onChanged }: { room: any; onClose: () => void; onChanged: () => void }) {
  const { api, hotelId, t, toast, fail } = useApp();
  const [adding, setAdding] = useState(false);
  const [task, setTask] = useState<string | null>(null);
  const set = async (b: Record<string, unknown>) => {
    try { await api('PATCH', `/v1/hotels/${hotelId}/housekeeping/rooms/${room.id}`, b); toast(t('hk.saved')); onChanged(); } catch (e) { fail(e); }
  };
  return (
    <Drawer title={<>{t('hk.room', { n: room.number })} <span className="muted">· {room.type_name}</span></>} onClose={onClose}>
      <p><Chip tone={HK_TONE[room.hk_status]}>{t(`hk.s.${room.hk_status}`)}</Chip> {room.dnd && <Chip tone="slate">{t('hk.dnd')}</Chip>}</p>
      <div className="toolbar wrap">
        {(['dirty', 'clean', 'inspected'] as const).filter((s) => s !== room.hk_status).map((s) => <button key={s} onClick={() => set({ hk_status: s })}>{t(`hk.set.${s}`)}</button>)}
        <button onClick={() => set({ dnd: !room.dnd })}>{t(room.dnd ? 'hk.dndOff' : 'hk.dndOn')}</button>
      </div>
      <h3>{t('tk.open')}</h3>
      {room.tasks.length === 0 ? <p className="muted">{t('tk.none')}</p> : (
        <ul className="task-list">{room.tasks.map((x: any) => <li key={x.id}><button className="link" onClick={() => setTask(x.id)}>{t(`tk.k.${x.kind}`)}</button> <Chip tone={PRIO_TONE[x.priority]}>{t(`tk.p.${x.priority}`)}</Chip>{x.assignee && <span className="muted"> · {x.assignee}</span>}</li>)}</ul>
      )}
      <button className="primary" onClick={() => setAdding(true)}>{t('tk.new')}</button>
      {adding && <NewTask roomId={room.id} onClose={() => setAdding(false)} />}
      {task && <TaskDrawer id={task} onClose={() => setTask(null)} />}
    </Drawer>
  );
}

// ---------------------------------------------------------------- task list
export function TasksPage(props: { canSettings: boolean }) {
  const { api, hotelId, today, t, locale, version, fail } = useApp();
  const people = usePeople();
  const [status, setStatus] = useState<'active' | 'done'>('active');
  const [who, setWho] = useState('');
  const [tasks, setTasks] = useState<any[] | null>(null);
  const [m, setM] = useState<any>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    const q = new URLSearchParams({ status, ...(who ? { assignee: who } : {}), ...(status === 'done' ? { date: today } : {}) });
    api('GET', `/v1/hotels/${hotelId}/tasks?${q}`).then((d) => setTasks(d.tasks)).catch(fail);
  }, [status, who, version]);
  useEffect(() => { api('GET', `/v1/hotels/${hotelId}/task-measures?from=${addDays(today, -7)}&to=${today}`).then(setM).catch(() => {}); }, [version]);
  const avg = useMemo(() => { const c = m?.cleaning ?? []; const n = c.reduce((s: number, x: any) => s + x.n, 0); return n ? Math.round(c.reduce((s: number, x: any) => s + x.n * x.minutes, 0) / n) : null; }, [m]);
  const pct = m && m.ready_by_14.arrivals ? Math.round((100 * m.ready_by_14.ready) / m.ready_by_14.arrivals) : null;
  return (
    <section className="page">
      <header className="page-head"><h1>{t('tk.title')}</h1><button className="primary" onClick={() => setAdding(true)}>{t('tk.new')}</button></header>
      {m && (
        <>
          <div className="kpi-row">
            <div className="kpi"><span>{t('tk.m.ready')}</span><b>{pct == null ? '–' : `%${pct}`}</b><small>{t('tk.m.readyOf', { r: m.ready_by_14.ready, n: m.ready_by_14.arrivals })}</small></div>
            <div className="kpi"><span>{t('tk.m.clean')}</span><b>{avg == null ? '–' : t('tk.min', { n: avg })}</b><small>{(m.cleaning as any[]).map((x) => `${x.type} ${x.minutes}`).join(' · ')}</small></div>
            <div className="kpi"><span>{t('tk.m.issues')}</span><b className={m.issues.overdue ? 'neg' : ''}>{m.issues.open}</b><small>{t('tk.m.overdue', { n: m.issues.overdue })}</small></div>
            <div className="kpi"><span>{t('tk.m.close')}</span><b>{m.issues.close_minutes == null ? '–' : t('tk.min', { n: m.issues.close_minutes })}</b></div>
          </div>
          <p className="muted small">
            {t('tk.m.period')} · {(m.people as any[]).map((p) => t('tk.m.person', { name: p.name, n: p.done })).join(' · ')}
            {m.repeated.length > 0 && <> · <b className="neg">{t('tk.m.repeated', { list: (m.repeated as any[]).map((r) => t('tk.m.repeatRoom', { room: r.room, n: r.n })).join(', ') })}</b></>}
          </p>
        </>
      )}
      <div className="filters">
        <div className="seg" role="group">
          {(['active', 'done'] as const).map((s) => <button key={s} className={status === s ? 'on' : ''} aria-pressed={status === s} onClick={() => setStatus(s)}>{t(`tk.f.${s}`)}</button>)}
        </div>
        <select aria-label={t('tk.assignee')} value={who} onChange={(e) => setWho(e.target.value)}>
          <option value="">{t('tk.everyone')}</option>
          {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </div>
      {!tasks ? <Empty>{t('common.loading')}</Empty> : tasks.length === 0 ? <Empty>{t('tk.none')}</Empty> : (
        <ul className="task-cards">
          {tasks.map((x) => <TaskCard key={x.id} task={x} onOpen={() => setOpen(x.id)} />)}
        </ul>
      )}
      {props.canSettings && <HkSettings />}
      {adding && <NewTask onClose={() => setAdding(false)} />}
      {open && <TaskDrawer id={open} onClose={() => setOpen(null)} />}
    </section>
  );
}

function TaskCard({ task: x, onOpen }: { task: any; onOpen: () => void }) {
  const { api, hotelId, t, locale, toast, fail, changed } = useApp();
  const act = async (action: 'start' | 'done') => {
    try { await api('POST', `/v1/hotels/${hotelId}/tasks/${x.id}/actions`, { action }); toast(t(action === 'done' ? 'tk.doneToast' : 'tk.startToast')); changed(); } catch (e) { fail(e); }
  };
  return (
    <li className={'task-card' + (x.overdue ? ' late' : '')}>
      <button className="tc-main" onClick={onOpen}>
        <div className="tc-top">
          <Chip tone={PRIO_TONE[x.priority]}>{t(`tk.p.${x.priority}`)}</Chip>
          <span className="muted">{t(`tk.k.${x.kind}`)}{x.source === 'guest' ? ` · ${t('tk.fromGuest')}` : x.source === 'auto' ? ` · ${t('tk.auto')}` : ''}</span>
        </div>
        <b>{headline(x, t)}</b>
        {x.note && <span className="tc-note">{x.note}</span>}
        <span className="muted small">
          {x.assignee ?? t('tk.unassigned')}
          {x.due_at && <> · {x.overdue ? <b className="neg">{t('tk.late', { at: timeLabel(x.due_at, locale) })}</b> : t('tk.due', { at: timeLabel(x.due_at, locale) })}</>}
          {x.status === 'done' && x.done_at && <> · {t('tk.doneAt', { at: timeLabel(x.done_at, locale) })}</>}
        </span>
      </button>
      {x.status === 'open' && <button className="tc-act" onClick={() => act('start')}>{t('tk.a.start')}</button>}
      {(x.status === 'open' || x.status === 'in_progress') && <button className="tc-act primary" onClick={() => act('done')}>{t('tk.a.done')}</button>}
    </li>
  );
}

function TaskDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { api, hotelId, t, locale, toast, fail, version, changed } = useApp();
  const people = usePeople();
  const [d, setD] = useState<any>(null);
  useEffect(() => { api('GET', `/v1/hotels/${hotelId}/tasks/${id}`).then(setD).catch(fail); }, [id, version]);
  const act = async (action: string, extra: Record<string, unknown> = {}) => {
    try { setD(await api('POST', `/v1/hotels/${hotelId}/tasks/${id}/actions`, { action, ...extra })); toast(t('hk.saved')); changed(); } catch (e) { fail(e); }
  };
  if (!d) return null;
  return (
    <Drawer title={headline(d, t)} onClose={onClose}>
      <p><Chip tone={PRIO_TONE[d.priority]}>{t(`tk.p.${d.priority}`)}</Chip> <Chip tone={d.status === 'done' ? 'green' : d.status === 'in_progress' ? 'amber' : 'slate'}>{t(`tk.s.${d.status}`)}</Chip> <span className="muted">{t(`tk.k.${d.kind}`)}</span></p>
      {d.note && <p className="g-note">{d.note}</p>}
      <Field label={t('tk.assignee')}>
        <select value={d.assigned_to ?? ''} onChange={(e) => act('assign', { assigned_to: e.target.value || null })}>
          <option value="">{t('tk.unassigned')}</option>
          {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </Field>
      <div className="toolbar wrap">
        {d.status === 'open' && <button onClick={() => act('start')}>{t('tk.a.start')}</button>}
        {(d.status === 'open' || d.status === 'in_progress') && <button className="primary" onClick={() => act('done')}>{t('tk.a.done')}</button>}
        {(d.status === 'done' || d.status === 'cancelled') && <button onClick={() => act('reopen')}>{t('tk.a.reopen')}</button>}
        {(d.status === 'open' || d.status === 'in_progress') && <button className="danger-ghost" onClick={() => act('cancel')}>{t('tk.a.cancel')}</button>}
      </div>
      <h3>{t('ci.log')}</h3>
      <ul className="events">{d.events.map((e: any, i: number) => <li key={i}><small>{timeLabel(e.at, locale)}</small>{t(`tk.e.${e.kind}`)}{e.who ? ` · ${e.who}` : ''}</li>)}</ul>
    </Drawer>
  );
}

function NewTask({ roomId, onClose }: { roomId?: string; onClose: () => void }) {
  const { api, hotelId, t, toast, fail, changed } = useApp();
  const people = usePeople();
  const [rooms, setRooms] = useState<{ id: string; number: string }[]>([]);
  const [f, setF] = useState({ kind: 'maintenance', title: '', note: '', room_id: roomId ?? '', priority: 'normal', assigned_to: '' });
  useEffect(() => { api('GET', `/v1/hotels/${hotelId}/inventory`).then((d) => setRooms(d.room_types.flatMap((x: any) => x.rooms).sort((a: any, b: any) => a.number.localeCompare(b.number)))).catch(() => {}); }, []);
  const save = async () => {
    try {
      await api('POST', `/v1/hotels/${hotelId}/tasks`, { kind: f.kind, title: f.title.trim(), ...(f.note.trim() ? { note: f.note.trim() } : {}), room_id: f.room_id || null, priority: f.priority, assigned_to: f.assigned_to || null });
      toast(t('tk.created')); changed(); onClose();
    } catch (e) { fail(e); }
  };
  return (
    <Modal title={t('tk.new')} onClose={onClose}>
      <div className="form-grid">
        <Field label={t('tk.kind')}><select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{KINDS.map((k) => <option key={k} value={k}>{t(`tk.k.${k}`)}</option>)}</select></Field>
        <Field label={t('tk.room')}><select value={f.room_id} onChange={(e) => setF({ ...f, room_id: e.target.value })}><option value="">–</option>{rooms.map((r) => <option key={r.id} value={r.id}>{r.number}</option>)}</select></Field>
        <Field label={t('tk.titleLabel')}><input value={f.title} maxLength={200} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder={t('tk.titleHint')} /></Field>
        <Field label={t('tk.priority')}><select value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })}>{['normal', 'high', 'urgent'].map((p) => <option key={p} value={p}>{t(`tk.p.${p}`)}</option>)}</select></Field>
        <Field label={t('tk.assignee')}><select value={f.assigned_to} onChange={(e) => setF({ ...f, assigned_to: e.target.value })}><option value="">{t('tk.unassigned')}</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
        <Field label={t('tk.note')}><textarea rows={3} value={f.note} maxLength={2000} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
      </div>
      <div className="toolbar end"><button onClick={onClose}>{t('common.cancel')}</button><button className="primary" disabled={!f.title.trim()} onClick={save}>{t('common.save')}</button></div>
    </Modal>
  );
}

function HkSettings() {
  const { api, hotelId, t, toast, fail } = useApp();
  const [s, setS] = useState<{ stayover_days: number | null; request_minutes: number; pin_requires_clean: boolean } | null>(null);
  useEffect(() => { api('GET', `/v1/hotels/${hotelId}/housekeeping/settings`).then(setS).catch(() => {}); }, []);
  if (!s) return null;
  const save = async () => { try { await api('PUT', `/v1/hotels/${hotelId}/housekeeping/settings`, s); toast(t('hk.saved')); } catch (e) { fail(e); } };
  return (
    <details className="card settings">
      <summary>{t('tk.set.title')}</summary>
      <div className="form-grid">
        <Field label={t('tk.set.stayover')}>
          <select value={s.stayover_days ?? ''} onChange={(e) => setS({ ...s, stayover_days: e.target.value ? Number(e.target.value) : null })}>
            <option value="">{t('tk.set.never')}</option>{[1, 2, 3, 4, 7].map((n) => <option key={n} value={n}>{t('tk.set.every', { n })}</option>)}
          </select>
        </Field>
        <Field label={t('tk.set.request')}><input type="number" min={5} max={1440} value={s.request_minutes} onChange={(e) => setS({ ...s, request_minutes: Number(e.target.value) })} /></Field>
        <label className="check"><input type="checkbox" checked={s.pin_requires_clean} onChange={(e) => setS({ ...s, pin_requires_clean: e.target.checked })} /> {t('tk.set.pin')}</label>
      </div>
      <div className="toolbar end"><button className="primary" onClick={save}>{t('common.save')}</button></div>
    </details>
  );
}
