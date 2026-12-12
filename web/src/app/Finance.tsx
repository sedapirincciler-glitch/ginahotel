/**
 * Finance core screens (ADR-020): the day's summary, actual expenses, profit and loss, and the alert thresholds.
 * The numbers come from the server; the screens only format them. Money is shown only to roles that see finances.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import readXlsxFile from 'read-excel-file/browser';
import writeXlsxFile from 'write-excel-file/browser';
import { useApp } from './ctx.js';
import { Chip, Empty, Field } from './ui.js';
import { addDays, dateLabel, money } from './util.js';
import { expenseName, parseExpenses, writeExpenses, type ExpenseLine, type ParsedExpenses } from '../../../src/modules/finance/excel.js';

const STD = ['G01', 'G02', 'G03', 'G04', 'G05', 'G06', 'G07', 'G08', 'G09', 'G10', 'G11', 'G12'];
const pct = (v: number | null | undefined, locale: string, dp = 0) =>
  v == null ? '–' : new Intl.NumberFormat(locale, { style: 'percent', minimumFractionDigits: dp, maximumFractionDigits: dp }).format(v);
const signed = (v: number | null | undefined, cur: string, locale: string) => (v == null ? '–' : (v > 0 ? '+' : '') + money(v, cur, locale));
const tone = (v: number | null | undefined) => (v == null || v === 0 ? '' : v > 0 ? 'pos' : 'neg');
const monthName = (y: number, m: number, locale: string, fmt: 'long' | 'short' = 'long') =>
  new Intl.DateTimeFormat(locale, { month: fmt, timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, 1)));
const catName = (code: string, t: (k: string) => string) => {
  const k = `fin.cat.${code}`, s = t(k);
  return s === k ? expenseName(code) : s;
};

/** The text of an alert: its rule, with the numbers from its reason where the rule has them. */
export function alertText(a: { rule_code: string; reason?: any }, t: (k: string, p?: Record<string, unknown>) => string, locale: string) {
  const r = a.reason ?? {};
  const p: Record<string, unknown> = { ...r };
  if (r.day) p.day = dateLabel(r.day, locale, { weekday: 'short', day: 'numeric', month: 'short' });
  if (r.month && r.year) p.month = `${monthName(r.year, r.month, locale)} ${r.year}`;
  if (r.pct != null) p.pct = String(r.pct).replace('-', '−');
  const detail = `alert.${a.rule_code}.d`, d = t(detail, p);
  return { title: t(`alert.${a.rule_code}`), detail: d === detail ? '' : d };
}

