import React, { useEffect, useState } from 'react';
import { useApp } from './ctx.js';
import { Chip, Drawer, Empty, Field, Modal } from './ui.js';
import { addDays, channelColor, channelName, dateLabel, money, nightsBetween, timeLabel, uid } from './util.js';

type Tab = 'arrivals' | 'departures' | 'inhouse' | 'upcoming';

export function statusOf(r: any, t: (k: string) => string): [string, 'blue' | 'green' | 'amber' | 'red' | 'slate' | 'ink'] {
  if (r.status === 'confirmed' && r.checked_out_at) return [t('status.departed'), 'slate'];
  if (r.status === 'confirmed' && r.checked_in_at) return [t('status.inhouse'), 'green'];
  if (r.status === 'confirmed') return [t('status.confirmed'), 'blue'];
  if (r.status === 'hold') return [t('status.hold'), 'amber'];
  if (r.status === 'cancelled') return [t('status.cancelled'), 'red'];
  return [t(`status.${r.status}`), 'slate'];
}

export function Reservations() {
  const { api, hotelId, today, t, locale, version, openRes, newRes, fail } = useApp();
  const [tab, setTab] = useState<Tab>('arrivals');
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<any[] | null>(null);

  useEffect(() => {
    const p = {
      arrivals: `from=${today}&to=${addDays(today, 1)}&kind=arrival`,
      departures: `from=${today}&to=${addDays(today, 1)}&kind=departure`,
      inhouse: `from=${today}&to=${addDays(today, 1)}&kind=stay`,
      upcoming: `from=${today}&to=${addDays(today, 30)}&kind=arrival`,
    }[tab];
    let live = true;
    setRows(null);
    api('GET', `/v1/hotels/${hotelId}/reservations?${p}${q ? `&q=${encodeURIComponent(q)}` : ''}`)
      .then((d) => live && setRows(tab === 'inhouse' ? d.reservations.filter((r: any) => r.checked_in_at && !r.checked_out_at) : d.reservations)).catch(fail);
    return () => { live = false; };
  }, [tab, q, version]);

  return (
    <section className="page">
      <header className="page-head">
        <h1>{t('nav.reservations')}</h1>
        <div className="toolbar"><button className="primary" onClick={() => newRes()}>+ {t('res.new')}</button></div>
      </header>
      <div className="tabs" role="tablist">
        {(['arrivals', 'departures', 'inhouse', 'upcoming'] as Tab[]).map((k) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{t(`res.tab.${k}`)}</button>
        ))}
        <input className="search" type="search" placeholder={t('res.searchPh')} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {!rows ? <Empty>{t('common.loading')}</Empty> : rows.length === 0 ? <Empty>{t('res.empty')}</Empty> : (
        <table className="list stack">
          <thead><tr><th>{t('common.guest')}</th><th>{t('common.checkIn')} – {t('common.checkOut')}</th><th>{t('common.room')}</th><th>{t('common.channel')}</th><th>{t('common.status')}</th><th className="num">{t('common.total')}</th><th className="num">{t('common.balance')}</th></tr></thead>
          <tbody>
            {rows.map((r) => {
              const [label, tone] = statusOf(r, t);
              return (
                <tr key={r.id} onClick={() => openRes(r.id)} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && openRes(r.id)}>
                  <td><b>{r.guest_name}</b></td>
                  <td>{dateLabel(r.check_in, locale)} – {dateLabel(r.check_out, locale)} <small>· {t('common.nights', { n: nightsBetween(r.check_in, r.check_out) })}</small></td>
                  <td>{(r.rooms ?? []).map((x: any) => x.room ?? '—').join(', ')} <small>{(r.rooms ?? []).map((x: any) => x.room_type).join(', ')}</small></td>
                  <td><span className="swatch" style={{ background: channelColor(r.channel) }} />{channelName(r.channel, t)}</td>
                  <td><Chip tone={tone}>{label}</Chip></td>
                  <td className="num">{money(r.total, r.currency, locale)}</td>
                  <td className={'num' + (Number(r.balance) > 0 ? ' due' : '')}>{r.balance == null ? '–' : money(r.balance, r.currency, locale)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}

export function ReservationDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { api, hotelId, t, locale, version, changed, toast, fail } = useApp();
  const [r, setR] = useState<any>(null);
  const [folio, setFolio] = useState<any>(null);
  const [rooms, setRooms] = useState<any[]>([]);
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState('');
  const [needForce, setNeedForce] = useState(false);
  const base = `/v1/hotels/${hotelId}/reservations/${id}`;

  useEffect(() => {
    api('GET', base).then(setR).catch(fail);
    api('GET', `${base}/folio`).then(setFolio).catch(fail);
    api('GET', `/v1/hotels/${hotelId}/inventory`).then((d) => setRooms(d.room_types)).catch(fail);
  }, [id, version]);

  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    try { await fn(); if (ok) toast(ok); changed(); } catch (e) { fail(e); }
  };
  if (!r) return <Drawer title={t('res.detail')} onClose={onClose}><p>{t('common.loading')}</p></Drawer>;
  const [label, tone] = statusOf(r, t);
  const ota = r.source === 'channel_manager' || r.source === 'external_pms';
  const live = r.status === 'confirmed' && !r.checked_out_at;

  return (
    <Drawer onClose={onClose} title={<><span className="swatch big" style={{ background: channelColor(r.channel) }} /><div><h2>{r.guest_name}</h2><small>{channelName(r.channel, t)}{r.external_id ? ` · ${r.external_id}` : ''}</small></div></>}>
      <div className="res-top">
        <Chip tone={tone}>{label}</Chip>
        <Chip tone={r.payment_status === 'paid' || r.payment_status === 'ota_collected' ? 'green' : 'slate'}>{t(`pay.${r.payment_status}`)}</Chip>
        {r.overbooked && <Chip tone="red">Overbooking</Chip>}
      </div>
      <dl className="facts">
        <div><dt>{t('common.checkIn')}</dt><dd>{dateLabel(r.check_in, locale, { weekday: 'short', day: 'numeric', month: 'short' })}</dd></div>
        <div><dt>{t('common.checkOut')}</dt><dd>{dateLabel(r.check_out, locale, { weekday: 'short', day: 'numeric', month: 'short' })}</dd></div>
        <div><dt>{t('common.total')}</dt><dd>{money(r.total, r.currency, locale)} <small>{t('common.nights', { n: nightsBetween(r.check_in, r.check_out) })}</small></dd></div>
        <div><dt>{t('res.source')}</dt><dd>{t(`src.${r.source}`)}</dd></div>
        {r.commission != null && <div><dt>{t('res.commission')}</dt><dd>{money(r.commission, r.currency, locale)}</dd></div>}
        {r.booked_at && <div><dt>{t('res.booked')}</dt><dd>{timeLabel(r.booked_at, locale)}</dd></div>}
        {r.guest_phone && <div><dt>{t('common.phone')}</dt><dd>{r.guest_phone}</dd></div>}
        {r.guest_email && <div><dt>{t('common.email')}</dt><dd>{r.guest_email}</dd></div>}
        {r.checked_in_at && <div><dt>{t('res.checkedIn')}</dt><dd>{timeLabel(r.checked_in_at, locale)}</dd></div>}
        {r.checked_out_at && <div><dt>{t('res.checkedOut')}</dt><dd>{timeLabel(r.checked_out_at, locale)}</dd></div>}
        {r.cancel_reason && <div><dt>{t('res.cancelReason')}</dt><dd>{r.cancel_reason}</dd></div>}
      </dl>

      <h3>{t('common.room')}</h3>
      {r.rooms.map((line: any) => {
        const type = rooms.find((x) => x.id === line.room_type_id);
        return (
          <div key={line.id} className="room-line">
            <div><b>{line.room_type ?? line.external_room_type}</b><small>{line.rate_plan ?? line.external_rate_plan} · {line.adults} {t('common.adults').toLowerCase()}{line.children ? ` + ${line.children}` : ''}</small></div>
            <select aria-label={t('res.assign')} value={line.room_id ?? ''} disabled={!live || !type}
              onChange={(e) => act(() => api('PUT', `${base}/rooms/${line.id}`, { room_id: e.target.value || null }))}>
              <option value="">{t('res.assign')}…</option>
              {type?.rooms.filter((x: any) => x.active).map((x: any) => <option key={x.id} value={x.id}>{x.number}</option>)}
            </select>
            {live && line.room_id && <button className={line.locked ? 'on' : ''} aria-pressed={!!line.locked} title={t('res.lockHint')}
              onClick={() => act(() => api('POST', `${base}/rooms/${line.id}/lock`, { locked: !line.locked }))}>{line.locked ? `🔒 ${t('res.locked')}` : t('res.lock')}</button>}
            {line.upgraded_from && <small className="muted">⬆ {t('res.upgradedFrom', { type: line.upgraded_from })}</small>}
          </div>
        );
      })}

      <div className="actions">
        {live && !r.checked_in_at && <button className="primary" onClick={() => act(() => api('POST', `${base}/check-in`), t('res.checkedIn'))}>{t('res.checkIn')}</button>}
        {live && r.checked_in_at && <button className="primary" onClick={async () => {
          try { await api('POST', `${base}/check-out`, {}); toast(t('res.checkedOut')); changed(); }
          catch (e: any) { if (e?.code === 'balance_not_zero') setNeedForce(true); fail(e); }
        }}>{t('res.checkOut')}</button>}
        {needForce && live && r.checked_in_at && <button className="danger-ghost" onClick={() => act(() => api('POST', `${base}/check-out`, { force: true }), t('res.checkedOut'))}>{t('res.forceOut')}</button>}
        {(r.status === 'confirmed' || r.status === 'hold') && !r.checked_in_at && (ota
          ? <small className="note">{t('res.otaCancelNote')}</small>
          : <button className="danger-ghost" onClick={() => setCancelling(true)}>{t('res.cancelRes')}</button>)}
      </div>
      {cancelling && (
        <form className="inline-form" onSubmit={(e) => { e.preventDefault(); act(() => api('POST', `${base}/cancel`, { reason }), t('status.cancelled')).then(() => setCancelling(false)); }}>
          <Field label={t('res.cancelReason')}><input required minLength={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          <button className="danger" type="submit">{t('res.cancelRes')}</button>
          <button type="button" onClick={() => setCancelling(false)}>{t('common.cancel')}</button>
        </form>
      )}

      {folio && <Folio folio={folio} base={base} />}
    </Drawer>
  );
}

/** System lines carry a text code + parameters (ADR-007); manual lines show what the desk typed */
export function describeLine(l: { text_code?: string | null; text_params?: any; description: string }, t: (k: string) => string): string {
  const p = l.text_params ?? {};
  switch (l.text_code) {
    case 'accommodation': return [t('folio.accommodation'), p.roomType, p.ratePlan].filter(Boolean).join(' · ');
    case 'online_payment': return `${t('folio.onlinePayment')} (${t(`folio.purpose.${p.purpose}`)})`;
    case 'online_refund': return `${t('folio.refundOnline')} (${t(`folio.purpose.${p.purpose}`)})`;
    case 'reversal': return `${t('folio.reversal')}: ${describeLine({ text_code: p.of?.code, text_params: p.of?.params, description: p.of?.description ?? '' }, t)} (${p.reason})`;
    default: return l.description;
  }
}

function Folio({ folio, base }: { folio: any; base: string }) {
  const { api, t, locale, changed, toast, fail } = useApp();
  const [form, setForm] = useState({ kind: 'charge', description: '', amount: '', method: 'pos' });
  const [reversing, setReversing] = useState<number | null>(null);
  const [why, setWhy] = useState('');
  const c = folio.currency;
  const open = folio.status === 'open';

  return (
    <section className="folio">
      <div className="folio-head">
        <h3>{t('folio.title')}</h3>
        {!open && <Chip tone="slate">{t('folio.closed')}</Chip>}
      </div>
      <div className="folio-sums">
        <div><span>{t('folio.charges')}</span><b>{money(folio.charges, c, locale)}</b></div>
        <div><span>{t('folio.payments')}</span><b>{money(folio.payments, c, locale)}</b></div>
        {Number(folio.refunds) !== 0 && <div><span>{t('folio.refunds')}</span><b>{money(folio.refunds, c, locale)}</b></div>}
        <div className={'bal' + (Number(folio.balance) > 0 ? ' due' : '')}><span>{t('common.balance')}</span><b>{money(folio.balance, c, locale)}</b></div>
      </div>
      <table className="lines">
        <tbody>
          {folio.lines.map((l: any) => (
            <tr key={l.id} className={(l.reverses_line_id ? 'rev' : '') + (l.reversed_by ? ' was-rev' : '')}>
              <td><small>{l.service_date ? dateLabel(l.service_date, locale) : timeLabel(l.posted_at, locale)}</small></td>
              <td>{describeLine(l, t)}{l.method && <small> · {t(`folio.method.${l.method}`)}</small>}</td>
              <td className="num">{money(l.amount, c, locale)}</td>
              <td>{open && !l.reverses_line_id && !l.reversed_by && <button className="link" onClick={() => { setReversing(l.id); setWhy(''); }}>{t('folio.reverse')}</button>}
                {l.reversed_by && <small>{t('folio.reversed')}</small>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {reversing != null && (
        <form className="inline-form" onSubmit={async (e) => {
          e.preventDefault();
          try { await api('POST', `${base}/folio/lines/${reversing}/reverse`, { reason: why }); setReversing(null); changed(); } catch (err) { fail(err); }
        }}>
          <Field label={t('folio.reverseReason')}><input required minLength={3} value={why} onChange={(e) => setWhy(e.target.value)} /></Field>
          <button className="primary" type="submit">{t('folio.reverse')}</button>
          <button type="button" onClick={() => setReversing(null)}>{t('common.cancel')}</button>
        </form>
      )}
      <p className="note">{t('folio.immutable')}</p>
      {open && (
        <form className="folio-add" onSubmit={async (e) => {
          e.preventDefault();
          try {
            await api('POST', `${base}/folio/lines`, { kind: form.kind, description: form.description || t(`folio.kind.${form.kind}`), amount: Number(form.amount).toFixed(2),
              ...(form.kind === 'payment' ? { method: form.method } : {}), idempotency_key: uid() });
            setForm({ ...form, description: '', amount: '' }); toast(t('common.saved')); changed();
          } catch (err) { fail(err); }
        }}>
          <select aria-label={t('folio.addLine')} value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
            {['charge', 'payment', 'refund'].map((k) => <option key={k} value={k}>{t(`folio.kind.${k}`)}</option>)}
          </select>
          {form.kind === 'payment' && (
            <select aria-label={t('folio.method')} value={form.method} onChange={(e) => setForm({ ...form, method: e.target.value })}>
              {['pos', 'cash', 'bank_transfer', 'ota_virtual_card'].map((k) => <option key={k} value={k}>{t(`folio.method.${k}`)}</option>)}
            </select>
          )}
          <input aria-label={t('folio.description')} placeholder={t('folio.description')} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          <input aria-label={t('folio.amount')} placeholder={t('folio.amount')} required inputMode="decimal" pattern="\d+(\.\d{1,2})?" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value.replace(',', '.') })} />
          <button className="primary" type="submit">{t('common.add')}</button>
        </form>
      )}
      {open && Number(folio.balance) === 0 && folio.lines.length > 0 && (
        <button onClick={async () => { try { await api('POST', `${base}/folio/close`); changed(); } catch (e) { fail(e); } }}>{t('folio.closeFolio')}</button>
      )}
    </section>
  );
}

export function NewReservation({ preset, onClose }: { preset?: { roomTypeId?: string; checkIn?: string }; onClose: () => void }) {
  const { api, hotelId, today, t, changed, toast, fail, openRes } = useApp();
  const [types, setTypes] = useState<any[]>([]);
  const ci = preset?.checkIn ?? today;
  const [f, setF] = useState({ check_in: ci, check_out: addDays(ci, 2), room_type_id: preset?.roomTypeId ?? '', rate_plan_id: '', adults: 2, children: 0, name: '', phone: '', email: '', channel: 'phone', nightly_price: '' });
  useEffect(() => {
    api('GET', `/v1/hotels/${hotelId}/inventory`).then((d) => {
      const active = d.room_types.filter((x: any) => x.active);
      setTypes(active);
      const rt = active.find((x: any) => x.id === f.room_type_id) ?? active[0];
      if (rt) setF((v) => ({ ...v, room_type_id: rt.id, rate_plan_id: rt.rate_plans[0]?.id ?? '' }));
    }).catch(fail);
  }, []);
  const rt = types.find((x) => x.id === f.room_type_id);
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });

  return (
    <Modal title={t('res.new')} onClose={onClose}>
      <form className="form-grid" onSubmit={async (e) => {
        e.preventDefault();
        try {
          const r = await api('POST', `/v1/hotels/${hotelId}/reservations`, {
            check_in: f.check_in, check_out: f.check_out, room_type_id: f.room_type_id, rate_plan_id: f.rate_plan_id, adults: Number(f.adults), children: Number(f.children),
            channel: f.channel, guest: { name: f.name, ...(f.phone ? { phone: f.phone } : {}), ...(f.email ? { email: f.email } : {}) },
            ...(f.nightly_price ? { nightly_price: Number(f.nightly_price.replace(',', '.')).toFixed(2) } : {}) });
          toast(t('res.created')); changed(); onClose(); openRes(r.id);
        } catch (err) { fail(err); }
      }}>
        <Field label={t('common.checkIn')}><input type="date" required min={today} value={f.check_in} onChange={(e) => setF({ ...f, check_in: e.target.value, check_out: e.target.value >= f.check_out ? addDays(e.target.value, 1) : f.check_out })} /></Field>
        <Field label={t('common.checkOut')}><input type="date" required min={addDays(f.check_in, 1)} value={f.check_out} onChange={set('check_out')} /></Field>
        <Field label={t('common.roomType')}>
          <select value={f.room_type_id} onChange={(e) => { const x = types.find((y) => y.id === e.target.value); setF({ ...f, room_type_id: e.target.value, rate_plan_id: x?.rate_plans[0]?.id ?? '' }); }}>
            {types.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        </Field>
        <Field label={t('common.ratePlan')}>
          <select value={f.rate_plan_id} onChange={set('rate_plan_id')}>{rt?.rate_plans.filter((p: any) => p.active).map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        </Field>
        <Field label={t('common.adults')}><input type="number" min={1} max={rt?.adult_capacity ?? 9} value={f.adults} onChange={set('adults')} /></Field>
        <Field label={t('common.children')}><input type="number" min={0} max={rt?.child_capacity ?? 9} value={f.children} onChange={set('children')} /></Field>
        <Field label={t('common.name')}><input required value={f.name} onChange={set('name')} autoFocus /></Field>
        <Field label={t('common.phone')}><input type="tel" value={f.phone} onChange={set('phone')} /></Field>
        <Field label={t('common.channel')}>
          <select value={f.channel} onChange={set('channel')}>{['phone', 'walk_in', 'email', 'agency', 'other'].map((c) => <option key={c} value={c}>{t(`ch.${c}`)}</option>)}</select>
        </Field>
        <Field label={t('res.nightlyPrice')} hint={t('res.nightlyPriceHint')}><input inputMode="decimal" value={f.nightly_price} onChange={set('nightly_price')} /></Field>
        <div className="form-actions"><button type="button" onClick={onClose}>{t('common.cancel')}</button><button className="primary" type="submit">{t('res.create')}</button></div>
      </form>
    </Modal>
  );
}
