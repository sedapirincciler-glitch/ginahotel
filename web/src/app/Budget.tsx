/**
 * Budget screen (K-01: in-app form and Excel edit the same draft; K-02: every value carries its source).
 * Start from last year's PMS data (budget suggestion), an empty draft or an Excel file; the result is recalculated live
 * with the same calculation the server stores. Approve locks the budget (owner); a change after that opens a revision.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import readXlsxFile from 'read-excel-file/browser';
import writeXlsxFile from 'write-excel-file/browser';
import { useApp } from './ctx.js';
import { Chip, Empty, Field, Modal } from './ui.js';
import { money } from './util.js';
import { parseGirdiler, writeGirdiler, type ParsedExcel } from '../../../src/modules/budget/excel.js';

type Cur = 'EUR' | 'TRY';
type Src = { src: 'pms' | 'suggestion' | 'user' | 'excel'; by?: string; was?: number | string | null; was_src?: Src['src'] };
interface Month { open_days: number; closed_room_nights: number; occupancy: number; adr: number; other_revenue: number; fx_rate: number | null }
interface Expense { category: string; behavior: 'fixed' | 'variable'; currency: Cur; monthly: number | number[] }
interface Draft {
  adr_currency: Cur;
  months: Month[];
  channels: { name: string; share: number; commission: number }[];
  expenses: Expense[];
  sources: Record<string, Src>;
  assumptions: { adr_change?: number; occupancy_change_pts?: number; profit_target?: number | null };
}

const CATEGORIES = ['Housekeeping personeli', 'Temizlik malzemesi ve çamaşır', 'Enerji ve su', 'Kira / bina', 'Bakım ve onarım',
  'Self-servis giriş ve check-in hizmetleri', 'Yazılım ve abonelikler', 'Pazarlama', 'Sigorta', 'Muhasebe ve danışmanlık', 'Vergiler ve harçlar', 'Diğer'];
const r2 = (n: number) => Math.round(n * 100) / 100;
const pct = (v: number | null | undefined, dp = 1) => (v == null ? '–' : `%${(v * 100).toFixed(dp).replace('.', ',')}`);
const emptyMonth = (): Month => ({ open_days: 0, closed_room_nights: 0, occupancy: 0, adr: 0, other_revenue: 0, fx_rate: null });
const toNum = (s: string) => { const n = Number(String(s).replace(/\s/g, '').replace(',', '.')); return Number.isFinite(n) ? n : 0; };

function draftFrom(input: any): Draft {
  return {
    adr_currency: input.hotel?.adr_currency ?? input.adr_currency ?? 'EUR',
    months: (input.months as any[]).map((m) => ({ ...emptyMonth(), ...m, occupancy: m.occupancy > 1 ? m.occupancy / 100 : m.occupancy ?? 0, fx_rate: m.fx_rate ?? null })),
    channels: input.channels ?? [],
    expenses: (input.expenses ?? []).map((e: any) => ({ behavior: 'fixed', currency: 'EUR', ...e })),
    sources: input.sources ?? {},
    assumptions: input.assumptions ?? {},
  };
}

export function Budget() {
  const { api, hotelId, today, t, locale, version, changed, toast, fail, userName } = useApp();
  const thisYear = Number(today.slice(0, 4));
  const [year, setYear] = useState(Number(today.slice(5, 7)) >= 9 ? thisYear + 1 : thisYear);
  const [sugg, setSugg] = useState<any | null>(null);
  const [budget, setBudget] = useState<any | null | undefined>(undefined); // undefined = loading, null = none
  const [draft, setDraft] = useState<Draft | null>(null);
  const [dirty, setDirty] = useState(false);
  const [calc, setCalc] = useState<any | null>(null);
  const [calcErr, setCalcErr] = useState<string | null>(null);
  const [excel, setExcel] = useState<ParsedExcel | null>(null);
  const [revision, setRevision] = useState(false);
  const [openRow, setOpenRow] = useState<number | null>(null);
  const file = useRef<HTMLInputElement>(null);

  const load = async () => {
    setBudget(undefined); setDraft(null); setCalc(null); setDirty(false);
    try {
      const [s, l] = await Promise.all([api('GET', `/v1/hotels/${hotelId}/budget-suggestion?year=${year}`), api('GET', `/v1/hotels/${hotelId}/budgets`)]);
      setSugg(s);
      const b = l.budgets.find((x: any) => x.year === year);
      if (!b) { setBudget(null); return; }
      const full = await api('GET', `/v1/budgets/${b.id}`);
      setBudget(full); setDraft(draftFrom(full.active_version.input));
    } catch (e) { fail(e); }
  };
  useEffect(() => { load(); }, [year, version]);

  const hotel = sugg?.hotel;
  const cur: Cur = hotel?.reporting_currency ?? 'EUR';
  const locked = budget?.active_version?.status === 'approved';
  const needFx = !!draft && (draft.adr_currency !== cur || draft.expenses.some((e) => e.currency !== cur));

  // live calculation, same rules as the saved result
  useEffect(() => {
    if (!draft || !hotel) return;
    const h = setTimeout(async () => {
      try {
        const body = { hotel: { name: hotel.name, year, room_count: hotel.room_count, reporting_currency: cur, adr_currency: draft.adr_currency }, months: draft.months.map((m) => ({ ...m, fx_rate: needFx ? m.fx_rate : null })), channels: draft.channels, expenses: draft.expenses };
        setCalc(await api('POST', '/v1/budgets/calculate', body)); setCalcErr(null);
      } catch (e: any) { setCalcErr(e?.message ?? String(e)); }
    }, 250);
    return () => clearTimeout(h);
  }, [draft, hotel]);

  const set = (fn: (d: Draft) => void) => setDraft((d) => { if (!d) return d; const n: Draft = structuredClone(d); fn(n); return n; });
  /** K-02: a typed value becomes the user's; the first suggested value it replaced is kept */
  const edit = (path: string, apply: (d: Draft) => void, oldValue: unknown) => {
    set((d) => {
      apply(d);
      const prev = d.sources[path];
      d.sources[path] = prev && (prev.src === 'pms' || prev.src === 'suggestion') ? { src: 'user', by: userName, was: oldValue as number, was_src: prev.src }
        : prev?.was !== undefined ? { ...prev, src: 'user', by: userName } : { src: 'user', by: userName };
    });
    setDirty(true);
  };

  const startFromSuggestion = () => {
    const d: Draft = { adr_currency: cur, months: [], channels: [], expenses: [], sources: {}, assumptions: { adr_change: 0, occupancy_change_pts: 0, profit_target: null } };
    d.months = sugg.months.map((m: any, i: number) => {
      if (m.source !== 'pms') return emptyMonth();
      for (const f of ['open_days', 'occupancy', 'adr']) d.sources[`months.${i}.${f}`] = { src: 'pms' };
      return { ...emptyMonth(), open_days: m.open_days, closed_room_nights: m.closed_room_nights ?? 0, occupancy: Math.round((m.occupancy ?? 0) * 1000) / 1000, adr: Math.round(m.adr ?? 0) };
    });
    d.channels = sugg.channels.map((c: any, i: number) => { d.sources[`channels.${i}`] = { src: 'pms' }; return { name: c.name, share: c.share ?? 0, commission: c.commission ?? 0 }; });
    setDraft(d); setDirty(true);
  };
  const startEmpty = () => { setDraft({ adr_currency: cur, months: Array.from({ length: 12 }, emptyMonth), channels: [{ name: 'Direkt', share: 1, commission: 0 }], expenses: [], sources: {}, assumptions: {} }); setDirty(true); };

  /** Assumption levers apply to values that still come from the PMS (typed values are left alone) */
  const applyLevers = () => set((d) => {
    const a = d.assumptions;
    sugg.months.forEach((m: any, i: number) => {
      if (m.source !== 'pms') return;
      if (d.sources[`months.${i}.adr`]?.src === 'pms') d.months[i].adr = Math.round(m.adr * (1 + (a.adr_change ?? 0)));
      if (d.sources[`months.${i}.occupancy`]?.src === 'pms') d.months[i].occupancy = Math.min(1, Math.max(0, r2((m.occupancy ?? 0) + (a.occupancy_change_pts ?? 0) / 100) ));
    });
  });

  const save = async () => {
    if (!draft) return;
    const body = { adr_currency: draft.adr_currency, months: draft.months.map((m) => ({ ...m, fx_rate: needFx ? m.fx_rate : null })), channels: draft.channels, expenses: draft.expenses, sources: draft.sources, assumptions: draft.assumptions };
    try {
      const r = budget ? await api('PUT', `/v1/budgets/${budget.id}`, body) : await api('POST', `/v1/hotels/${hotelId}/budgets`, { year, ...body });
      setBudget(r); setDirty(false); toast(t('bud.saved')); changed();
    } catch (e) { fail(e); }
  };
  const approve = async () => { try { setBudget(await api('POST', `/v1/budgets/${budget.id}/approve`)); toast(t('bud.approvedToast')); changed(); } catch (e) { fail(e); } };

  const download = async () => {
    if (!draft || !hotel) return;
    const rows = writeGirdiler({ name: hotel.name, year, room_count: hotel.room_count, reporting_currency: cur }, draft,
      { version: budget?.active_version?.number ?? 1, status: locked ? 'Onaylandı' : 'Taslak', by: userName, date: today });
    await writeXlsxFile([{ sheet: 'Girdiler', data: rows as any }]).toFile(`${hotel.name.replace(/[^\p{L}\p{N} _-]/gu, '')} ${year} Butce.xlsx`);
  };
  const upload = async (f: File) => {
    try { setExcel(parseGirdiler(await readXlsxFile(f) as any)); }
    catch { setExcel({ body: { months: [] }, hotel: {}, errors: [{ code: 'xl_unreadable' }], warnings: [] }); }
  };
  const importExcel = () => {
    if (!excel) return;
    const base = draft;
    const d = draftFrom({ ...excel.body, adr_currency: excel.body.adr_currency ?? cur });
    d.assumptions = base?.assumptions ?? {};
    d.sources = { ...(base?.sources ?? {}) };
    d.months.forEach((m, i) => (['open_days', 'occupancy', 'adr', 'closed_room_nights', 'other_revenue', 'fx_rate'] as const).forEach((f) => {
      const was = base?.months[i]?.[f];
      if (was !== m[f]) d.sources[`months.${i}.${f}`] = { src: 'excel', by: userName, ...(was != null ? { was, was_src: base?.sources[`months.${i}.${f}`]?.src } : {}) };
    }));
    setDraft(d); setDirty(true); setExcel(null); toast(t('bud.imported'));
  };

  const L = calc?.lines ?? {};
  const y = (k: string) => L[k]?.year ?? null;
  const mon = (k: string, i: number) => L[k]?.months?.[i] ?? null;
  const monthName = (i: number) => new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(year, i, 1)));

  const checks = useMemo(() => {
    if (!draft || !calc) return [];
    const out: { tone: 'amber' | 'green' | 'red'; text: string }[] = [];
    draft.months.forEach((m, i) => { if (m.open_days > 0 && m.occupancy > 0.95) out.push({ tone: 'amber', text: t('bud.chk.occ', { m: monthName(i) }) }); });
    let prev: number | null = null;
    draft.months.forEach((m, i) => { if (m.open_days > 0 && m.adr > 0) { if (prev && (m.adr < prev * 0.5 || m.adr > prev * 1.5)) out.push({ tone: 'amber', text: t('bud.chk.adr', { m: monthName(i) }) }); prev = m.adr; } });
    draft.months.forEach((m, i) => { const p = mon('RES_GROSS_PROFIT', i); if (m.open_days > 0 && p != null && p < 0) out.push({ tone: 'red', text: t('bud.chk.loss', { m: monthName(i) }) }); });
    const share = draft.channels.reduce((s, c) => s + c.share, 0);
    if (draft.channels.length && Math.abs(share - 1) > 0.005) out.push({ tone: 'red', text: t('bud.chk.share', { p: Math.round(share * 1000) / 10 }) });
    if (!draft.expenses.length) out.push({ tone: 'amber', text: t('bud.chk.noExpenses') });
    if (!out.length) out.push({ tone: 'green', text: t('bud.chk.ok') });
    return out;
  }, [draft, calc]);

  const chip = (path: string) => {
    const s = draft?.sources[path];
    if (!s) return null;
    const label = s.src === 'pms' ? 'PMS' : s.src === 'suggestion' ? t('bud.src.suggestion') : s.src === 'excel' ? 'Excel' : s.by ?? t('bud.src.user');
    const title = s.was != null ? t('bud.src.was', { v: s.was, s: s.was_src === 'pms' ? 'PMS' : t('bud.src.suggestion') }) : undefined;
    return <span className={'src ' + s.src} title={title}>{label}</span>;
  };

  if (budget === undefined) return <section className="page"><Empty>{t('common.loading')}</Empty></section>;

  return (
    <section className="page budget">
      <header className="page-head">
        <div>
          <h1>{t('bud.title', { y: year })}</h1>
          {budget && <span className="hint">{t(locked ? 'bud.statusApproved' : 'bud.statusDraft', { n: budget.active_version.number, by: budget.active_version.approved_by ?? '' })}</span>}
        </div>
        <div className="toolbar">
          <button onClick={() => setYear(year - 1)} aria-label={t('common.prev')}>‹</button>
          <b className="year">{year}</b>
          <button onClick={() => setYear(year + 1)} aria-label={t('common.next')}>›</button>
        </div>
      </header>
      <input ref={file} type="file" accept=".xlsx" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ''; }} />

      {!draft ? (
        <div className="start-grid">
          <button className="start" disabled={!sugg?.has_history} onClick={startFromSuggestion}>
            <b>{t('bud.start.pms')}</b><span>{sugg?.has_history ? t('bud.start.pmsHint', { y: year - 1 }) : t('bud.start.noHistory', { y: year - 1 })}</span>
          </button>
          <button className="start" onClick={() => file.current?.click()}><b>{t('bud.start.excel')}</b><span>{t('bud.start.excelHint')}</span></button>
          <button className="start" onClick={startEmpty}><b>{t('bud.start.empty')}</b><span>{t('bud.start.emptyHint')}</span></button>
        </div>
      ) : (
        <>
          <div className="toolbar bud-actions">
            {!locked && <button className="primary" disabled={!dirty} onClick={save}>{t(budget ? 'bud.save' : 'bud.create')}</button>}
            {budget && !locked && <button disabled={dirty} onClick={approve} title={dirty ? t('bud.saveFirst') : undefined}>{t('bud.approve')}</button>}
            {locked && <button className="primary" onClick={() => setRevision(true)}>{t('bud.revise')}</button>}
            {!locked && <button onClick={() => file.current?.click()}>{t('bud.uploadExcel')}</button>}
            <button onClick={download}>{t('bud.downloadExcel')}</button>
            {dirty && <span className="unsaved">{t('bud.unsaved')}</span>}
          </div>
          {locked && <p className="note banner">{t('bud.lockedNote')}</p>}
          <div className="legend src-legend">
            <span>{t('bud.src.title')}</span>
            <span><span className="src pms">PMS</span>{t('bud.src.pmsHint')}</span>
            <span><span className="src excel">Excel</span>{t('bud.src.excelHint')}</span>
            <span><span className="src user">{userName ?? t('bud.src.user')}</span>{t('bud.src.userHint')}</span>
          </div>

          <div className="bud-layout">
            <div className="bud-main">
              <fieldset className="card" disabled={locked}>
                <legend>{t('bud.assumptions')}</legend>
                <div className="form-grid four">
                  <Field label={t('bud.adrChange')}><input inputMode="decimal" value={r2((draft.assumptions.adr_change ?? 0) * 100)} onChange={(e) => { set((d) => { d.assumptions.adr_change = toNum(e.target.value) / 100; }); setDirty(true); }} /></Field>
                  <Field label={t('bud.occChange')}><input inputMode="decimal" value={draft.assumptions.occupancy_change_pts ?? 0} onChange={(e) => { set((d) => { d.assumptions.occupancy_change_pts = toNum(e.target.value); }); setDirty(true); }} /></Field>
                  <Field label={t('bud.adrCurrency')}><select value={draft.adr_currency} onChange={(e) => { set((d) => { d.adr_currency = e.target.value as Cur; }); setDirty(true); }}><option>EUR</option><option>TRY</option></select></Field>
                  <Field label={"\u00a0"}><button type="button" disabled={!sugg?.has_history} onClick={() => { applyLevers(); setDirty(true); }}>{t('bud.applyLevers')}</button></Field>
                </div>
                <p className="hint">{t('bud.leverHint', { y: year - 1 })}</p>
              </fieldset>

              <fieldset className="card" disabled={locked}>
                <legend>{t('bud.rooms', { n: hotel?.room_count ?? '–' })}</legend>
                <div className="table-scroll">
                  <table className="bud-table">
                    <thead><tr>
                      <th>{t('perf.month')}</th><th className="num">{t('bud.openDays')}</th><th className="num">{t('bud.closedRn')}</th>
                      <th className="num">{t('perf.occupancy')}</th><th className="num">ADR ({draft.adr_currency})</th><th className="num">{t('bud.otherRev')}</th>
                      {needFx && <th className="num">{t('bud.fx')}</th>}
<th className="num">{t('perf.soldRn')}</th><th className="num">{t('perf.revenue')}</th><th>{t('bud.source')}</th>
                    </tr></thead>
                    <tbody>
                      {draft.months.map((m, i) => (
                        <tr key={i} className={m.open_days ? '' : 'closed'}>
                          <td><b>{monthName(i)}</b></td>
                          <td className="num"><input className="cell" inputMode="numeric" value={m.open_days} onChange={(e) => edit(`months.${i}.open_days`, (d) => { d.months[i].open_days = Math.max(0, Math.min(31, Math.round(toNum(e.target.value)))); }, m.open_days)} aria-label={`${monthName(i)} ${t('bud.openDays')}`} /></td>
                          <td className="num"><input className="cell" inputMode="numeric" value={m.closed_room_nights} onChange={(e) => edit(`months.${i}.closed_room_nights`, (d) => { d.months[i].closed_room_nights = Math.max(0, toNum(e.target.value)); }, m.closed_room_nights)} aria-label={`${monthName(i)} ${t('bud.closedRn')}`} /></td>
                          <td className="num"><input className="cell" inputMode="decimal" value={r2(m.occupancy * 100)} onChange={(e) => edit(`months.${i}.occupancy`, (d) => { d.months[i].occupancy = Math.max(0, Math.min(100, toNum(e.target.value))) / 100; }, m.occupancy)} aria-label={`${monthName(i)} ${t('perf.occupancy')}`} /></td>
                          <td className="num"><input className="cell" inputMode="decimal" value={m.adr} onChange={(e) => edit(`months.${i}.adr`, (d) => { d.months[i].adr = Math.max(0, toNum(e.target.value)); }, m.adr)} aria-label={`${monthName(i)} ADR`} /></td>
                          <td className="num"><input className="cell" inputMode="decimal" value={m.other_revenue} onChange={(e) => edit(`months.${i}.other_revenue`, (d) => { d.months[i].other_revenue = toNum(e.target.value); }, m.other_revenue)} aria-label={`${monthName(i)} ${t('bud.otherRev')}`} /></td>
                          {needFx && <td className="num"><input className="cell" inputMode="decimal" value={m.fx_rate ?? ''} onChange={(e) => edit(`months.${i}.fx_rate`, (d) => { d.months[i].fx_rate = e.target.value === '' ? null : toNum(e.target.value); }, m.fx_rate)} aria-label={`${monthName(i)} ${t('bud.fx')}`} /></td>}
                          <td className="num" title={t('bud.availTitle', { n: mon('CAP_AVAILABLE_RN', i) ?? 0 })}>{mon('CAP_SOLD_RN', i) ?? '–'}</td>
                          <td className="num">{money(mon('R01', i), cur, locale)}</td>
                          <td className="srcs">{draft.sources[`months.${i}.occupancy`]?.src === draft.sources[`months.${i}.adr`]?.src && draft.sources[`months.${i}.occupancy`]?.by === draft.sources[`months.${i}.adr`]?.by ? chip(`months.${i}.adr`) : <>{chip(`months.${i}.occupancy`)}{chip(`months.${i}.adr`)}</>}</td>
                        </tr>
                      ))}
                      <tr className="total">
                        <td>{t('bud.year')}</td><td className="num">{y('CAP_OPEN_DAYS') ?? '–'}</td><td className="num">{y('CAP_CLOSED_RN') ?? '–'}</td>
                        <td className="num">{pct(y('KPI_OCCUPANCY'))}</td><td className="num">{money(y('KPI_ADR'), cur, locale)}</td><td className="num">{money(y('R03'), cur, locale)}</td>
                        {needFx && <td></td>}
<td className="num">{y('CAP_SOLD_RN') ?? '–'}</td><td className="num">{money(y('R01'), cur, locale)}</td><td></td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <p className="hint">{t('bud.tableHint')}</p>
              </fieldset>

              <fieldset className="card" disabled={locked}>
                <legend>{t('bud.channels')}</legend>
                <table className="bud-table">
                  <thead><tr><th>{t('common.channel')}</th><th className="num">{t('bud.share')}</th><th className="num">{t('bud.commission')}</th><th>{t('bud.source')}</th><th></th></tr></thead>
                  <tbody>
                    {draft.channels.map((c, i) => (
                      <tr key={i}>
                        <td><input value={c.name} onChange={(e) => edit(`channels.${i}`, (d) => { d.channels[i].name = e.target.value; }, c.name)} aria-label={t('common.channel')} /></td>
                        <td className="num"><input className="cell" value={r2(c.share * 100)} onChange={(e) => edit(`channels.${i}`, (d) => { d.channels[i].share = toNum(e.target.value) / 100; }, c.share)} aria-label={t('bud.share')} /></td>
                        <td className="num"><input className="cell" value={r2(c.commission * 100)} onChange={(e) => edit(`channels.${i}`, (d) => { d.channels[i].commission = toNum(e.target.value) / 100; }, c.commission)} aria-label={t('bud.commission')} /></td>
                        <td className="srcs">{chip(`channels.${i}`)}</td>
                        <td><button type="button" className="link danger" onClick={() => { set((d) => { d.channels.splice(i, 1); }); setDirty(true); }}>{t('bud.remove')}</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <button type="button" onClick={() => { set((d) => { d.channels.push({ name: '', share: 0, commission: 0 }); }); setDirty(true); }}>{t('bud.addChannel')}</button>
                <p className="hint">{t('bud.channelHint', { c: money(-(y('R02') ?? 0), cur, locale) })}</p>
              </fieldset>

              <fieldset className="card" disabled={locked}>
                <legend>{t('bud.expenses')}</legend>
                <datalist id="bud-cats">{CATEGORIES.map((c) => <option key={c} value={c} />)}</datalist>
                <div className="table-scroll">
                  <table className="bud-table">
                    <thead><tr><th>{t('bud.category')}</th><th>{t('bud.behavior')}</th><th>{t('bud.currency')}</th><th className="num">{t('bud.amount')}</th><th className="num">{t('bud.yearCur', { c: cur })}</th><th></th></tr></thead>
                    <tbody>
                      {draft.expenses.map((e, i) => {
                        const monthly = Array.isArray(e.monthly);
                        const res = calc?.expenses?.[i];
                        return (
                          <React.Fragment key={i}>
                            <tr>
                              <td><input list="bud-cats" value={e.category} onChange={(ev) => edit(`expenses.${i}`, (d) => { d.expenses[i].category = ev.target.value; }, e.category)} aria-label={t('bud.category')} />
                                {res?.category_candidate && <small className="warn-text">{t('bud.candidate')}</small>}</td>
                              <td><select value={e.behavior} onChange={(ev) => edit(`expenses.${i}`, (d) => { d.expenses[i].behavior = ev.target.value as any; }, e.behavior)}><option value="fixed">{t('bud.fixed')}</option><option value="variable">{t('bud.variable')}</option></select></td>
                              <td><select value={e.currency} onChange={(ev) => edit(`expenses.${i}`, (d) => { d.expenses[i].currency = ev.target.value as Cur; }, e.currency)}><option>EUR</option><option>TRY</option></select></td>
                              <td className="num">
                                {monthly ? <button type="button" className="link" onClick={() => setOpenRow(openRow === i ? null : i)}>{t('bud.byMonth')}</button>
                                  : <input className="cell wide" inputMode="decimal" value={e.monthly as number} onChange={(ev) => edit(`expenses.${i}`, (d) => { d.expenses[i].monthly = toNum(ev.target.value); }, e.monthly)} aria-label={t('bud.amount')} />}
                                <small className="muted"> {e.behavior === 'variable' ? t('bud.perRn') : t('bud.perMonth')}</small>
                              </td>
                              <td className="num">{money(res?.amount?.year, cur, locale)}</td>
                              <td>
                                {!monthly && <button type="button" className="link" onClick={() => { set((d) => { d.expenses[i].monthly = Array.from({ length: 12 }, () => e.monthly as number); }); setOpenRow(i); setDirty(true); }}>{t('bud.splitMonths')}</button>}
                                <button type="button" className="link danger" onClick={() => { set((d) => { d.expenses.splice(i, 1); }); setDirty(true); }}>{t('bud.remove')}</button>
                              </td>
                            </tr>
                            {monthly && openRow === i && (
                              <tr className="months-row"><td colSpan={6}><div className="month-inputs">
                                {(e.monthly as number[]).map((v, k) => (
                                  <label key={k}><span>{monthName(k).slice(0, 3)}</span><input className="cell" inputMode="decimal" value={v} onChange={(ev) => edit(`expenses.${i}`, (d) => { (d.expenses[i].monthly as number[])[k] = toNum(ev.target.value); }, v)} /></label>
                                ))}
                              </div></td></tr>
                            )}
                          </React.Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <button type="button" onClick={() => { set((d) => { d.expenses.push({ category: '', behavior: 'fixed', currency: cur, monthly: 0 }); }); setDirty(true); }}>{t('bud.addExpense')}</button>
                <p className="hint">{t('bud.expenseHint')}</p>
              </fieldset>
            </div>

            <aside className="bud-side">
              <section className="card">
                <h2>{t('bud.summary')}</h2>
                {calcErr ? <p className="warn-text">{calcErr}</p> : (
                  <dl className="sum">
                    <div><dt>{t('perf.revenue')}</dt><dd>{money(y('R01'), cur, locale)}</dd></div>
                    <div><dt>{t('bud.commissionLine')}</dt><dd>{money(y('R02'), cur, locale)}</dd></div>
                    <div><dt>{t('bud.otherRev')}</dt><dd>{money(y('R03'), cur, locale)}</dd></div>
                    <div><dt>{t('bud.totalExpenses')}</dt><dd>{money(y('RES_TOTAL_EXPENSES') == null ? null : -y('RES_TOTAL_EXPENSES'), cur, locale)}</dd></div>
                    <div className="big"><dt>{t('bud.profit')}</dt><dd>{money(y('RES_GROSS_PROFIT'), cur, locale)}</dd></div>
                    <div><dt>{t('bud.margin')}</dt><dd>{pct(y('RES_PROFIT_MARGIN'))}</dd></div>
                    <div><dt>RevPAR</dt><dd>{money(y('KPI_REVPAR'), cur, locale)}</dd></div>
                  </dl>
                )}
              </section>
              <section className="card">
                <h2>{t('bud.target')}</h2>
                <Field label={t('bud.targetLabel', { c: cur })}><input inputMode="decimal" disabled={locked} value={draft.assumptions.profit_target ?? ''} onChange={(e) => { set((d) => { d.assumptions.profit_target = e.target.value === '' ? null : toNum(e.target.value); }); setDirty(true); }} /></Field>
                {draft.assumptions.profit_target != null && y('RES_GROSS_PROFIT') != null && (() => {
                  const gap = y('RES_GROSS_PROFIT') - draft.assumptions.profit_target!;
                  return <p className={gap >= 0 ? 'pos' : 'neg'}>{t(gap >= 0 ? 'bud.targetOver' : 'bud.targetUnder', { v: money(Math.abs(gap), cur, locale) })}</p>;
                })()}
              </section>
              <section className="card">
                <h2>{t('bud.checks')}</h2>
                <ul className="checks">{checks.map((c, i) => <li key={i} className={c.tone}>{c.text}</li>)}</ul>
                {calc?.warnings?.length > 0 && <details><summary>{t('bud.engineWarnings', { n: calc.warnings.length })}</summary><ul className="checks">{calc.warnings.map((w: string, i: number) => <li key={i}>{w}</li>)}</ul></details>}
              </section>
            </aside>
          </div>
        </>
      )}

      {excel && (
        <Modal title={t('bud.xl.title')} onClose={() => setExcel(null)} wide>
          <div className="xl-summary">
            <Chip tone={excel.errors.length ? 'red' : 'green'}>{excel.errors.length ? t('bud.xl.errors', { n: excel.errors.length }) : t('bud.xl.read', { n: excel.body.expenses?.length ?? 0 })}</Chip>
            {excel.warnings.length > 0 && <Chip tone="amber">{t('bud.xl.warnings', { n: excel.warnings.length })}</Chip>}
            {excel.hotel.year != null && excel.hotel.year !== year && <Chip tone="amber">{t('bud.xl.otherYear', { y: excel.hotel.year })}</Chip>}
          </div>
          <ul className="checks">
            {excel.errors.map((e, i) => <li key={'e' + i} className="red">{t(`bud.xl.${e.code}`, { ...(e.params ?? {}), row: e.row ?? e.params?.row ?? '' })}</li>)}
            {excel.warnings.map((w, i) => <li key={'w' + i} className="amber">{t(`bud.xl.${w.code}`, { ...(w.params ?? {}), row: w.row ?? '' })}</li>)}
          </ul>
          {!excel.errors.length && draft && <p className="hint">{t('bud.xl.replaceHint')}</p>}
          <div className="toolbar">
            <button className="primary" disabled={excel.errors.length > 0} onClick={importExcel}>{t('bud.xl.import')}</button>
            <button onClick={() => { setExcel(null); file.current?.click(); }}>{t('bud.xl.another')}</button>
            <button className="link" onClick={() => setExcel(null)}>{t('common.cancel')}</button>
          </div>
        </Modal>
      )}
      {revision && <Revision budgetId={budget.id} onClose={() => setRevision(false)} onDone={(b) => { setBudget(b); setDraft(draftFrom(b.active_version.input)); setRevision(false); changed(); }} />}
    </section>
  );
}

function Revision({ budgetId, onClose, onDone }: { budgetId: string; onClose: () => void; onDone: (b: any) => void }) {
  const { api, t, fail, toast } = useApp();
  const [reason, setReason] = useState('');
  const [who, setWho] = useState('');
  const [err, setErr] = useState(false);
  return (
    <Modal title={t('bud.revise')} onClose={onClose}>
      <form onSubmit={async (e) => {
        e.preventDefault();
        if (reason.trim().length < 3 || !who.trim()) { setErr(true); return; }
        try { onDone(await api('POST', `/v1/budgets/${budgetId}/revisions`, { reason: reason.trim(), requested_by: who.trim() })); toast(t('bud.revisedToast')); } catch (x) { fail(x); }
      }}>
        <p className="hint">{t('bud.reviseHint')}</p>
        <Field label={t('bud.reviseWho')}><input value={who} onChange={(e) => { setWho(e.target.value); setErr(false); }} /></Field>
        <Field label={t('bud.reviseReason')}><input value={reason} onChange={(e) => { setReason(e.target.value); setErr(false); }} /></Field>
        {err && <p className="warn-text">{t('bud.reviseRequired')}</p>}
        <div className="toolbar"><button className="primary" type="submit">{t('bud.reviseOpen')}</button><button type="button" className="link" onClick={onClose}>{t('common.cancel')}</button></div>
      </form>
    </Modal>
  );
}