// ---------------------------------------------------------------- the day's summary (DSH-01, DSH-02)
export function SummaryPage({ go }: { go: (page: string) => void }) {
  const { api, hotelId, t, locale, version, fail } = useApp();
  const [d, setD] = useState<any | null>(null);
  useEffect(() => { api('GET', `/v1/hotels/${hotelId}/dashboard`).then(setD).catch(fail); }, [version]);
  if (!d) return <section className="page"><header className="page-head"><h1>{t('sum.title')}</h1></header><Empty>{t('common.loading')}</Empty></section>;
  const m = d.money, cur = m?.currency ?? 'EUR';
  const max = Math.max(1, ...d.days14.days.map((x: any) => Math.max(x.available, x.ly_sold ?? 0)));
  return (
    <section className="page">
      <header className="page-head">
        <h1>{t('sum.title')}</h1>
        <small className="muted">{dateLabel(d.today, locale, { weekday: 'long', day: 'numeric', month: 'long' })}</small>
      </header>

      <div className="kpi-row">
        <button className="kpi link-kpi" onClick={() => go('checkin')}><span>{t('sum.arrivals')}</span><b>{d.ops.arrived} / {d.ops.arrivals}</b><small>{t('sum.arrived')}</small></button>
        <button className="kpi link-kpi" onClick={() => go('housekeeping')}><span>{t('sum.departures')}</span><b>{d.ops.departed} / {d.ops.departures}</b><small>{t('sum.departed')}</small></button>
        <div className="kpi"><span>{t('sum.staying')}</span><b>{d.ops.staying}</b><small>{t('sum.free', { n: d.ops.free ?? '–' })}</small></div>
        <div className="kpi"><span>{t('sum.occToday')}</span><b>{pct(d.ops.occupancy, locale)}</b>{m && <small>{t('sum.revToday', { v: money(m.today_room_revenue, cur, locale) })}</small>}</div>
      </div>

      {m && (
        <div className="kpi-row">
          <div className="kpi">
            <span>{t('sum.monthProfit', { m: monthName(+d.today.slice(0, 4), m.month.month, locale) })}</span>
            <b>{money(m.month.forecast_profit, cur, locale)}</b>
            <small className={tone(m.month.budget_profit == null ? null : m.month.forecast_profit - m.month.budget_profit)}>{m.month.budget_profit == null ? t('sum.noBudget') : t('sum.vsBudget', { v: money(m.month.budget_profit, cur, locale), p: signed(m.month.forecast_profit - m.month.budget_profit, cur, locale) })}</small>
          </div>
          <div className="kpi">
            <span>{t('sum.monthRevenue')}</span>
            <b>{money(m.month.room_revenue_to_date, cur, locale)}</b>
            <small>{t('sum.onBooks', { v: money(m.month.on_the_books, cur, locale) })}</small>
          </div>
          <button className="kpi link-kpi" onClick={() => go('pnl')}>
            <span>{t('sum.yearProfit', { y: m.year.year })}</span>
            <b>{money(m.year.forecast_profit, cur, locale)}</b>
            <small>{m.year.budget_profit == null ? t('sum.noBudget') : t('sum.yearBudget', { v: money(m.year.budget_profit, cur, locale), a: money(m.year.actual_profit_to_date, cur, locale) })}</small>
          </button>
        </div>
      )}

      <div className="sum-grid">
        <section className="card">
          <h2>{t('sum.next14')}</h2>
          <div className="otb14" role="table" aria-label={t('sum.next14')}>
            {d.days14.days.map((x: any) => (
              <div key={x.day} className="otb-day" role="row" title={t('sum.dayTip', { sold: x.sold, avail: x.available, ly: x.ly_sold ?? '–' })}>
                <div className="otb-bars" aria-hidden="true">
                  <i className="cap" style={{ height: `${(x.available / max) * 100}%` }} />
                  <i className="sold" style={{ height: `${(x.sold / max) * 100}%` }} />
                  {x.ly_sold != null && <i className="ly" style={{ bottom: `${(x.ly_sold / max) * 100}%` }} />}
                </div>
                <b role="cell">{x.sold}/{x.available}</b>
                <small role="cell">{dateLabel(x.day, locale, { weekday: 'narrow', day: 'numeric' })}</small>
              </div>
            ))}
          </div>
          <p className="hint">{d.days14.has_history ? t('sum.legend') : t('sum.legendNoLy')}</p>
        </section>

        <section className="card">
          <h2>{t('sum.alerts')} {d.open_alerts > 0 && <Chip tone="red">{d.open_alerts}</Chip>}</h2>
          {d.alerts.length === 0 ? <p className="hint">{t('alerts.empty')}</p> : (
            <ul className="sum-alerts">
              {d.alerts.map((a: any) => { const x = alertText(a, t, locale); return (
                <li key={a.id} className={a.priority}><b>{x.title}</b>{x.detail && <small>{x.detail}</small>}</li>
              ); })}
            </ul>
          )}
          {d.open_alerts > d.alerts.length && <p className="hint">{t('sum.moreAlerts', { n: d.open_alerts - d.alerts.length })}</p>}
          <button className="link" onClick={() => go('alerts')}>{t('sum.allAlerts')}</button>
        </section>
      </div>
      <p className="hint">{t('sum.updated', { t: new Date(d.updated_at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }) })}</p>
    </section>
  );
}

// ---------------------------------------------------------------- actual expenses (F-02..F-04)
type Row = { code: string; amount: string; currency: 'EUR' | 'TRY'; fx_rate: string };

