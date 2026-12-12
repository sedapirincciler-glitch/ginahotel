import React, { useEffect, useState } from 'react';
import { useApp } from './ctx.js';
import { alertText, ThresholdEditor } from './Finance.js';
import { Chip, Empty, Field } from './ui.js';
import { addDays, dateLabel, isoWeekday, money, timeLabel } from './util.js';

export function Rates() {
  const { api, hotelId, today, t, locale, version, changed, toast, fail } = useApp();
  const [types, setTypes] = useState<any[]>([]);
  const [plan, setPlan] = useState('');
  const [cal, setCal] = useState<any>(null);
  const [from, setFrom] = useState(today);
  const blank = { from: today, to: addDays(today, 30), weekdays: [] as number[], price: '', min_stay: '', stop_sell: '', closed_to_arrival: '', closed_to_departure: '' };
  const [f, setF] = useState(blank);
  const short = t('days.short').split(',');

  useEffect(() => {
    api('GET', `/v1/hotels/${hotelId}/inventory`).then((d) => {
      setTypes(d.room_types);
      if (!plan) setPlan(d.room_types[0]?.rate_plans[0]?.id ?? '');
    }).catch(fail);
  }, [version]);
  useEffect(() => {
    api('GET', `/v1/hotels/${hotelId}/calendar?from=${from}&to=${addDays(from, 21)}`).then(setCal).catch(fail);
  }, [from, version]);

  const allPlans = types.flatMap((rt) => rt.rate_plans.map((p: any) => ({ ...p, typeName: rt.name, typeId: rt.id })));
  const cur = allPlans.find((p) => p.id === plan);
  const row = cal?.room_types.find((x: any) => x.id === cur?.typeId)?.rate_plans.find((p: any) => p.id === plan);
  const avail = cal?.room_types.find((x: any) => x.id === cur?.typeId)?.available ?? {};
  const tri = (v: string) => (v === '' ? undefined : v === 'on');

  return (
    <section className="page">
      <header className="page-head"><h1>{t('rates.title')}</h1></header>
      <div className="plan-picker" role="tablist">
        {types.map((rt) => (
          <div key={rt.id} className="plan-group"><small>{rt.name}</small>
            {rt.rate_plans.map((p: any) => <button key={p.id} role="tab" aria-selected={p.id === plan} className={p.id === plan ? 'on' : ''} onClick={() => setPlan(p.id)}>{p.name}</button>)}
          </div>
        ))}
      </div>
      <div className="toolbar">
        <button onClick={() => setFrom(addDays(from, -7))}>‹</button>
        <button onClick={() => setFrom(today)}>{t('common.today')}</button>
        <button onClick={() => setFrom(addDays(from, 7))}>›</button>
      </div>
      <div className="grid-scroll">
        <table className="rate-grid">
          <thead><tr><th />{cal?.days.map((d: string) => <th key={d} className={isoWeekday(d) >= 6 ? 'we' : ''}><b>{dateLabel(d, locale, { day: 'numeric' })}</b><small>{short[isoWeekday(d) - 1]}</small></th>)}</tr></thead>
          <tbody>
            <tr><th>{t('cal.available')}</th>{cal?.days.map((d: string) => <td key={d} className={avail[d] <= 0 ? 'zero' : ''}>{avail[d]}</td>)}</tr>
            <tr><th>{t('common.price')} ({cur?.currency})</th>{cal?.days.map((d: string) => <td key={d} className="price">{row?.days[d]?.price ? money(row.days[d].price, cur.currency, locale) : '–'}</td>)}</tr>
            <tr><th>{t('rates.minStay')}</th>{cal?.days.map((d: string) => <td key={d}>{row?.days[d]?.min_stay ?? ''}</td>)}</tr>
            <tr><th>{t('rates.stopSell')}</th>{cal?.days.map((d: string) => <td key={d} className={row?.days[d]?.stop_sell ? 'flag' : ''}>{row?.days[d]?.stop_sell ? '✕' : ''}</td>)}</tr>
            <tr><th>{t('rates.cta')}</th>{cal?.days.map((d: string) => <td key={d} className={row?.days[d]?.closed_to_arrival ? 'flag' : ''}>{row?.days[d]?.closed_to_arrival ? '✕' : ''}</td>)}</tr>
          </tbody>
        </table>
      </div>

      <form className="bulk" onSubmit={async (e) => {
        e.preventDefault();
        try {
          const body: any = { from: f.from, to: f.to };
          if (f.weekdays.length) body.weekdays = f.weekdays;
          if (f.price !== '') body.price = Number(f.price.replace(',', '.')).toFixed(2);
          if (f.min_stay !== '') body.min_stay = f.min_stay === '0' ? null : Number(f.min_stay);
          for (const k of ['stop_sell', 'closed_to_arrival', 'closed_to_departure'] as const) if (tri(f[k]) !== undefined) body[k] = tri(f[k]);
          const r = await api('PUT', `/v1/hotels/${hotelId}/rate-plans/${plan}/rates`, body);
          toast(t('rates.applied', { n: r.days })); changed(); setF({ ...blank, from: f.from, to: f.to });
        } catch (err) { fail(err); }
      }}>
        <h2>{t('rates.bulk')} · {cur?.typeName} / {cur?.name}</h2>
        <div className="form-grid">
          <Field label={t('common.from')}><input type="date" required value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field>
          <Field label={t('common.to')}><input type="date" required min={f.from} value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field>
          <fieldset className="days">
            <legend>{t('rates.weekdays')}</legend>
            {short.map((d, i) => (
              <label key={d} className={f.weekdays.includes(i + 1) ? 'on' : ''}>
                <input type="checkbox" checked={f.weekdays.includes(i + 1)} onChange={(e) => setF({ ...f, weekdays: e.target.checked ? [...f.weekdays, i + 1] : f.weekdays.filter((x) => x !== i + 1) })} />{d}
              </label>
            ))}
            <small>{f.weekdays.length ? '' : t('rates.allDays')}</small>
          </fieldset>
          <Field label={`${t('common.price')} (${cur?.currency ?? ''})`}><input inputMode="decimal" placeholder={t('rates.leave')} value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} /></Field>
          <Field label={t('rates.minStay')}><input type="number" min={0} max={30} placeholder={t('rates.leave')} value={f.min_stay} onChange={(e) => setF({ ...f, min_stay: e.target.value })} /></Field>
          {(['stop_sell', 'closed_to_arrival', 'closed_to_departure'] as const).map((k) => (
            <Field key={k} label={t(k === 'stop_sell' ? 'rates.stopSell' : k === 'closed_to_arrival' ? 'rates.cta' : 'rates.ctd')}>
              <select value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })}>
                <option value="">{t('rates.leave')}</option><option value="on">{t('common.yes')}</option><option value="off">{t('common.no')}</option>
              </select>
            </Field>
          ))}
        </div>
        <p className="note">{t('rates.taxNote')}</p>
        <div className="form-actions"><button className="primary" type="submit" disabled={!plan}>{t('rates.apply')}</button></div>
      </form>
    </section>
  );
}

