/**
 * Revenue management (ADR-021): recommendations that say only which way (the owner writes the price), demand and pace,
 * competitor prices, price floor and ceiling. Nothing changes a price without someone pressing "apply".
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from './ctx.js';
import { Chip, Empty, Field } from './ui.js';
import { addDays, dateLabel, money } from './util.js';
import { parseCompetitorCsv, type ParsedCsv } from '../../../src/modules/revenue/csv.js';

type Tab = 'recs' | 'pace' | 'comp' | 'bounds' | 'auto';
const pct = (v: number | null | undefined, locale: string) => (v == null ? '–' : new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }).format(v));
const signedInt = (v: number | null | undefined) => (v == null ? '–' : v > 0 ? `+${v}` : String(v));

export function RevenuePage() {
  const { t } = useApp();
  const [tab, setTab] = useState<Tab>(() => (['recs', 'pace', 'comp', 'bounds', 'auto'].includes(location.hash.split('/')[1]) ? location.hash.split('/')[1] as Tab : 'recs'));
  const go = (x: Tab) => { setTab(x); history.replaceState(null, '', `#revenue/${x}`); };
  return (
    <section className="page">
      <header className="page-head"><h1>{t('rev.title')}</h1></header>
      <p className="lead">{t('rev.lead')}</p>
      <div className="tabs" role="tablist">
        {(['recs', 'pace', 'comp', 'bounds', 'auto'] as Tab[]).map((x) => <button key={x} role="tab" aria-selected={tab === x} className={tab === x ? 'on' : ''} onClick={() => go(x)}>{t(`rev.tab.${x}`)}</button>)}
      </div>
      {tab === 'recs' && <Recommendations />}
      {tab === 'pace' && <Pace />}
      {tab === 'comp' && <Competitors />}
      {tab === 'bounds' && <Bounds />}
      {tab === 'auto' && <AutoPricing go={go} />}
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
  const [run, setRun] = useState<any | null>(null);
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
    try {
      const r = await api('POST', `/v1/hotels/${hotelId}/revenue/recommendations/refresh`);
      setRun({ ...r, at: new Date() }); changed();
    } catch (e) { fail(e); }
  };
  const undo = async (id: string) => { try { await api('POST', `/v1/hotels/${hotelId}/revenue/recommendations/${id}/undo`); toast(t('auto.undoneOk')); changed(); } catch (e) { fail(e); } };
  if (!d) return <Empty>{t('common.loading')}</Empty>;
  return (
    <>
      <div className="exp-bar">
        <Chip tone="blue">{t('rev.rule')}</Chip>
        <span className="muted">{t('rev.stats', { p: d.stats.pending, a: d.stats.accepted, r: d.stats.rejected })}</span>
        <span className="grow" />
        <button className="primary" onClick={refresh}>{t('rev.refresh')}</button>
      </div>
      {run && (
        <div className="card run-result" role="status">
          <b>{t('rev.ran', { t: run.at.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }) })}</b>
          <span>{t('rev.refreshed', { n: run.pending, c: run.created, e: run.expired })}</span>
          {run.auto && (run.auto.applied > 0 || Object.keys(run.auto.reasons).length > 0) && (
            <span>{t('auto.appliedN', { n: run.auto.applied })}{Object.keys(run.auto.reasons).length > 0 && ' · ' + t('auto.waitingWhy', { list: Object.entries(run.auto.reasons).map(([k, n]) => `${t(`auto.why.${k}`)} ${n}`).join(', ') })}</span>
          )}
          <button className="icon" aria-label="×" onClick={() => setRun(null)}>×</button>
        </div>
      )}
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
            <li key={r.id}><Chip tone={r.status === 'accepted' ? 'green' : 'slate'}>{t(`rev.st.${r.status}`)}</Chip>{r.auto && <> <Chip tone="blue">{t('auto.chip')}</Chip></>}{r.undone_at && <> <Chip>{t('auto.undone')}</Chip></>} {dateLabel(r.day, locale)} · {r.room_type_name} {r.rate_plan_code} · {t(`rev.dir.${r.direction}`)}
              {r.applied_price != null && <> · {money(r.current_price, r.currency, locale)} → <b>{money(r.applied_price, r.currency, locale)}</b></>}
              {r.decision_note && r.decision_note !== 'auto' && <em className="muted"> · “{r.decision_note}”</em>}<small className="muted"> · {r.auto ? t('auto.byRule') : r.decided_by_name}</small>
              {r.status === 'accepted' && !r.undone_at && <button className="link" onClick={() => undo(r.id)}>{t('auto.undo')}</button>}</li>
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
  const [st, setSt] = useState<any | null>(null);
  const [scanning, setScanning] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const days = Array.from({ length: 14 }, (_, i) => addDays(from, i));
  useEffect(() => { api('GET', `/v1/hotels/${hotelId}/competitors?from=${from}&days=14`).then((x) => { setD(x); setEdits({}); }).catch(fail); }, [from, version]);
  useEffect(() => { api('GET', `/v1/hotels/${hotelId}/revenue/shop`).then(setSt).catch(() => setSt(null)); }, [version]);
  const scan = async () => {
    setScanning(true);
    try { const r = await api('POST', `/v1/hotels/${hotelId}/revenue/shop`); toast(t('shop.done', { n: r.rates, c: r.changed }) + (r.engine_ran ? ' · ' + t('shop.engineRan') : '')); changed(); }
    catch (e) { fail(e); } finally { setScanning(false); }
  };
  const schedule = async (v: string) => { try { setSt(await api('PUT', `/v1/hotels/${hotelId}/revenue/shop`, { every_hours: v ? Number(v) : null })); toast(t('auto.saved')); } catch (e) { fail(e); } };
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
      {st && (
        <div className={'card shop-bar ' + (st.connected ? '' : 'off')}>
          <div>
            <b>{st.connected ? t('shop.provider', { p: st.provider_name ?? st.provider }) : t('shop.noProvider')}</b>
            <small className="muted block">{st.last ? t(st.last.error ? 'shop.lastFailed' : 'shop.last', { t: new Date(st.last.started_at).toLocaleString(locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }), n: st.last.rates, c: st.last.changed }) : t('shop.never')}</small>
            <small className="muted block">{t('shop.age', { h: st.max_age_hours })}</small>
          </div>
          <label className="field compact"><span>{t('shop.every')}</span>
            <select value={st.every_hours ?? ''} disabled={!st.connected} onChange={(e) => schedule(e.target.value)}>
              <option value="">{t('shop.manualOnly')}</option>{[3, 6, 12, 24].map((h) => <option key={h} value={h}>{t('shop.hours', { h })}</option>)}
            </select>
          </label>
          <button className="primary" disabled={!st.connected || scanning || !active.length} onClick={scan}>{t(scanning ? 'shop.scanning' : 'shop.scan')}</button>
        </div>
      )}
      {/* stays on screen while the person scrolls down to the price table */}
      <div className="exp-bar comp-nav">
        <div className="toolbar">
          <button onClick={() => setFrom(addDays(from, -14))} aria-label={t('common.prev')}>‹</button>
          <b>{dateLabel(days[0], locale)} – {dateLabel(days[13], locale)}</b>
          <button onClick={() => setFrom(addDays(from, 14))} aria-label={t('common.next')}>›</button>
        </div>
        <button onClick={() => setFrom(today)} disabled={from === today}>{t('common.today')}</button>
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
      {active.length === 0 ? <Empty>{t('rev.noComp')}</Empty> : (<>
        <CompChart days={days} cur={cur} comps={active} rate={rate} ours={d.ours ?? []} />
        <div className="table-scroll">
          <table className="list comp-grid">
            <thead><tr><th>{t('rev.competitor')}</th>{days.map((day, k) => <th key={day} className={'num day-head' + (isWeekendNight(day) ? ' wknd' : '') + (k > 0 && day.endsWith('-01') ? ' month-start' : '')}>
              <small>{dateLabel(day, locale, { weekday: 'short' })}</small>{dayNum(day, k, locale)}</th>)}</tr></thead>
            <tbody>
              <tr className="ours-row">
                <td><b>{t('rev.ourPrice')}</b></td>
                {days.map((day) => { const o = (d.ours ?? []).find((x: any) => x.day === day); return <td key={day} className={'num' + (isWeekendNight(day) ? ' wknd' : '')}>{o ? (o.currency === cur ? Math.round(o.price) : <small title={o.currency}>{Math.round(o.price)} {o.currency}</small>) : '–'}</td>; })}
              </tr>
              {active.map((x: any) => (
                <tr key={x.id}>
                  <td><b>{x.name}</b></td>
                  {days.map((day) => {
                    const k = `${x.id}|${day}`, r = rate(x.id, day);
                    return <td key={day} className={'num' + (r?.old && edits[k] === undefined ? ' old' : '') + (isWeekendNight(day) ? ' wknd' : '')}><input inputMode="decimal" aria-label={`${x.name} ${day}`} value={edits[k] ?? (r ? String(r.price) : '')} placeholder="–"
                      title={r ? `${r.currency} · ${r.source === 'csv' ? 'CSV' : r.source === 'provider' ? t('shop.src') : t('rev.manual')} · ${new Date(r.entered_at).toLocaleString(locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}${r.old ? ' · ' + t('shop.old') : ''}` : ''} onChange={(e) => setEdits({ ...edits, [k]: e.target.value })} /></td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </>)}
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

// a hotel's weekend is the Friday and Saturday nights
const isWeekendNight = (day: string) => { const w = new Date(day + 'T00:00:00Z').getUTCDay(); return w === 5 || w === 6; };
// the day number, with the month on the first column and on the 1st, so a range across two months reads right ("1 Oca")
const dayNum = (day: string, k: number, locale: string) => (k === 0 || day.endsWith('-01') ? dateLabel(day, locale, { day: 'numeric', month: 'short' }) : dateLabel(day, locale, { day: 'numeric' }));
const COMP_COLORS = ['#e07a10', '#0f9488', '#9b4dca', '#c2410c', '#64748b', '#be185d'];

// competitor prices against ours, one line each; the median shows only from 3 competitors, where it means something
function CompChart({ days, cur, comps, rate, ours }: { days: string[]; cur: string; comps: any[]; rate: (cid: string, day: string) => any; ours: any[] }) {
  const { t, locale } = useApp();
  const [sel, setSel] = useState<number | null>(null);
  const priceOf = (r: any) => (r && r.currency === cur ? r.price as number : null);
  const series = comps.map((x, i) => ({ name: x.name, color: COMP_COLORS[i % COMP_COLORS.length], p: days.map((day) => priceOf(rate(x.id, day))) }));
  const us = days.map((day) => priceOf(ours.find((o) => o.day === day)));
  const median = days.map((_, i) => {
    const v = series.map((s) => s.p[i]).filter((x): x is number => x != null).sort((a, b) => a - b);
    if (v.length < 3) return null;
    return v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
  });
  const all = [...series.flatMap((s) => s.p), ...us].filter((x): x is number => x != null);
  if (!all.length) return <p className="hint">{t('rev.chartEmpty')}</p>;
  const pad = Math.max(5, (Math.max(...all) - Math.min(...all)) * 0.12);
  const lo = Math.max(0, Math.min(...all) - pad), hi = Math.max(...all) + pad;
  const W = 100 * days.length, H = 240;
  const X = (i: number) => 100 * i + 50, Y = (p: number) => ((hi - p) / (hi - lo)) * H;
  const path = (arr: (number | null)[]) => { let d = '', pen = false; arr.forEach((v, i) => { if (v == null) { pen = false; return; } d += `${pen ? 'L' : 'M'}${X(i)} ${Y(v).toFixed(1)} `; pen = true; }); return d.trim(); };
  const dots = (arr: (number | null)[]) => arr.map((v, i) => (v == null ? '' : `M${X(i)} ${Y(v).toFixed(1)} h0`)).join(' ');
  const step = (hi - lo) > 120 ? 40 : (hi - lo) > 60 ? 20 : 10;
  const ticks: number[] = []; for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) ticks.push(v);
  const fmt = (v: number | null) => (v == null ? '–' : `${Math.round(v)}`);
  const i = sel;
  return (
    <div className="card comp-chart">
      <div className="comp-legend">
        <span><i style={{ background: 'var(--blue)', height: 4 }} />{t('rev.ourPrice')}</span>
        {series.map((s) => <span key={s.name}><i style={{ background: s.color }} />{s.name}</span>)}
        {median.some((m) => m != null) && <span><i className="dash" />{t('rev.compMedian')}</span>}
        <span className="muted">{cur} · {t('rev.chartWeekend')}</span>
      </div>
      <div className="comp-plot">
        <div className="comp-y" aria-hidden="true">{ticks.map((v) => <span key={v} style={{ top: Y(v) }}>{v}</span>)}</div>
        <div className="comp-area" style={{ height: H }}>
          <div className="comp-cols" style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}>
            {days.map((day, k) => <button key={day} type="button" className={(isWeekendNight(day) ? 'wknd' : '') + (k === i ? ' on' : '')}
              aria-label={`${dateLabel(day, locale, { weekday: 'long', day: 'numeric', month: 'long' })}: ${t('rev.ourPrice')} ${fmt(us[k])}`}
              onMouseEnter={() => setSel(k)} onFocus={() => setSel(k)} onClick={() => setSel(k)} />)}
          </div>
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
            {ticks.map((v) => <line key={v} x1={0} x2={W} y1={Y(v)} y2={Y(v)} stroke="var(--line)" vectorEffect="non-scaling-stroke" />)}
            {series.map((s) => <path key={s.name} d={path(s.p)} fill="none" stroke={s.color} strokeWidth={1.75} vectorEffect="non-scaling-stroke" />)}
            {series.map((s) => <path key={s.name + 'd'} d={dots(s.p)} fill="none" stroke={s.color} strokeWidth={6} strokeLinecap="round" vectorEffect="non-scaling-stroke" />)}
            <path d={path(median)} fill="none" stroke="var(--mute)" strokeWidth={2} strokeDasharray="6 5" vectorEffect="non-scaling-stroke" />
            <path d={path(us)} fill="none" stroke="var(--blue)" strokeWidth={3.5} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
            <path d={dots(us)} fill="none" stroke="var(--blue)" strokeWidth={9} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
          </svg>
        </div>
      </div>
      <div className="comp-x" style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }} aria-hidden="true">
        {days.map((day, k) => <span key={day} className={(isWeekendNight(day) ? 'wknd' : '') + (k === i ? ' on' : '') + (k > 0 && day.endsWith('-01') ? ' month-start' : '')}><small>{dateLabel(day, locale, { weekday: 'short' })}</small>{dayNum(day, k, locale)}</span>)}
      </div>
      <p className="comp-sel" aria-live="polite">{i == null ? <span className="muted">{t('rev.chartHint')}</span> : (<>
        <b>{dateLabel(days[i], locale, { weekday: 'long', day: 'numeric', month: 'long' })}</b>
        <span style={{ color: 'var(--blue)' }}>{t('rev.ourPrice')} <b>{fmt(us[i])}</b></span>
        {series.map((s) => <span key={s.name}><i style={{ background: s.color }} />{s.name} <b>{fmt(s.p[i])}</b></span>)}
        {median[i] != null && <span>{t('rev.compMedian')} <b>{fmt(median[i])}</b></span>}
      </>)}</p>
    </div>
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
          <tbody>{d.map((p) => <BoundRow key={p.id} p={p} onSave={save} t={t} />)}</tbody>
        </table>
      </div>
    </>
  );
}
function BoundRow({ p, onSave, t }: { p: any; onSave: (p: any, f: string, c: string) => void; t: (k: string) => string }) {
  const [f, setF] = useState(p.floor == null ? '' : String(p.floor));
  const [c, setC] = useState(p.ceiling == null ? '' : String(p.ceiling));
  // keep what the person is typing; take the saved values only when they really change on the server
  useEffect(() => { setF(p.floor == null ? '' : String(p.floor)); }, [p.floor]);
  useEffect(() => { setC(p.ceiling == null ? '' : String(p.ceiling)); }, [p.ceiling]);
  const bad = f !== '' && c !== '' && Number(f.replace(',', '.')) > Number(c.replace(',', '.'));
  return (
    <tr className={bad ? 'bad' : ''}>
      <td data-l={t('rev.plan')}>{p.room_type}<small className="muted block">{p.name} · {p.code} · {p.currency}</small></td>
      <td data-l={t('rev.floor')} className="num"><input inputMode="decimal" aria-label={`${p.code} ${t('rev.floor')}`} value={f} placeholder="–" onChange={(e) => setF(e.target.value)} onBlur={() => !bad && onSave(p, f, c)} /></td>
      <td data-l={t('rev.ceiling')} className="num"><input inputMode="decimal" aria-label={`${p.code} ${t('rev.ceiling')}`} value={c} placeholder="–" onChange={(e) => setC(e.target.value)} onBlur={() => !bad && onSave(p, f, c)} />{bad && <small className="neg block">{t('rev.floorAbove')}</small>}</td>
    </tr>
  );
}


// ---------------------------------------------------------------- automatic pricing (ADR-022); the shown name comes from 'auto.name'
function AutoPricing({ go }: { go: (t: Tab) => void }) {
  const { api, hotelId, today, t, locale, version, changed, toast, fail } = useApp();
  const [o, setO] = useState<any | null>(null);
  const [plans, setPlans] = useState<any[]>([]);
  const [lk, setLk] = useState<any[]>([]);
  const [ex, setEx] = useState({ start_date: today, end_date: today, note: '' });
  const [lock, setLock] = useState({ plan: '', from: today, to: today });
  const [sure, setSure] = useState(false);
  useEffect(() => {
    api('GET', `/v1/hotels/${hotelId}/revenue/auto`).then(setO).catch(fail);
    api('GET', `/v1/hotels/${hotelId}/revenue/bounds`).then((x) => { setPlans(x.plans); setLock((l) => ({ ...l, plan: l.plan || x.plans[0]?.id || '' })); }).catch(() => {});
    api('GET', `/v1/hotels/${hotelId}/revenue/locks?from=${today}&days=180`).then((x) => setLk(x.locks)).catch(() => {});
  }, [version]);
  if (!o) return <Empty>{t('common.loading')}</Empty>;
  const s = o.settings;
  const save = async (patch: Record<string, unknown>) => {
    try { setO(await api('PUT', `/v1/hotels/${hotelId}/revenue/auto`, patch)); toast(t('auto.saved')); setSure(false); changed(); } catch (e) { fail(e); }
  };
  const num = (k: string, v: string, scale = 1) => { const n = Number(v.replace(',', '.')) / scale; if (Number.isFinite(n) && n !== s[k]) save({ [k]: n }); };
  const days = (from: string, to: string) => { const out: string[] = []; for (let d = from; d <= to && out.length < 400; d = addDays(d, 1)) out.push(d); return out; };
  const planName = (id: string) => { const p = plans.find((x) => x.id === id); return p ? `${p.room_type} · ${p.code}` : id; };
  const r = o.readiness;
  return (
    <>
      <div className={'card auto-head ' + (s.auto_apply ? 'on' : '')}>
        <div>
          <h2>{t('auto.name')} <Chip tone={s.auto_apply ? 'green' : 'slate'}>{t(s.auto_apply ? 'auto.on' : 'auto.off')}</Chip></h2>
          <p className="hint">{t('auto.lead', { up: s.step_up_pct, down: s.step_down_pct })}</p>
          <p>{r.decided ? t('auto.readiness', { p: pct(r.agreement, locale), n: r.decided }) : t('auto.readinessNone')}</p>
          {o.last_30_days.applied + o.last_30_days.undone > 0 && <p className="muted">{t('auto.last30', { a: o.last_30_days.applied, u: o.last_30_days.undone })}</p>}
        </div>
        <div className="auto-switch">
          {s.auto_apply
            ? <button onClick={() => save({ auto_apply: false })}>{t('auto.turnOff')}</button>
            : sure ? <><button className="primary" onClick={() => save({ auto_apply: true })}>{t('auto.confirmOn')}</button><button onClick={() => setSure(false)}>{t('common.cancel')}</button></>
              : <button className="primary" onClick={() => setSure(true)}>{t('auto.turnOn')}</button>}
          {sure && <small className="muted">{t('auto.sure')}</small>}
        </div>
      </div>
      {o.plans_without_bounds.length > 0 && (
        <p className="warn-box">{t('auto.noBounds', { list: o.plans_without_bounds.map((p: any) => `${p.room_type} ${p.code}`).join(', ') })} <button className="link" onClick={() => go('bounds')}>{t('auto.setBounds')}</button></p>
      )}

      <section className="card">
        <h2>{t('auto.rules')}</h2>
        <div className="thr-fields">
          <label><span>{t('auto.stepUp')}</span><input type="number" min={0.5} max={30} step={0.5} defaultValue={s.step_up_pct} key={'u' + s.step_up_pct} onBlur={(e) => num('step_up_pct', e.target.value)} /><small>%</small></label>
          <label><span>{t('auto.stepDown')}</span><input type="number" min={0.5} max={30} step={0.5} defaultValue={s.step_down_pct} key={'d' + s.step_down_pct} onBlur={(e) => num('step_down_pct', e.target.value)} /><small>%</small></label>
          <label><span>{t('auto.minChange')}</span><input type="number" min={0} step={1} defaultValue={s.min_change} key={'m' + s.min_change} onBlur={(e) => num('min_change', e.target.value)} /><small>{t('auto.unitMoney')}</small></label>
          <label><span>{t('auto.minConf')}</span><input type="number" min={50} max={90} step={5} defaultValue={Math.round(s.min_confidence * 100)} key={'c' + s.min_confidence} onBlur={(e) => num('min_confidence', e.target.value, 100)} /><small>%</small></label>
          <label><span>{t('auto.skipDays')}</span><input type="number" min={0} max={30} step={1} defaultValue={s.skip_days} key={'s' + s.skip_days} onBlur={(e) => num('skip_days', e.target.value)} /><small>{t('unit.days')}</small></label>
        </div>
        <p className="hint">{t('auto.rulesNote')}</p>
      </section>

      <div className="sum-grid">
        <section className="card">
          <h2>{t('auto.exclusions')}</h2>
          <p className="hint">{t('auto.exclusionsLead')}</p>
          {o.exclusions.length === 0 ? <p className="muted">{t('auto.noExclusions')}</p> : (
            <ul className="plain">{o.exclusions.map((x: any) => (
              <li key={x.id}>{dateLabel(x.start_date, locale)} – {dateLabel(x.end_date, locale)}{x.note && <em className="muted"> · {x.note}</em>}
                <button className="link danger" onClick={async () => { try { await api('DELETE', `/v1/hotels/${hotelId}/revenue/exclusions/${x.id}`); changed(); } catch (e) { fail(e); } }}>{t('rev.delete')}</button></li>
            ))}</ul>
          )}
          <div className="inline-form">
            <input type="date" aria-label={t('auto.from')} value={ex.start_date} onChange={(e) => setEx({ ...ex, start_date: e.target.value, end_date: ex.end_date < e.target.value ? e.target.value : ex.end_date })} />
            <input type="date" aria-label={t('auto.to')} value={ex.end_date} min={ex.start_date} onChange={(e) => setEx({ ...ex, end_date: e.target.value })} />
            <input aria-label={t('rev.note')} placeholder={t('auto.exPh')} maxLength={120} value={ex.note} onChange={(e) => setEx({ ...ex, note: e.target.value })} />
            <button onClick={async () => { try { await api('POST', `/v1/hotels/${hotelId}/revenue/exclusions`, { ...ex, note: ex.note || undefined }); setEx({ ...ex, note: '' }); changed(); } catch (e) { fail(e); } }}>{t('common.add')}</button>
          </div>
        </section>
        <section className="card">
          <h2>{t('auto.locks')}</h2>
          <p className="hint">{t('auto.locksLead')}</p>
          <div className="inline-form">
            <select aria-label={t('rev.plan')} value={lock.plan} onChange={(e) => setLock({ ...lock, plan: e.target.value })}>{plans.map((p) => <option key={p.id} value={p.id}>{p.room_type} · {p.code}</option>)}</select>
            <input type="date" aria-label={t('auto.from')} value={lock.from} onChange={(e) => setLock({ ...lock, from: e.target.value, to: lock.to < e.target.value ? e.target.value : lock.to })} />
            <input type="date" aria-label={t('auto.to')} value={lock.to} min={lock.from} onChange={(e) => setLock({ ...lock, to: e.target.value })} />
            {[true, false].map((on) => <button key={String(on)} disabled={!lock.plan} onClick={async () => {
              try { await api('PUT', `/v1/hotels/${hotelId}/revenue/locks`, { rate_plan_id: lock.plan, days: days(lock.from, lock.to), locked: on }); toast(t(on ? 'auto.locked' : 'auto.unlocked')); changed(); } catch (e) { fail(e); }
            }}>{t(on ? 'auto.lock' : 'auto.unlock')}</button>)}
          </div>
          {lk.length > 0 && <ul className="plain">{Object.entries(lk.reduce((m: Record<string, string[]>, x: any) => ({ ...m, [x.rate_plan_id]: [...(m[x.rate_plan_id] ?? []), x.day] }), {})).map(([id, ds]) => (
            <li key={id}><b>{planName(id)}</b>: {(ds as string[]).slice(0, 8).map((d) => dateLabel(d, locale)).join(', ')}{(ds as string[]).length > 8 ? ` +${(ds as string[]).length - 8}` : ''}</li>
          ))}</ul>}
        </section>
      </div>
      <div className="notes"><p>{t('auto.compare')}</p></div>
    </>
  );
}
