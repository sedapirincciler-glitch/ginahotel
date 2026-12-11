/**
 * Performance: monthly actuals from the PMS and, when the year has a budget, budget vs actual (ADR-011).
 * Variance only for months that have ended; the current and later months show what is already booked (pace).
 */
import React, { useEffect, useState } from 'react';
import { useApp } from './ctx.js';
import { Chip, Empty } from './ui.js';
import { money } from './util.js';

const pct = (v: number | null | undefined, locale: string, dp = 0) =>
  v == null ? '–' : new Intl.NumberFormat(locale, { style: 'percent', minimumFractionDigits: dp, maximumFractionDigits: dp }).format(v);
const int = (v: number | null | undefined, locale: string) => (v == null ? '–' : new Intl.NumberFormat(locale).format(v));
const signed = (v: number | null | undefined, cur: string, locale: string) => (v == null ? '–' : (v > 0 ? '+' : '') + money(v, cur, locale));
const tone = (v: number | null | undefined) => (v == null || v === 0 ? '' : v > 0 ? 'pos' : 'neg');

export function Performance() {
  const { api, hotelId, today, t, locale, version, fail } = useApp();
  const [year, setYear] = useState(Number(today.slice(0, 4)));
  const [perf, setPerf] = useState<any | null>(null);
  const [vari, setVari] = useState<any | null>(null);

  useEffect(() => {
    setPerf(null); setVari(null);
    api('GET', `/v1/hotels/${hotelId}/performance?year=${year}`).then(setPerf).catch(fail);
    api('GET', `/v1/hotels/${hotelId}/budgets`).then(async (d) => {
      const b = d.budgets.find((x: any) => x.year === year);
      setVari(b ? await api('GET', `/v1/budgets/${b.id}/variance`) : false);
    }).catch(() => setVari(false));
  }, [year, version]);

  const monthName = (m: number) => new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(year, m - 1, 1)));
  const cur = perf?.currency ?? 'EUR';
  const hasBudget = !!vari;

  return (
    <section className="page">
      <header className="page-head">
        <h1>{t('perf.title')}</h1>
        <div className="toolbar">
          <button onClick={() => setYear(year - 1)} aria-label={t('common.prev')}>‹</button>
          <b className="year">{year}</b>
          <button onClick={() => setYear(year + 1)} aria-label={t('common.next')}>›</button>
        </div>
      </header>
      <p className="lead">{t(hasBudget ? 'perf.leadBudget' : 'perf.lead')}</p>

      {!perf || vari === null ? <Empty>{t('common.loading')}</Empty> : (
        <>
          {hasBudget && (
            <div className="kpi-row">
              <div className="kpi">
                <span>{t('perf.ytd')}</span>
                <b>{vari.year_to_date ? money(vari.year_to_date.actual_room_revenue, cur, locale) : '–'}</b>
                {vari.year_to_date && <small className={tone(vari.year_to_date.variance)}>{t('perf.vsBudget', { v: signed(vari.year_to_date.variance, cur, locale) })}</small>}
              </div>
              <div className="kpi">
                <span>{t('perf.forecast')}</span>
                <b>{money(vari.forecast.room_revenue, cur, locale)}</b>
                <small className={tone(vari.forecast.vs_budget)}>{t('perf.vsBudget', { v: signed(vari.forecast.vs_budget, cur, locale) })} · {pct(vari.forecast.vs_budget_pct, locale, 1)}</small>
              </div>
              <div className="kpi">
                <span>{t('perf.otb')}</span>
                <b>{money(vari.forecast.remaining_on_the_books.room_revenue, cur, locale)}</b>
                <small>{t('perf.otbNights', { n: int(vari.forecast.remaining_on_the_books.sold_rn, locale) })}</small>
              </div>
              {vari.year_to_date && (
                <div className="kpi">
                  <span>{t('perf.why')}</span>
                  <b className="split">
                    <em className={tone(vari.year_to_date.rate_effect)}>{t('perf.rate')} {signed(vari.year_to_date.rate_effect, cur, locale)}</em>
                    <em className={tone(vari.year_to_date.volume_effect)}>{t('perf.volume')} {signed(vari.year_to_date.volume_effect, cur, locale)}</em>
                  </b>
                </div>
              )}
            </div>
          )}

          <div className="table-scroll">
            <table className="list stack perf">
              <thead>
                <tr>
                  <th>{t('perf.month')}</th>
                  <th className="num">{t('perf.soldRn')}</th>
                  <th className="num">{t('perf.occupancy')}</th>
                  <th className="num">ADR</th>
                  <th className="num">{t('perf.revenue')}</th>
                  <th className="num">{t('perf.onBooks')}</th>
                  {hasBudget && <>
                    <th className="num">{t('perf.budget')}</th>
                    <th className="num">{t('perf.variance')}</th>
                    <th className="num">{t('perf.rate')}</th>
                    <th className="num">{t('perf.volume')}</th>
                  </>}
                </tr>
              </thead>
              <tbody>
                {perf.months.map((m: any, i: number) => {
                  const v = hasBudget ? vari.months[i] : null;
                  return (
                    <tr key={m.month} className={'st-' + m.status}>
                      <td data-l={t('perf.month')}>
                        <b>{monthName(m.month)}</b>{' '}
                        {m.status === 'current' && <Chip tone="blue">{t('perf.current')}</Chip>}
                        {(m.nights_tax_unknown > 0 || m.other_currency.length > 0) && <span className="warn" title={t('perf.dataNote')}>*</span>}
                      </td>
                      <td data-l={t('perf.soldRn')} className="num">{int(m.actual.sold_rn, locale)}</td>
                      <td data-l={t('perf.occupancy')} className="num">{pct(m.actual.occupancy, locale, 1)}</td>
                      <td data-l="ADR" className="num">{m.actual.adr == null ? '–' : money(m.actual.adr, cur, locale)}</td>
                      <td data-l={t('perf.revenue')} className="num">{money(m.actual.room_revenue, cur, locale)}</td>
                      <td data-l={t('perf.onBooks')} className="num muted">{m.on_the_books.sold_rn ? `${money(m.on_the_books.room_revenue, cur, locale)} · ${int(m.on_the_books.sold_rn, locale)}` : '–'}</td>
                      {v && <>
                        <td data-l={t('perf.budget')} className="num">{money(v.budget.room_revenue, cur, locale)}</td>
                        <td data-l={t('perf.variance')} className={'num ' + tone(v.variance?.room_revenue)}>
                          {v.variance ? signed(v.variance.room_revenue, cur, locale) : v.pace && v.budget.room_revenue ? t('perf.pace', { p: pct(v.pace.of_budget_pct, locale) }) : '–'}
                        </td>
                        <td data-l={t('perf.rate')} className={'num ' + tone(v.variance?.rate_effect)}>{v.variance ? signed(v.variance.rate_effect, cur, locale) : ''}</td>
                        <td data-l={t('perf.volume')} className={'num ' + tone(v.variance?.volume_effect)}>{v.variance ? signed(v.variance.volume_effect, cur, locale) : ''}</td>
                      </>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="notes">
            {hasBudget && <p>{t('perf.formula')}</p>}
            {hasBudget && <p>{t('perf.forecastRule')}</p>}
            {perf.months.some((m: any) => m.nights_tax_unknown > 0 || m.other_currency.length > 0) && <p>* {t('perf.dataNote')}</p>}
            {!hasBudget && <p>{t('perf.noBudget', { y: year })}</p>}
          </div>
        </>
      )}
    </section>
  );
}