export function SetupPage() {
  const { api, hotelId, today, t, version, changed, toast, fail } = useApp();
  const [types, setTypes] = useState<any[]>([]);
  const [nt, setNt] = useState({ code: '', name: '', adult_capacity: 2, child_capacity: 0 });
  const [room, setRoom] = useState<Record<string, string>>({});
  const [plan, setPlan] = useState<Record<string, { name: string; code: string; prepayment_ratio: string; currency: string }>>({});
  const [closing, setClosing] = useState<{ room_id: string; start_date: string; end_date: string; reason: string } | null>(null);
  useEffect(() => { api('GET', `/v1/hotels/${hotelId}/inventory`).then((d) => setTypes(d.room_types)).catch(fail); }, [version]);
  const go = async (fn: () => Promise<unknown>) => { try { await fn(); toast(t('common.saved')); changed(); } catch (e) { fail(e); } };

  return (
    <section className="page">
      <header className="page-head"><h1>{t('setup.title')}</h1></header>
      <div className="types">
        {types.map((rt) => (
          <article key={rt.id} className={'type-card' + (rt.active ? '' : ' off')}>
            <header>
              <div><h2>{rt.name}</h2><small>{rt.code} · {t('setup.capacity')} {rt.adult_capacity}+{rt.child_capacity}</small></div>
              <button className="link" onClick={() => go(() => api('PATCH', `/v1/hotels/${hotelId}/room-types/${rt.id}`, { active: !rt.active }))}>{rt.active ? t('setup.active') : t('setup.inactive')}</button>
            </header>
            <div className="rooms">
              {rt.rooms.map((r: any) => (
                <span key={r.id} className={'room-pill' + (r.active ? '' : ' off')}>
                  {r.number}
                  <button className="link" title={t('setup.closeRoom')} onClick={() => setClosing({ room_id: r.id, start_date: today, end_date: addDays(today, 2), reason: '' })}>⚒</button>
                </span>
              ))}
              <form className="mini" onSubmit={(e) => { e.preventDefault(); go(() => api('POST', `/v1/hotels/${hotelId}/rooms`, { room_type_id: rt.id, number: room[rt.id] })).then(() => setRoom({ ...room, [rt.id]: '' })); }}>
                <input aria-label={t('setup.number')} placeholder={t('setup.number')} required value={room[rt.id] ?? ''} onChange={(e) => setRoom({ ...room, [rt.id]: e.target.value })} />
                <button type="submit">{t('setup.addRoom')}</button>
              </form>
            </div>
            <ul className="plans">
              {rt.rate_plans.map((p: any) => (
                <li key={p.id}><b>{p.name}</b><small>{p.code} · {p.currency} · {t('setup.prepayment')} %{Math.round(p.prepayment_ratio * 100)} · {p.refundable ? t('setup.refundable') : t('book.nonRefundable')}</small></li>
              ))}
            </ul>
            <form className="mini" onSubmit={(e) => {
              e.preventDefault();
              const p = plan[rt.id];
              go(() => api('POST', `/v1/hotels/${hotelId}/rate-plans`, { room_type_id: rt.id, code: p.code, name: p.name, currency: p.currency || 'EUR', prepayment_ratio: Number(p.prepayment_ratio || 0) / 100, refundable: true }))
                .then(() => setPlan({ ...plan, [rt.id]: { name: '', code: '', prepayment_ratio: '', currency: 'EUR' } }));
            }}>
              <input aria-label={t('common.ratePlan')} placeholder={t('common.ratePlan')} required value={plan[rt.id]?.name ?? ''} onChange={(e) => setPlan({ ...plan, [rt.id]: { ...(plan[rt.id] ?? { code: '', prepayment_ratio: '', currency: 'EUR' }), name: e.target.value } })} />
              <input aria-label={t('setup.code')} placeholder={t('setup.code')} required pattern="[A-Za-z0-9_\-]{1,20}" value={plan[rt.id]?.code ?? ''} onChange={(e) => setPlan({ ...plan, [rt.id]: { ...(plan[rt.id] ?? { name: '', prepayment_ratio: '', currency: 'EUR' }), code: e.target.value } })} />
              <input aria-label={t('setup.prepayment')} placeholder={`${t('setup.prepayment')} %`} type="number" min={0} max={100} value={plan[rt.id]?.prepayment_ratio ?? ''} onChange={(e) => setPlan({ ...plan, [rt.id]: { ...(plan[rt.id] ?? { name: '', code: '', currency: 'EUR' }), prepayment_ratio: e.target.value } })} />
              <button type="submit">{t('setup.addPlan')}</button>
            </form>
          </article>
        ))}
      </div>
      <form className="bulk" onSubmit={(e) => { e.preventDefault(); go(() => api('POST', `/v1/hotels/${hotelId}/room-types`, nt)).then(() => setNt({ code: '', name: '', adult_capacity: 2, child_capacity: 0 })); }}>
        <h2>{t('setup.addType')}</h2>
        <div className="form-grid">
          <Field label={t('setup.code')}><input required pattern="[A-Za-z0-9_\-]{1,20}" value={nt.code} onChange={(e) => setNt({ ...nt, code: e.target.value })} /></Field>
          <Field label={t('common.name')}><input required value={nt.name} onChange={(e) => setNt({ ...nt, name: e.target.value })} /></Field>
          <Field label={t('common.adults')}><input type="number" min={1} max={20} value={nt.adult_capacity} onChange={(e) => setNt({ ...nt, adult_capacity: Number(e.target.value) })} /></Field>
          <Field label={t('common.children')}><input type="number" min={0} max={20} value={nt.child_capacity} onChange={(e) => setNt({ ...nt, child_capacity: Number(e.target.value) })} /></Field>
        </div>
        <div className="form-actions"><button className="primary" type="submit">{t('setup.addType')}</button></div>
      </form>
      {closing && (
        <form className="bulk" onSubmit={(e) => { e.preventDefault(); go(() => api('POST', `/v1/hotels/${hotelId}/room-closures`, closing)).then(() => setClosing(null)); }}>
          <h2>{t('setup.closeRoom')} · {types.flatMap((x) => x.rooms).find((r: any) => r.id === closing.room_id)?.number}</h2>
          <div className="form-grid">
            <Field label={t('common.from')}><input type="date" required value={closing.start_date} onChange={(e) => setClosing({ ...closing, start_date: e.target.value })} /></Field>
            <Field label={t('common.to')}><input type="date" required min={addDays(closing.start_date, 1)} value={closing.end_date} onChange={(e) => setClosing({ ...closing, end_date: e.target.value })} /></Field>
            <Field label={t('setup.reason')}><input value={closing.reason} onChange={(e) => setClosing({ ...closing, reason: e.target.value })} /></Field>
          </div>
          <div className="form-actions"><button type="button" onClick={() => setClosing(null)}>{t('common.cancel')}</button><button className="primary" type="submit">{t('setup.closeRoom')}</button></div>
        </form>
      )}
    </section>
  );
}