export function ExpensesPage() {
  const { api, hotelId, hotelName, today, t, locale, version, changed, toast, fail } = useApp();
  const last = useMemo(() => { const d = addDays(today.slice(0, 8) + '01', -1); return { y: +d.slice(0, 4), m: +d.slice(5, 7) }; }, [today]);
  const [ym, setYm] = useState(last);
  const [data, setData] = useState<any | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sheet, setSheet] = useState<ParsedExpenses | null>(null);
  const [newName, setNewName] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const cur: 'EUR' | 'TRY' = data?.currency ?? 'EUR';

  const fill = (d: any) => {
    setData(d);
    const have = new Map<string, any>(d.lines.map((l: any) => [l.code, l]));
    const codes = [...STD, ...d.lines.map((l: any) => l.code).filter((c: string) => c.startsWith('X:')), 'R03'];
    setRows(codes.map((code) => { const l = have.get(code); return { code, amount: l ? String(Number(l.amount)) : '', currency: l?.currency ?? d.currency, fx_rate: l?.fx_rate ? String(Number(l.fx_rate)) : '' }; }));
    setDirty(false);
  };
  useEffect(() => { setData(null); setSheet(null); api('GET', `/v1/hotels/${hotelId}/actuals/${ym.y}/${ym.m}`).then(fill).catch(fail); }, [ym.y, ym.m, version]);

  const step = (n: number) => { const d = new Date(Date.UTC(ym.y, ym.m - 1 + n, 1)); setYm({ y: d.getUTCFullYear(), m: d.getUTCMonth() + 1 }); };
  const future = ym.y * 12 + ym.m > +today.slice(0, 4) * 12 + +today.slice(5, 7);
  const set = (i: number, patch: Partial<Row>) => { setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x))); setDirty(true); };
  const num = (s: string) => { const x = Number(s.replace(/\s/g, '').replace(',', '.')); return Number.isFinite(x) ? x : NaN; };
  const bad = rows.map((r) => r.amount !== '' && (Number.isNaN(num(r.amount)) || num(r.amount) < 0 || (r.currency !== cur && num(r.amount) > 0 && !(num(r.fx_rate) > 0))));
  const inReporting = (r: Row) => { const a = num(r.amount); if (!(a > 0)) return 0; if (r.currency === cur) return a; const fx = num(r.fx_rate); return fx > 0 ? (r.currency === 'TRY' ? a / fx : a * fx) : 0; };
  const expTotal = rows.filter((r) => r.code !== 'R03').reduce((s, r) => s + inReporting(r), 0);
  const budgetTotal = data?.budget ? Object.entries(data.budget).filter(([k]) => k !== 'R03').reduce((s, [, v]) => s + Number(v ?? 0), 0) : null;

  const save = async (lines: ExpenseLine[] | null = null, source: 'form' | 'excel' = 'form') => {
    const body = lines ?? rows.map((r) => ({ code: r.code, amount: r.amount === '' ? 0 : num(r.amount), currency: r.currency, ...(r.currency !== cur ? { fx_rate: num(r.fx_rate) } : {}) }))
      .filter((l) => l.amount > 0 || data.lines.some((x: any) => x.code === l.code));
    setBusy(true);
    try { fill(await api('PUT', `/v1/hotels/${hotelId}/actuals/${ym.y}/${ym.m}`, { lines: body, source })); toast(t('fin.saved')); changed(); }
    catch (e) { fail(e); } finally { setBusy(false); }
  };
  const complete = async (v: boolean) => {
    if (dirty) await save();
    try { setData(await api('POST', `/v1/hotels/${hotelId}/actuals/${ym.y}/${ym.m}/complete`, { complete: v })); toast(t(v ? 'fin.closedOk' : 'fin.reopened')); changed(); } catch (e) { fail(e); }
  };
  const template = async () => {
    const rowsX = writeExpenses({ name: hotelName, currency: cur }, ym.y, ym.m, data?.lines ?? []);
    await writeXlsxFile([{ sheet: 'Giderler', data: rowsX.map((r) => r.map((v) => (v == null ? null : { value: v as any }))) as any }])
      .toFile(`${hotelName.replace(/[^\p{L}\p{N} _-]/gu, '')} ${ym.y}-${String(ym.m).padStart(2, '0')} Giderler.xlsx`);
  };
  const upload = async (f: File) => {
    try { setSheet(parseExpenses(await readXlsxFile(f) as any, cur)); } catch { setSheet({ lines: [], errors: [{ row: 0, code: 'xl_unreadable' }] }); }
  };
  const addCustom = () => {
    const name = newName.trim().slice(0, 60);
    if (!name || rows.some((r) => r.code === `X:${name}`)) return;
    setRows((r) => [...r.slice(0, -1), { code: `X:${name}`, amount: '', currency: cur, fx_rate: '' }, r[r.length - 1]]);
    setNewName(''); setDirty(true);
  };
  const sheetOtherMonth = sheet && sheet.year && sheet.month && (sheet.year !== ym.y || sheet.month !== ym.m);

  return (
    <section className="page">
      <header className="page-head">
        <h1>{t('fin.expTitle')}</h1>
        <div className="toolbar">
          <button onClick={() => step(-1)} aria-label={t('common.prev')}>‹</button>
          <b className="year">{monthName(ym.y, ym.m, locale)} {ym.y}</b>
          <button onClick={() => step(1)} aria-label={t('common.next')}>›</button>
        </div>
      </header>
      <p className="lead">{t('fin.expLead')}</p>
      {!data ? <Empty>{t('common.loading')}</Empty> : (
        <>
          <div className="exp-bar">
            {data.complete ? <Chip tone="green">{t('fin.complete')}</Chip> : data.lines.length ? <Chip tone="amber">{t('fin.partial')}</Chip> : <Chip tone="slate">{t('fin.empty')}</Chip>}
            <span className="muted">{t('fin.total', { v: money(expTotal, cur, locale) })}{budgetTotal != null && ` · ${t('fin.budgetTotal', { v: money(budgetTotal, cur, locale) })}`}</span>
            <span className="grow" />
            <button onClick={template}>{t('fin.template')}</button>
            <button onClick={() => file.current?.click()}>{t('fin.upload')}</button>
            <input ref={file} type="file" hidden accept=".xlsx" onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ''; }} />
          </div>

          {sheet && (
            <div className={'card sheet-check ' + (sheet.errors.length ? 'warn' : '')} role="status">
              <h2>{t('fin.sheetTitle', { n: sheet.lines.length })}</h2>
              {sheetOtherMonth && <p className="neg">{t('fin.sheetMonth', { m: `${monthName(sheet.year!, sheet.month!, locale)} ${sheet.year}` })}</p>}
              {sheet.errors.length > 0 && <ul>{sheet.errors.map((e, i) => <li key={i}>{e.row ? t('fin.row', { n: e.row }) + ' · ' : ''}{t(`err.${e.code}`, e.params)}</li>)}</ul>}
              <div className="row-actions">
                <button className="primary" disabled={!sheet.lines.length || busy || future} onClick={async () => { await save(sheet.lines, 'excel'); setSheet(null); }}>{t('fin.sheetApply')}</button>
                <button onClick={() => setSheet(null)}>{t('common.cancel')}</button>
              </div>
              <p className="hint">{t('fin.sheetNote')}</p>
            </div>
          )}

          {future ? <Empty>{t('fin.future')}</Empty> : (
            <div className="table-scroll">
              <table className="list stack exp">
                <thead><tr><th>{t('fin.item')}</th><th className="num">{t('fin.budget')}</th><th className="num">{t('fin.amount')}</th><th>{t('fin.currency')}</th><th className="num">{t('fin.fx')}</th></tr></thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={r.code} className={(r.code === 'R03' ? 'other ' : '') + (bad[i] ? 'bad' : '')}>
                      <td data-l={t('fin.item')}>{r.code === 'R03' ? <b>{t('fin.otherRevenue')}</b> : catName(r.code, t)}{r.code.startsWith('X:') && <> <Chip>{t('fin.custom')}</Chip></>}</td>
                      <td data-l={t('fin.budget')} className="num muted">{data.budget?.[r.code] ? money(data.budget[r.code], cur, locale) : '–'}</td>
                      <td data-l={t('fin.amount')} className="num">
                        <input inputMode="decimal" aria-label={`${catName(r.code, t)} · ${t('fin.amount')}`} aria-invalid={bad[i] || undefined} value={r.amount} placeholder="0" onChange={(e) => set(i, { amount: e.target.value })} disabled={data.complete} />
                      </td>
                      <td data-l={t('fin.currency')}>
                        <select aria-label={`${catName(r.code, t)} · ${t('fin.currency')}`} value={r.currency} onChange={(e) => set(i, { currency: e.target.value as Row['currency'] })} disabled={data.complete}>
                          <option>EUR</option><option>TRY</option>
                        </select>
                      </td>
                      <td data-l={t('fin.fx')} className="num">
                        {r.currency !== cur && <input inputMode="decimal" aria-label={`${catName(r.code, t)} · ${t('fin.fx')}`} value={r.fx_rate} placeholder="1 EUR = ? TRY" onChange={(e) => set(i, { fx_rate: e.target.value })} disabled={data.complete} />}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {!future && !data.complete && (
            <div className="exp-add">
              <Field label={t('fin.addCustom')}><input value={newName} maxLength={60} onChange={(e) => setNewName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addCustom()} placeholder={t('fin.customPh')} /></Field>
              <button onClick={addCustom} disabled={!newName.trim()}>{t('common.add')}</button>
            </div>
          )}

          {!future && (
            <div className="row-actions sticky-actions">
              {!data.complete && <button className="primary" disabled={!dirty || busy || bad.some(Boolean)} onClick={() => save()}>{t('common.save')}</button>}
              {data.complete
                ? <button onClick={() => complete(false)}>{t('fin.reopen')}</button>
                : <button disabled={busy || bad.some(Boolean)} onClick={() => complete(true)}>{t('fin.close')}</button>}
              {bad.some(Boolean) && <span className="neg">{t('fin.fixRows')}</span>}
            </div>
          )}
          <div className="notes"><p>{t('fin.rule')}</p><p>{t('fin.fxRule', { cur })}</p></div>
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- profit and loss (F-05..F-08)
export function PnlPage() {
  const { api, hotelId, today, t, locale, version, fail } = useApp();
  const [year, setYear] = useState(+today.slice(0, 4));
  const [p, setP] = useState<any | null>(null);
  const [day, setDay] = useState(addDays(today, -7));
  const [w, setW] = useState<any | null>(null);
  useEffect(() => { setP(null); api('GET', `/v1/hotels/${hotelId}/pnl?year=${year}`).then(setP).catch(fail); }, [year, version]);
  useEffect(() => { setW(null); api('GET', `/v1/hotels/${hotelId}/pnl/week?date=${day}`).then(setW).catch(fail); }, [day, version]);
  const cur = p?.currency ?? 'EUR';
  const basis = (b: string) => b === 'actual' ? <Chip tone="green">{t('pnl.b.actual')}</Chip> : b === 'actual_revenue_estimated_expenses' ? <Chip tone="amber">{t('pnl.b.estimated')}</Chip> : <Chip tone="blue">{t('pnl.b.forecast')}</Chip>;

  return (
    <section className="page">
      <header className="page-head">
        <h1>{t('pnl.title')}</h1>
        <div className="toolbar">
          <button onClick={() => setYear(year - 1)} aria-label={t('common.prev')}>‹</button>
          <b className="year">{year}</b>
          <button onClick={() => setYear(year + 1)} aria-label={t('common.next')}>›</button>
        </div>
      </header>
      <p className="lead">{t('pnl.lead')}</p>
      {!p ? <Empty>{t('common.loading')}</Empty> : (
        <>
          <div className="kpi-row">
            <div className="kpi"><span>{t('pnl.yearForecast')}</span><b>{money(p.year_total.forecast.profit, cur, locale)}</b>
              <small className={tone(p.year_total.budget ? p.year_total.forecast.profit - p.year_total.budget.profit : null)}>{p.year_total.budget ? t('pnl.vsBudget', { v: signed(p.year_total.forecast.profit - p.year_total.budget.profit, cur, locale) }) : t('sum.noBudget')}</small></div>
            <div className="kpi"><span>{t('pnl.yearBudget')}</span><b>{p.year_total.budget ? money(p.year_total.budget.profit, cur, locale) : '–'}</b>
              <small>{p.budget_status ? t(p.budget_status === 'approved' ? 'pnl.approved' : 'pnl.draft', { v: p.budget_version }) : t('pnl.noBudgetYear', { y: year })}</small></div>
            <div className="kpi"><span>{t('pnl.actualToDate')}</span><b>{money(p.year_total.actual_to_date.profit, cur, locale)}</b>
              <small>{t('pnl.closedMonths', { n: p.year_total.actual_to_date.months_complete.length })}</small></div>
          </div>

          <div className="table-scroll">
            <table className="list stack pnl">
              <thead><tr>
                <th>{t('perf.month')}</th><th className="num">{t('pnl.room')}</th><th className="num">{t('pnl.commission')}</th><th className="num">{t('pnl.other')}</th>
                <th className="num">{t('pnl.expenses')}</th><th className="num">{t('pnl.profit')}</th><th className="num">{t('pnl.budgetProfit')}</th><th className="num">{t('pnl.diff')}</th>
              </tr></thead>
              <tbody>
                {p.months.map((m: any) => {
                  const f = m.forecast, closed = m.budget?.sold_rn === 0 && !m.actual.room_revenue && m.actual.expenses == null;
                  return (
                    <tr key={m.month} className={'st-' + m.status + (closed ? ' closed' : '')}>
                      <td data-l={t('perf.month')}><b>{monthName(year, m.month, locale)}</b> {basis(f.basis)}{!!m.actual.missing_fx && <span className="warn" title={t('pnl.missingFx')}>*</span>}</td>
                      <td data-l={t('pnl.room')} className="num">{money(f.room_revenue, cur, locale)}{f.unsold_gap_rn > 0 && <small className="muted block">{t('pnl.gap', { n: Math.round(f.unsold_gap_rn) })}</small>}</td>
                      <td data-l={t('pnl.commission')} className="num muted">{money(f.commission, cur, locale)}</td>
                      <td data-l={t('pnl.other')} className="num">{money(f.other_revenue, cur, locale)}</td>
                      <td data-l={t('pnl.expenses')} className="num">{money(f.expenses, cur, locale)}</td>
                      <td data-l={t('pnl.profit')} className={'num ' + tone(f.profit)}><b>{money(f.profit, cur, locale)}</b></td>
                      <td data-l={t('pnl.budgetProfit')} className="num muted">{m.budget ? money(m.budget.profit, cur, locale) : '–'}</td>
                      <td data-l={t('pnl.diff')} className={'num ' + tone(m.vs_budget?.profit)}>{m.vs_budget ? signed(m.vs_budget.profit, cur, locale) : '–'}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot><tr>
                <td>{t('pnl.year')}</td><td className="num">{money(p.year_total.forecast.room_revenue, cur, locale)}</td><td /><td />
                <td className="num">{money(p.year_total.forecast.expenses, cur, locale)}</td><td className={'num ' + tone(p.year_total.forecast.profit)}><b>{money(p.year_total.forecast.profit, cur, locale)}</b></td>
                <td className="num muted">{p.year_total.budget ? money(p.year_total.budget.profit, cur, locale) : '–'}</td>
                <td className={'num ' + tone(p.year_total.budget ? p.year_total.forecast.profit - p.year_total.budget.profit : null)}>{p.year_total.budget ? signed(p.year_total.forecast.profit - p.year_total.budget.profit, cur, locale) : '–'}</td>
              </tr></tfoot>
            </table>
          </div>
          <div className="notes"><p>{t('pnl.rule')}</p><p>{t('pnl.forecastRule')}</p>{p.months.some((m: any) => !!m.actual.missing_fx) && <p>* {t('pnl.missingFx')}</p>}</div>
        </>
      )}

      <section className="card week-card">
        <header className="page-head small">
          <h2>{t('pnl.week')}</h2>
          <div className="toolbar">
            <button onClick={() => setDay(addDays(day, -7))} aria-label={t('common.prev')}>‹</button>
            <b>{w ? `${dateLabel(w.week_start, locale)} – ${dateLabel(w.week_end, locale)}` : '…'}</b>
            <button onClick={() => setDay(addDays(day, 7))} aria-label={t('common.next')}>›</button>
          </div>
        </header>
        {!w ? <Empty>{t('common.loading')}</Empty> : (
          <>
            <dl className="week-pnl">
              <dt>{t('pnl.soldRn')}</dt><dd>{w.sold_rn}</dd>
              <dt>{t('pnl.room')}</dt><dd>{money(w.room_revenue, w.currency, locale)}</dd>
              <dt>{t('pnl.commission')}</dt><dd>− {money(w.commission, w.currency, locale)}</dd>
              <dt>{t('pnl.other')}</dt><dd>{money(w.other_revenue, w.currency, locale)}</dd>
              <dt>{t('pnl.expensesSpread')}</dt><dd>− {money(w.expenses, w.currency, locale)}</dd>
              <dt><b>{t('pnl.profit')}</b></dt><dd className={tone(w.profit)}><b>{money(w.profit, w.currency, locale)}</b></dd>
            </dl>
            {w.complete_days < 7 && <p className="hint">{t('pnl.weekOpen', { n: w.complete_days })}</p>}
            <p className="hint">{t('pnl.weekRule')} {w.parts.map((x: any) => t('pnl.weekPart', { m: monthName(x.year, x.month, locale), d: x.open_days, b: t(x.basis === 'actual' ? 'pnl.b.actual' : 'pnl.b.budget') })).join(' · ')}</p>
          </>
        )}
      </section>
    </section>
  );
}

// ---------------------------------------------------------------- alert thresholds (UYR, set per hotel; changes are logged)
const UNITS: Record<string, string> = { hours: 'unit.hours', days: 'unit.days', rooms: 'unit.rooms', pct: '%', day_of_month: 'unit.dayOfMonth', days_unchanged: 'unit.days', horizon_days: 'unit.days' };
export function ThresholdEditor() {
  const { api, hotelId, t, toast, changed, fail } = useApp();
  const [d, setD] = useState<any | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => { if (open && !d) api('GET', `/v1/hotels/${hotelId}/alert-thresholds`).then(setD).catch(fail); }, [open]);
  const save = async (rule: string, key: string, value: string) => {
    const v = Number(value);
    if (!Number.isFinite(v) || v < 0 || v === d.thresholds[rule][key]) return;
    try { const r = await api('PUT', `/v1/hotels/${hotelId}/alert-thresholds`, { rule, key, value: v }); setD({ ...d, thresholds: r.thresholds }); toast(t('thr.saved')); changed(); }
    catch (e) { fail(e); }
  };
  return (
    <details className="card thresholds" open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary><b>{t('thr.title')}</b> <span className="muted">{t('thr.lead')}</span></summary>
      {!d ? <Empty>{t('common.loading')}</Empty> : (
        <ul>
          {Object.keys(d.defaults).map((rule) => (
            <li key={rule}>
              <div><Chip>{rule}</Chip> <b>{t(`alert.${rule}`)}</b></div>
              <div className="thr-fields">
                {Object.keys(d.defaults[rule]).map((key) => (
                  <label key={key}>
                    <span>{t(`thr.${rule}.${key}`)}</span>
                    <input type="number" min={0} defaultValue={d.thresholds[rule][key]} onBlur={(e) => save(rule, key, e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
                    <small>{UNITS[key]?.startsWith('unit.') ? t(UNITS[key]) : UNITS[key]}{d.thresholds[rule][key] !== d.defaults[rule][key] && ` · ${t('thr.default', { v: d.defaults[rule][key] })}`}</small>
                  </label>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
