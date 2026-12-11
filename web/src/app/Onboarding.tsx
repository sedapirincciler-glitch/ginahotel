/** Setup wizard (ADR-017): new or operating hotel → questions → modules → rooms (AI reads your list) → Tesisim → consulting → done. */
import React, { useEffect, useState } from 'react';
import { useApp } from './ctx.js';
import { Chip, Empty, Field } from './ui.js';

const STEPS = ['start', 'questions', 'modules', 'rooms', 'property', 'consulting', 'done'] as const;
type Step = typeof STEPS[number];

export function OnboardingPage(props: { go: (page: string) => void; onModules: () => void }) {
  const { api, hotelId, t, toast, fail } = useApp();
  const [s, setS] = useState<any>(null);
  const [step, setStep] = useState<Step>('start');
  const load = () => api('GET', `/v1/hotels/${hotelId}/onboarding`).then((x) => { setS(x); setStep(STEPS.includes(x.step) ? x.step : 'start'); }).catch(fail);
  useEffect(() => { load(); }, []);
  if (!s) return <section className="page"><Empty>{t('common.loading')}</Empty></section>;
  const save = async (b: Record<string, unknown>, next?: Step) => {
    try { const x = await api('PUT', `/v1/hotels/${hotelId}/onboarding`, { ...b, ...(next ? { step: next } : {}) }); setS(x); if (next) setStep(next); } catch (e) { fail(e); }
  };
  const go = (next: Step) => save({}, next);
  const i = STEPS.indexOf(step);
  const a = s.answers ?? {};
  const Choice = ({ k, v, label }: { k: string; v: unknown; label: string }) =>
    <button className={a[k] === v ? 'on' : ''} aria-pressed={a[k] === v} onClick={() => save({ answers: { [k]: v } })}>{label}</button>;

  return (
    <section className="page onb">
      <header className="page-head"><h1>{t('ob.title')}</h1>{s.completed_at && <Chip tone="green">{t('ob.completed')}</Chip>}</header>
      <ol className="onb-steps">{STEPS.map((x, n) => <li key={x} className={(n < i ? 'done' : '') + (n === i ? ' on' : '')}><button className="link" onClick={() => go(x)}>{t(`ob.s.${x}`)}</button></li>)}</ol>

      {step === 'start' && (
        <div className="card onb-card">
          <h2>{t('ob.start.q', { hotel: s.hotel_name })}</h2>
          <div className="onb-big">
            <button className={s.stage === 'new' ? 'on' : ''} onClick={() => save({ stage: 'new' }, 'questions')}><b>{t('ob.start.new')}</b><span>{t('ob.start.newHint')}</span></button>
            <button className={s.stage === 'operating' ? 'on' : ''} onClick={() => save({ stage: 'operating' }, 'questions')}><b>{t('ob.start.operating')}</b><span>{t('ob.start.operatingHint')}</span></button>
          </div>
        </div>
      )}

      {step === 'questions' && (
        <div className="card onb-card">
          <h2>{t('ob.q.title')}</h2>
          {s.stage === 'operating' && <Field label={t('ob.q.pms')}><div className="seg">
            <Choice k="has_pms" v="none" label={t('ob.q.pms.none')} /><Choice k="has_pms" v="paper" label={t('ob.q.pms.paper')} /><Choice k="has_pms" v="other" label={t('ob.q.pms.other')} />
          </div></Field>}
          <Field label={t('ob.q.reception')}><div className="seg">
            <Choice k="reception" v="yes" label={t('ob.q.reception.yes')} /><Choice k="reception" v="partly" label={t('ob.q.reception.partly')} /><Choice k="reception" v="no" label={t('ob.q.reception.no')} />
          </div></Field>
          <Field label={t('ob.q.otas')}><div className="seg"><Choice k="uses_otas" v={true} label={t('ob.yes')} /><Choice k="uses_otas" v={false} label={t('ob.no')} /></div></Field>
          <Field label={t('ob.q.website')}><div className="seg"><Choice k="wants_website" v={true} label={t('ob.yes')} /><Choice k="wants_website" v={false} label={t('ob.no')} /></div></Field>
          {s.stage === 'new' && <Field label={t('ob.q.opening')}><input type="month" value={a.opening_date ?? ''} onChange={(e) => save({ answers: { opening_date: e.target.value } })} /></Field>}
          <Nav back={() => go('start')} next={() => go('modules')} t={t} />
        </div>
      )}

      {step === 'modules' && <ModulesStep s={s} t={t} onApplied={async () => { props.onModules(); await go('rooms'); }} back={() => go('questions')} />}
      {step === 'rooms' && <RoomsStep s={s} t={t} onDone={() => go('property')} back={() => go('modules')} skip={() => go('property')} />}

      {step === 'property' && (
        <div className="card onb-card">
          <h2>{t('ob.p.title')}</h2>
          <p>{t('ob.p.lead')}</p>
          <div className="pr-score"><b>{t('pr.score', { n: s.checklist.find((c: any) => c.key === 'property')?.value ?? 0 })}</b><div className="bar"><i style={{ width: `${s.checklist.find((c: any) => c.key === 'property')?.value ?? 0}%` }} /></div></div>
          <div className="toolbar"><button onClick={() => props.go('property')}>{t('ob.p.open')}</button></div>
          <Nav back={() => go('rooms')} next={() => go('consulting')} t={t} />
        </div>
      )}

      {step === 'consulting' && <ConsultingStep s={s} t={t} back={() => go('property')} next={() => go('done')} />}

      {step === 'done' && (
        <div className="card onb-card">
          <h2>{t('ob.d.title')}</h2>
          <ul className="onb-check">
            {s.checklist.map((c: any) => <li key={c.key} className={c.done ? 'ok' : ''}><span>{c.done ? '✓' : '○'}</span>{t(`ob.c.${c.key}`)}{!c.done && <button className="link" onClick={() => props.go(({ modules: 'modules', rooms: 'setup', prices: 'rates', property: 'property', team: 'team', budget: 'budget' } as Record<string, string>)[c.key])}>{t('ob.d.do')}</button>}</li>)}
          </ul>
          <p className="muted small">{t('ob.d.hint')}</p>
          <div className="toolbar end">
            <button onClick={() => go('consulting')}>{t('ob.back')}</button>
            <button className="primary" onClick={async () => { try { setS(await api('POST', `/v1/hotels/${hotelId}/onboarding/complete`)); toast(t('ob.d.finished')); props.go(s.modules.includes('pms') ? 'calendar' : 'budget'); } catch (e) { fail(e); } }}>{t('ob.d.finish')}</button>
          </div>
        </div>
      )}
    </section>
  );
}