export function Alerts() {
  const { api, hotelId, t, locale, version, changed, fail, openRes } = useApp();
  const [rows, setRows] = useState<any[] | null>(null);
  useEffect(() => { api('GET', `/v1/hotels/${hotelId}/alerts`).then((d) => setRows(d.alerts)).catch(fail); }, [version]);
  return (
    <section className="page">
      <header className="page-head"><h1>{t('alerts.title')}</h1></header>
      <ThresholdEditor />
      {!rows ? <Empty>{t('common.loading')}</Empty> : rows.length === 0 ? <Empty>{t('alerts.empty')}</Empty> : (
        <ul className="alerts">
          {rows.map((a) => {
            const resId = a.reason?.reservationId ?? /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.exec(a.dedupe_key ?? '')?.[1];
            return (
              <li key={a.id} className={'alert ' + a.priority}>
                <div>
                  <Chip tone={a.priority === 'high' ? 'red' : a.priority === 'medium' ? 'amber' : 'slate'}>{a.rule_code}</Chip>
                  <b>{alertText(a, t, locale).title}</b>
                  {alertText(a, t, locale).detail && <span className="alert-detail">{alertText(a, t, locale).detail}</span>}
                  <small>{timeLabel(a.created_at, locale)}{a.reason?.balance ? ` · ${money(a.reason.balance, a.reason.currency, locale)}` : ''}</small>
                </div>
                <div className="alert-actions">
                  {resId && <button className="link" onClick={() => openRes(resId)}>{t('chan.open')}</button>}
                  <button onClick={async () => { try { await api('POST', `/v1/hotels/${hotelId}/alerts/${a.id}/close`); changed(); } catch (e) { fail(e); } }}>{t('alerts.close')}</button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
