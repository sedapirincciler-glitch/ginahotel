/**
 * Revenue management (ADR-021): recommendations that say only which way (the owner writes the price), demand and pace,
 * competitor prices, price floor and ceiling. Nothing changes a price without someone pressing "apply".
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from './ctx.js';
import { Chip, Empty, Field } from './ui.js';
import { addDays, dateLabel, money } from './util.js';
import { parseCompetitorCsv, type ParsedCsv } from '../../../src/modules/revenue/csv.js';

type Tab = 'recs' | 'pace' | 'comp' | 'bounds';
const pct = (v: number | null | undefined, locale: string) => (v == null ? '–' : new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }).format(v));
const signedInt = (v: number | null | undefined) => (v == null ? '–' : v > 0 ? `+${v}` : String(v));

export function RevenuePage() {
  const { t } = useApp();
  const [tab, setTab] = useState<Tab>(() => (['recs', 'pace', 'comp', 'bounds'].includes(location.hash.split('/')[1]) ? location.hash.split('/')[1] as Tab : 'recs'));
  const go = (x: Tab) => { setTab(x); history.replaceState(null, '', `#revenue/${x}`); };
  return (
    <section className="page">
      <header className="page-head"><h1>{t('rev.title')}</h1></header>
      <p className="lead">{t('rev.lead')}</p>
      <div className="tabs" role="tablist">
        {(['recs', 'pace', 'comp', 'bounds'] as Tab[]).map((x) => <button key={x} role="tab" aria-selected={tab === x} className={tab === x ? 'on' : ''} onClick={() => go(x)}>{t(`rev.tab.${x}`)}</button>)}
      </div>
      {tab === 'recs' && <Recommendations />}
      {tab === 'pace' && <Pace />}
      {tab === 'comp' && <Competitors />}
      {tab === 'bounds' && <Bounds />}
    </section>
  );
}

// ---------------------------------------------------------------- recommendations (RV-06)
function Recommendations() {
  const { api, hotelId, t, locale, version, changed, toast, fail } = useApp();
  const [d, setD] = useState<any | null>(null);
  const [done, setDone] = useState<any[] | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [mode, setMode] = useState<'pct' | 'price'>('pct');
  const [val, setVal] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [errs, setErrs] = useState<string | null>(null);
  const load = () => {
    api('GET', `/v1/hotels/${hotelId}/revenue/recommendations`).then((x) => { setD(x); setSel(new Set()); }).catch(fail);
    api('GET', `/v1/hotels/${hotelId}/revenue/recommendations?status=decided`).then((x) => setDone(x.recommendations)).catch(() => setDone([]));
  };
  useEffect(load, [version]);
  const recs: any[] = d?.recommendations ?? [];
  const chosen = recs.filter((r) => sel.has(r.id));
  const dirs = new Set(chosen.map((r) => r.direction));
  const dir = dirs.size === 1 ? [...dirs][0] as 'increase' | 'decrease' : null;
  const byDay = useMemo(() => { const m = new Map<string, any[]>(); for (const r of recs) m.set(r.day, [...(m.get(r.day) ?? []), r]); return [...m]; }, [d]);
  const toggle = (ids: string[], on: boolean) => setSel((s) => { const n = new Set(s); ids.forEach((i) => (on ? n.add(i) : n.delete(i))); return n; });
  const num = Number(val.replace(',', '.'));
  // the preview of each new price: the person's own number, checked against direction and bounds like the server does
  const preview = (r: any) => {
    if (!val || !Number.isFinite(num)) return null;
    const p = mode === 'price' ? num : Math.round(r.price_now * (1 + num / 100));
    const wrong = r.price_now != null && (r.direction === 'increase' ? p <= r.price_now : p >= r.price_now);
    const out = (r.floor != null && p < r.floor) || (r.ceiling != null && p > r.ceiling);
    return { p, bad: wrong ? 'wrong' : out ? 'bounds' : null };
  };
  const anyBad = chosen.some((r) => preview(r)?.bad);
  const decide = async (action: 'accept' | 'reject') => {
    setBusy(true); setErrs(null);
    try {
      await api('POST', `/v1/hotels/${hotelId}/revenue/recommendations/decide`, { ids: [...sel], action, ...(action === 'accept' ? (mode === 'pct' ? { pct: num } : { price: num }) : {}), ...(note.trim() ? { note: note.trim() } : {}) });
      toast(t(action === 'accept' ? 'rev.applied' : 'rev.rejected', { n: sel.size })); setVal(''); setNote(''); changed();
    } catch (e: any) { setErrs(e?.code ? t(`err.${e.code}`, { ...e.params, day: e.params?.day ? dateLabel(e.params.day, locale) : '' }) : ''); fail(e); }
    finally { setBusy(false); }
  };
  const refresh = async () => {
    try { const r = await api('POST', `/v1/hotels/${hotelId}/revenue/recommendations/refresh`); toast(t('rev.refreshed', { n: r.pending, c: r.created, e: r.expired })); changed(); } catch (e) { fail(e); }
  };
  if (!d) return <Empty>{t('common.loading')}</Empty>;
  return (
    <>
      <div className="exp-bar">
        <Chip tone="blue">{t('rev.rule')}</Chip>
        <span className="muted">{t('rev.stats', { p: d.stats.pending, a: d.stats.accepted, r: d.stats.rejected })}</span>
        <span className="grow" />
        <button onClick={refresh}>{t('rev.refresh')}</button>
      </div>
      {recs.length === 0 ? <Empty>{t('rev.none')}</Empty> : (
        <div className="table-scroll">
          <table className="list stack recs">
            <thead><tr>
              <th className="chk"><input type="checkbox" aria-label={t('rev.selectAll')} checked={sel.size === recs.length} onChange={(e) => toggle(recs.map((r) => r.id), e.target.checked)} /></th>
              <th>{t('rev.day')}</th><th>{t('rev.plan')}</th><th>{t('rev.direction')}</th><th>{t('rev.why')}</th><th className="num">{t('rev.price')}</th><th className="num">{t('rev.compMedian')}</th><th className="num">{t('rev.newPrice')}</th>
            </tr></thead>
            <tbody>
              {byDay.map(([day, rows]) => rows.map((r: any, i: number) => {
                const pv = sel.has(r.id) ? preview(r) : null;
                return (
                  <tr key={r.id} className={sel.has(r.id) ? 'sel' : ''}>
                    <td className="chk"><input type="checkbox" aria-label={`${dateLabel(day, locale)} ${r.rate_plan_name}`} checked={sel.has(r.id)} onChange={(e) => toggle([r.id], e.target.checked)} /></td>
                    <td data-l={t('rev.day')}>{i === 0 ? <b>{dateLabel(day, locale, { weekday: 'short', day: 'numeric', month: 'short' })}</b> : ''}<small className="muted block">{t('rev.leadDays', { n: r.inputs.lead_days })}</small></td>
                    <td data-l={t('rev.plan')}>{r.room_type_name}<small className="muted block">{r.rate_plan_name} · {r.rate_plan_code}</small></td>
                    <td data-l={t('rev.direction')}><Chip tone={r.direction === 'increase' ? 'green' : 'amber'}>{t(`rev.dir.${r.direction}`)}</Chip><small className="muted block">{t('rev.conf', { v: pct(r.confidence, locale) })}</small></td>
                    <td data-l={t('rev.why')} className="why">{r.reasons.map((code: string) => <span key={code} className="block">{t(`rev.r.${code}`, { ...r.inputs, occ: pct(r.inputs.occupancy, locale), med: r.inputs.competitor_median == null ? '–' : money(r.inputs.competitor_median, r.currency, locale), abs: Math.abs(r.inputs.vs_ly ?? 0), price: money(r.inputs.price, r.currency, locale) })}</span>)}</td>
                    <td data-l={t('rev.price')} className="num">{r.price_now == null ? '–' : money(r.price_now, r.currency, locale)}{r.price_now !== r.current_price && <small className="muted block">{t('rev.changed')}</small>}</td>
                    <td data-l={t('rev.compMedian')} className="num muted">{r.inputs.competitor_median == null ? '–' : money(r.inputs.competitor_median, r.currency, locale)}</td>
                    <td data-l={t('rev.newPrice')} className={'num ' + (pv?.bad ? 'neg' : '')}>{pv ? money(pv.p, r.currency, locale) : ''}{pv?.bad && <small className="block">{t(`rev.bad.${pv.bad}`)}</small>}</td>
                  </tr>
                );
              }))}
            </tbody>
          </table>
        </div>
      )}
      {sel.size > 0 && (
        <div className="card decide-bar" role="region" aria-label={t('rev.decide')}>
          <b>{t('rev.selected', { n: sel.size })}</b>
          {!dir && <span className="neg">{t('rev.mixed')}</span>}
          <div className="seg" role="group">
            <button className={mode === 'pct' ? 'on' : ''} aria-pressed={mode === 'pct'} onClick={() => setMode('pct')}>%</button>
            <button className={mode === 'price' ? 'on' : ''} aria-pressed={mode === 'price'} onClick={() => setMode('price')}>{t('rev.fixed')}</button>
          </div>
          <input inputMode="decimal" className="short" aria-label={t(mode === 'pct' ? 'rev.pctLabel' : 'rev.priceLabel')} placeholder={mode === 'pct' ? (dir === 'decrease' ? '-10' : '+10') : '0'} value={val} onChange={(e) => setVal(e.target.value)} />
          <input className="note" aria-label={t('rev.note')} placeholder={t('rev.notePh')} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
          <button className="primary" disabled={busy || !val || !Number.isFinite(num) || anyBad} onClick={() => decide('accept')}>{t('rev.apply')}</button>
          <button disabled={busy} onClick={() => decide('reject')}>{t('rev.reject')}</button>
          {errs && <span className="neg">{errs}</span>}
          <small className="muted full">{t('rev.applyNote')}</small>
        </div>
      )}
      <div className="notes"><p>{t('rev.rulesNote')}</p><p>{t('rev.engineNote')}</p></div>
      {done && done.length > 0 && (
        <details className="card decided">
          <summary><b>{t('rev.decided')}</b></summary>
          <ul>{done.slice(0, 30).map((r) => (
            <li key={r.id}><Chip tone={r.status === 'accepted' ? 'green' : 'slate'}>{t(`rev.st.${r.status}`)}</Chip> {dateLabel(r.day, locale)} · {r.room_type_name} {r.rate_plan_code} · {t(`rev.dir.${r.direction}`)}
              {r.applied_price != null && <> · {money(r.current_price, r.currency, locale)} → <b>{money(r.applied_price, r.currency, locale)}</b></>}
              {r.decision_note && <em className="muted"> · “{r.decision_note}”</em>}<small className="muted"> · {r.decided_by_name}</small></li>
          ))}</ul>
        </details>
      )}
    </>
  );
}

// ---------------------------------------------------------------- demand and pace
function Pace() {
  const { api, hotelId, today, t, locale, version, fail } = useApp();
  const [days, setDays] = useState(30);
  const [type, setType] = useState('');
  const [p, setP] = useState<any | null>(null);
  useEffect(() => { setP(null); api('GET', `/v1/hotels/${hotelId}/revenue/pace?from=${today}&days=${days}${type ? `&room_type_id=${type}` : ''}`).then(setP).catch(fail); }, [days, type, version]);
  if (!p) return <Empty>{t('common.loading')}</Empty>;
  const codes = [...new Set(p.days.flatMap((d: any) => Object.keys(d.prices)))] as string[];
  const max = Math.max(1, ...p.days.map((d: any) => Math.max(d.rooms, d.ly_sold ?? 0)));
  return (
    <>
      <div className="exp-bar">
        <select aria-label={t('rev.roomType')} value={type} onChange={(e) => setType(e.target.value)} className="auto">
          <option value="">{t('rev.allTypes')}</option>{p.types.map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
        <div className="seg" role="group">{[30, 60, 90].map((n) => <button key={n} className={days === n ? 'on' : ''} aria-pressed={days === n} onClick={() => setDays(n)}>{t('rev.nDays', { n })}</button>)}</div>
        <span className="muted">{p.has_history ? t('sum.legend') : t('rev.noHistory')}</span>
      </div>
      <div className="pace-strip" aria-hidden="true">
        {p.days.map((d: any) => (
          <div key={d.day} className="otb-bars" title={`${d.day}: ${d.sold}/${d.rooms}`}>
            <i className="cap" style={{ height: `${(d.rooms / max) * 100}%` }} /><i className="sold" style={{ height: `${(d.sold / max) * 100}%` }} />
            {d.ly_sold != null && <i className="ly" style={{ bottom: `${(d.ly_sold / max) * 100}%` }} />}
          </div>
        ))}
      </div>
      <div className="table-scroll">
        <table className="list stack pace">
          <thead><tr><th>{t('rev.day')}</th><th className="num">{t('rev.sold')}</th><th className="num">{t('rev.occ')}</th><th className="num">{t('rev.pickup')}</th><th className="num">{t('rev.ly')}</th>
            {codes.map((c) => <th key={c} className="num">{c}</th>)}<th className="num">{t('rev.compMedian')}</th><th>{t('rev.waiting')}</th></tr></thead>
          <tbody>
            {p.days.map((d: any) => {
              const wd = new Date(d.day + 'T00:00:00Z').getUTCDay();
              return (
                <tr key={d.day} className={wd === 5 || wd === 6 ? 'weekend' : ''}>
                  <td data-l={t('rev.day')}><b>{dateLabel(d.day, locale, { weekday: 'short', day: 'numeric', month: 'short' })}</b></td>
                  <td data-l={t('rev.sold')} className="num">{d.sold}/{d.rooms}</td>
                  <td data-l={t('rev.occ')} className="num">{pct(d.occupancy, locale)}</td>
                  <td data-l={t('rev.pickup')} className={'num ' + (d.pickup_7d > 0 ? 'pos' : 'muted')}>{d.pickup_7d > 0 ? `+${d.pickup_7d}` : '0'}</td>
                  <td data-l={t('rev.ly')} className={'num ' + (d.vs_ly == null ? 'muted' : d.vs_ly > 0 ? 'pos' : d.vs_ly < 0 ? 'neg' : '')}>{d.ly_sold == null ? '–' : `${d.ly_sold} (${signedInt(d.vs_ly)})`}</td>
                  {codes.map((c) => <td key={c} data-l={c} className="num">{d.prices[c] == null ? '–' : money(d.prices[c], d.currencies?.[c] ?? 'EUR', locale)}</td>)}
                  <td data-l={t('rev.compMedian')} className="num muted">{Object.entries(d.competitor_median).map(([cur, v]) => money(v as number, cur, locale)).join(' · ') || '–'}</td>
                  <td data-l={t('rev.waiting')}>{d.recommendations.increase && <Chip tone="green">↑ {d.recommendations.increase}</Chip>} {d.recommendations.decrease && <Chip tone="amber">↓ {d.recommendations.decrease}</Chip>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="notes"><p>{t('rev.paceNote')}</p></div>
    </>
  );
}

// ---------------------------------------------------------------- competitors (manual, CSV)
function Competitors() {
  const { api, hotelId, today, t, locale, version, changed, toast, fail } = useApp();
  const [d, setD] = useState<any | null>(null);
  const [from, setFrom] = useState(today);
  const [name, setName] = useState('');
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [csv, setCsv] = useState<ParsedCsv | null>(null);
  const [cur, setCur] = useState<'EUR' | 'TRY'>('EUR');
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const days = Array.from({ length: 14 }, (_, i) => addDays(from, i));
  useEffect(() => { api('GET', `/v1/hotels/${hotelId}/competitors?from=${from}&days=14`).then((x) => { setD(x); setEdits({}); }).catch(fail); }, [from, version]);
  if (!d) return <Empty>{t('common.loading')}</Empty>;
  const rate = (cid: string, day: string) => d.rates.find((r: any) => r.competitor_id === cid && r.day === day);
  const add = async () => { try { await api('POST', `/v1/hotels/${hotelId}/competitors`, { name: name.trim() }); setName(''); changed(); } catch (e) { fail(e); } };
  const patch = async (x: any, active: boolean) => { try { await api('PATCH', `/v1/hotels/${hotelId}/competitors/${x.id}`, { name: x.name, note: x.note, active }); changed(); } catch (e) { fail(e); } };
  // deleting removes the competitor's prices too: the first click asks, the second deletes (no browser dialog)
  const remove = async (x: any) => {
    if (confirmId !== x.id) { setConfirmId(x.id); return; }
    try { await api('DELETE', `/v1/hotels/${hotelId}/competitors/${x.id}`); setConfirmId(null); changed(); } catch (e) { fail(e); }
  };
  const save = async () => {
    const rows = Object.entries(edits).map(([k, v]) => { const [cid, day] = k.split('|'); const n = Number(v.replace(',', '.')); return { competitor_id: cid, day, price: v.trim() === '' ? null : n, currency: cur }; });
    if (rows.some((r) => r.price != null && !(r.price > 0))) { toast(t('rev.badPrice'), 'err'); return; }
    try { const r = await api('PUT', `/v1/hotels/${hotelId}/competitor-rates`, { rows, source: 'manual' }); toast(t('rev.compSaved', { n: r.saved + r.removed })); changed(); } catch (e) { fail(e); }
  };
  const upload = async (f: File) => setCsv(parseCompetitorCsv(await f.text(), cur));
  const importCsv = async () => {
    if (!csv) return;
    try { const r = await api('PUT', `/v1/hotels/${hotelId}/competitor-rates`, { rows: csv.rows, source: 'csv' }); toast(t('rev.csvDone', { n: r.saved, c: r.created })); setCsv(null); changed(); } catch (e) { fail(e); }
  };
  const template = () => {
    const names = d.competitors.filter((x: any) => x.active).map((x: any) => x.name);
    const lines = ['Rakip;Tarih;Fiyat;Para birimi', ...(names.length ? names : ['Örnek Otel']).flatMap((n: string) => days.slice(0, 7).map((day) => `${n};${day.split('-').reverse().join('.')};;${cur}`))];
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    a.download = 'rakip-fiyatlari.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const active = d.competitors.filter((x: any) => x.active);
  return (
    <>
      <p className="hint">{t('rev.compLead')}</p>
      <div className="exp-bar">
        <div className="toolbar">
          <button onClick={() => setFrom(addDays(from, -14))} aria-label={t('common.prev')}>‹</button>
          <b>{dateLabel(days[0], locale)} – {dateLabel(days[13], locale)}</b>
          <button onClick={() => setFrom(addDays(from, 14))} aria-label={t('common.next')}>›</button>
        </div>
        <select aria-label={t('fin.currency')} className="auto" value={cur} onChange={(e) => setCur(e.target.value as 'EUR' | 'TRY')}><option>EUR</option><option>TRY</option></select>
        <span className="grow" />
        <button onClick={template}>{t('rev.csvTemplate')}</button>
        <button onClick={() => file.current?.click()}>{t('rev.csvUpload')}</button>
        <input ref={file} type="file" hidden accept=".csv,text/csv" onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ''; }} />
      </div>
      {csv && (
        <div className={'card sheet-check ' + (csv.errors.length ? 'warn' : '')} role="status">
          <h2>{t('rev.csvRead', { n: csv.rows.length })}</h2>
          {csv.errors.length > 0 && <ul>{csv.errors.slice(0, 12).map((e, i) => <li key={i}>{t('rev.line', { n: e.line })} · {t(`err.${e.code}`, e.params)}</li>)}</ul>}
          <div className="row-actions"><button className="primary" disabled={!csv.rows.length} onClick={importCsv}>{t('rev.csvImport')}</button><button onClick={() => setCsv(null)}>{t('common.cancel')}</button></div>
        </div>
      )}
      {active.length === 0 ? <Empty>{t('rev.noComp')}</Empty> : (
        <div className="table-scroll">
          <table className="list comp-grid">
            <thead><tr><th>{t('rev.competitor')}</th>{days.map((day) => <th key={day} className="num">{dateLabel(day, locale, { weekday: 'narrow', day: 'numeric' })}</th>)}</tr></thead>
            <tbody>
              {active.map((x: any) => (
                <tr key={x.id}>
                  <td><b>{x.name}</b></td>
                  {days.map((day) => {
                    const k = `${x.id}|${day}`, r = rate(x.id, day);
                    return <td key={day} className="num"><input inputMode="decimal" aria-label={`${x.name} ${day}`} value={edits[k] ?? (r ? String(r.price) : '')} placeholder="–"
                      title={r ? `${r.currency} · ${r.source === 'csv' ? 'CSV' : t('rev.manual')}` : ''} onChange={(e) => setEdits({ ...edits, [k]: e.target.value })} /></td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {Object.keys(edits).length > 0 && <div className="row-actions"><button className="primary" onClick={save}>{t('common.save')}</button><button onClick={() => setEdits({})}>{t('common.cancel')}</button><span className="muted">{t('rev.emptyRemoves')}</span></div>}
      <div className="exp-add">
        <Field label={t('rev.addComp')}><input value={name} maxLength={80} placeholder={t('rev.compPh')} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && name.trim() && add()} /></Field>
        <button onClick={add} disabled={!name.trim()}>{t('common.add')}</button>
      </div>
      {d.competitors.length > 0 && (
        <ul className="comp-list">{d.competitors.map((x: any) => (
          <li key={x.id}><span className={x.active ? '' : 'muted'}>{x.name}</span>
            <button className="link" onClick={() => patch(x, !x.active)}>{t(x.active ? 'rev.pause' : 'rev.resume')}</button>
            <button className="link danger" onClick={() => remove(x)}>{t(confirmId === x.id ? 'rev.deleteSure' : 'rev.delete')}</button></li>
        ))}</ul>
      )}
      <div className="notes"><p>{t('rev.compNote')}</p></div>
    </>
  );
}

// ---------------------------------------------------------------- floor and ceiling (RV-05)
function Bounds() {
  const { api, hotelId, t, version, changed, toast, fail } = useApp();
  const [d, setD] = useState<any[] | null>(null);
  useEffect(() => { api('GET', `/v1/hotels/${hotelId}/revenue/bounds`).then((x) => setD(x.plans)).catch(fail); }, [version]);
  const save = async (p: any, floor: string, ceiling: string) => {
    const f = floor.trim() === '' ? null : Number(floor.replace(',', '.')), c = ceiling.trim() === '' ? null : Number(ceiling.replace(',', '.'));
    if (f === p.floor && c === p.ceiling) return;
    try { await api('PUT', `/v1/hotels/${hotelId}/rate-plans/${p.id}/bounds`, { floor: f, ceiling: c }); toast(t('rev.boundsSaved')); changed(); } catch (e) { fail(e); }
  };
  if (!d) return <Empty>{t('common.loading')}</Empty>;
  return (
    <>
      <p className="hint">{t('rev.boundsLead')}</p>
      <div className="table-scroll">
        <table className="list stack bounds">
          <thead><tr><th>{t('rev.plan')}</th><th className="num">{t('rev.floor')}</th><th className="num">{t('rev.ceiling')}</th></tr></thead>
          <tbody>{d.map((p) => <BoundRow key={p.id + version} p={p} onSave={save} t={t} />)}</tbody>
        </table>
      </div>
    </>
  );
}
function BoundRow({ p, onSave, t }: { p: any; onSave: (p: any, f: string, c: string) => void; t: (k: string) => string }) {
  const [f, setF] = useState(p.floor == null ? '' : String(p.floor));
  const [c, setC] = useState(p.ceiling == null ? '' : String(p.ceiling));
  const bad = f !== '' && c !== '' && Number(f.replace(',', '.')) > Number(c.replace(',', '.'));
  return (
    <tr className={bad ? 'bad' : ''}>
      <td data-l={t('rev.plan')}>{p.room_type}<small className="muted block">{p.name} · {p.code} · {p.currency}</small></td>
      <td data-l={t('rev.floor')} className="num"><input inputMode="decimal" aria-label={`${p.code} ${t('rev.floor')}`} value={f} placeholder="–" onChange={(e) => setF(e.target.value)} onBlur={() => !bad && onSave(p, f, c)} /></td>
      <td data-l={t('rev.ceiling')} className="num"><input inputMode="decimal" aria-label={`${p.code} ${t('rev.ceiling')}`} value={c} placeholder="–" onChange={(e) => setC(e.target.value)} onBlur={() => !bad && onSave(p, f, c)} />{bad && <small className="neg block">{t('rev.floorAbove')}</small>}</td>
    </tr>
  );
}