function Nav({ back, next, t, nextLabel }: { back: () => void; next: () => void; t: (k: string) => string; nextLabel?: string }) {
  return <div className="toolbar end"><button onClick={back}>{t('ob.back')}</button><button className="primary" onClick={next}>{nextLabel ?? t('ob.next')}</button></div>;
}

function ModulesStep({ s, t, onApplied, back }: { s: any; t: (k: string, p?: Record<string, unknown>) => string; onApplied: () => void; back: () => void }) {
  const { api, hotelId, toast, fail } = useApp();
  const [pick, setPick] = useState<Set<string>>(new Set(s.suggestion.on));
  const [catalog, setCatalog] = useState<any[]>([]);
  useEffect(() => { api('GET', `/v1/hotels/${hotelId}/modules`).then((d) => setCatalog(d.modules)).catch(() => {}); }, []);
  const toggle = (k: string) => { const n = new Set(pick); n.has(k) ? n.delete(k) : n.add(k); setPick(n); };
  const apply = async () => { try { await api('POST', `/v1/hotels/${hotelId}/onboarding/modules`, { modules: [...pick] }); toast(t('ob.m.applied')); onApplied(); } catch (e) { fail(e); } };
  return (
    <div className="card onb-card">
      <h2>{t('ob.m.title')}</h2>
      <p>{t('ob.m.lead')}</p>
      {s.suggestion.notes.includes('external_pms') && <p className="g-note">{t('ob.m.externalPms')}</p>}
      <div className="mod-grid">
        {catalog.filter((m) => m.status === 'available').map((m) => (
          <button key={m.key} className={'card mod pick' + (pick.has(m.key) ? ' on' : '')} aria-pressed={pick.has(m.key)} onClick={() => toggle(m.key)}>
            <div className="mod-head"><b>{t(`mod.${m.key}.name`)}</b>{s.suggestion.on.includes(m.key) && <Chip tone="blue">{t('ob.m.suggested')}</Chip>}</div>
            <p>{t(`mod.${m.key}.desc`)}</p>
            {m.requires.length > 0 && <p className="muted small">{t('mod.requires', { list: m.requires.map((r: string) => t(`mod.${r}.name`)).join(', ') })}</p>}
          </button>
        ))}
      </div>
      <p className="muted small">{t('ob.m.later', { list: s.suggestion.later.map((k: string) => t(`mod.${k}.name`)).join(', ') })}</p>
      <Nav back={back} next={apply} t={t} nextLabel={t('ob.m.apply')} />
    </div>
  );
}

function RoomsStep({ s, t, onDone, back, skip }: { s: any; t: (k: string, p?: Record<string, unknown>) => string; onDone: () => void; back: () => void; skip: () => void }) {
  const { api, hotelId, toast, fail } = useApp();
  const [text, setText] = useState('');
  const [rows, setRows] = useState<any[] | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const read = async () => { try { const r = await api('POST', `/v1/hotels/${hotelId}/onboarding/extract`, { text }); setRows(r.room_types.map((x: any) => ({ ...x, ok: true }))); setNotes(r.notes); } catch (e) { fail(e); } };
  const upd = (i: number, k: string, v: unknown) => setRows(rows!.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  const create = async () => {
    const chosen = rows!.filter((r) => r.ok).map((r) => ({ name: r.name, code: String(r.code ?? '').toUpperCase(), rooms: Number(r.rooms), ...(r.adults ? { adults: Number(r.adults) } : {}), ...(r.children ? { children: Number(r.children) } : {}), ...(r.price ? { price: String(r.price) } : {}), currency: r.currency ?? 'EUR' }));
    try { await api('POST', `/v1/hotels/${hotelId}/onboarding/import-rooms`, { room_types: chosen }); toast(t('ob.r.created', { n: chosen.length })); onDone(); } catch (e) { fail(e); }
  };
  return (
    <div className="card onb-card">
      <h2>{t('ob.r.title')}</h2>
      {s.counts.types > 0 && <p className="g-note">{t('ob.r.existing', { types: s.counts.types, rooms: s.counts.rooms })}</p>}
      <p>{t('ob.r.lead')}</p>
      <textarea rows={6} value={text} onChange={(e) => setText(e.target.value)} placeholder={t('ob.r.placeholder')} />
      <div className="toolbar"><button className="primary" disabled={text.trim().length < 5} onClick={read}>{t('ob.r.read')}</button><span className="muted small">{t('ob.r.demoReader')}</span></div>
      {rows && (rows.length === 0 ? <p className="muted">{t('ob.r.none')}</p> : (
        <>
          <p className="small">{t('ob.r.check')}</p>
          <div className="table-scroll"><table className="list">
            <thead><tr><th>{t('ob.r.use')}</th><th>{t('ob.r.name')}</th><th>{t('ob.r.code')}</th><th>{t('ob.r.rooms')}</th><th>{t('ob.r.adults')}</th><th>{t('ob.r.children')}</th><th>{t('ob.r.price')}</th></tr></thead>
            <tbody>{rows.map((r, i) => (
              <tr key={i}>
                <td><input type="checkbox" checked={r.ok} onChange={(e) => upd(i, 'ok', e.target.checked)} /></td>
                <td><input value={r.name} onChange={(e) => upd(i, 'name', e.target.value)} /></td>
                <td><input className="short" value={r.code ?? ''} maxLength={8} onChange={(e) => upd(i, 'code', e.target.value)} /></td>
                <td><input className="short" type="number" min={1} value={r.rooms ?? ''} onChange={(e) => upd(i, 'rooms', e.target.value)} /></td>
                <td><input className="short" type="number" min={1} value={r.adults ?? 2} onChange={(e) => upd(i, 'adults', e.target.value)} /></td>
                <td><input className="short" type="number" min={0} value={r.children ?? 0} onChange={(e) => upd(i, 'children', e.target.value)} /></td>
                <td><input className="short" value={r.price ?? ''} onChange={(e) => upd(i, 'price', e.target.value)} /> {r.currency ?? 'EUR'}</td>
              </tr>
            ))}</tbody>
          </table></div>
          {notes.length > 0 && <p className="muted small">{t('ob.r.notes')}: {notes.join(' · ')}</p>}
        </>
      ))}
      <div className="toolbar end">
        <button onClick={back}>{t('ob.back')}</button>
        <button onClick={skip}>{t('ob.r.skip')}</button>
        {rows && rows.some((r) => r.ok) && <button className="primary" onClick={create}>{t('ob.r.create')}</button>}
      </div>
    </div>
  );
}

function ConsultingStep({ s, t, back, next }: { s: any; t: (k: string) => string; back: () => void; next: () => void }) {
  const { api, hotelId, toast, fail } = useApp();
  const [f, setF] = useState({ topic: s.stage === 'new' ? 'feasibility' : 'budget', phone: '', preferred_time: '', message: '' });
  const [sent, setSent] = useState(s.counts.requests > 0);
  const send = async () => {
    try { await api('POST', `/v1/hotels/${hotelId}/consulting-requests`, { topic: f.topic, ...(f.phone ? { phone: f.phone } : {}), ...(f.preferred_time ? { preferred_time: f.preferred_time } : {}), ...(f.message ? { message: f.message } : {}) }); setSent(true); toast(t('ob.c2.sent')); } catch (e) { fail(e); }
  };
  return (
    <div className="card onb-card">
      <h2>{t(s.stage === 'new' ? 'ob.c2.titleNew' : 'ob.c2.title')}</h2>
      <p>{t(s.stage === 'new' ? 'ob.c2.leadNew' : 'ob.c2.lead')}</p>
      {sent ? <p className="g-note">{t('ob.c2.done')}</p> : (
        <div className="form-grid">
          <Field label={t('ob.c2.topic')}><select value={f.topic} onChange={(e) => setF({ ...f, topic: e.target.value })}>{['feasibility', 'opening', 'budget', 'revenue', 'operations', 'other'].map((k) => <option key={k} value={k}>{t(`ob.c2.t.${k}`)}</option>)}</select></Field>
          <Field label={t('ob.c2.phone')}><input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
          <Field label={t('ob.c2.when')}><input value={f.preferred_time} onChange={(e) => setF({ ...f, preferred_time: e.target.value })} placeholder={t('ob.c2.whenHint')} /></Field>
          <Field label={t('ob.c2.message')}><textarea rows={3} value={f.message} onChange={(e) => setF({ ...f, message: e.target.value })} /></Field>
        </div>
      )}
      <div className="toolbar end">
        <button onClick={back}>{t('ob.back')}</button>
        {!sent && <button onClick={send}>{t('ob.c2.send')}</button>}
        <button className="primary" onClick={next}>{t(sent ? 'ob.next' : 'ob.c2.skip')}</button>
      </div>
    </div>
  );
}
