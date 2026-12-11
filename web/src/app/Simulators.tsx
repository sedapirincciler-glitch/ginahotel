import React, { useEffect, useState } from 'react';
import { useApp } from './ctx.js';
import { Chip, Field } from './ui.js';
import { addDays, channelColor, dateLabel, money, nightsBetween, uid } from './util.js';

const OTAS = [['booking.com', 'Booking.com', 'BOO'], ['expedia', 'Expedia', 'EXP'], ['airbnb', 'Airbnb', 'AIR']] as const;

/** Plays the channel manager: builds the webhook it would send and posts it through our real channel layer */
export function ChannelSimulator() {
  const { api, today, t, locale, changed, openRes, fail, demo } = useApp();
  const [maps, setMaps] = useState<any[]>([]);
  const newId = (ota = 'booking.com') => `${OTAS.find((o) => o[0] === ota)![2]}-${Math.floor(100000 + Math.random() * 899999)}`;
  const [f, setF] = useState({ ota: 'booking.com', status: 'new', externalId: newId(), revision: 1, roomType: 'RT-DLX', ratePlan: 'RP-DLX-FLEX', arrival: addDays(today, 1), departure: addDays(today, 3), adults: 2, name: 'Clara Novak', total: '340', collectedBy: 'hotel' });
  const [last, setLast] = useState<{ eventId: string; booking: any } | null>(null);
  const [result, setResult] = useState<any>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { api('GET', '/demo/info').then((d) => setMaps(d.mappings)).catch(fail); }, []);
  const roomTypes = maps.filter((m) => m.kind === 'room_type');
  const plans = maps.filter((m) => m.kind === 'rate_plan' && m.external_id.startsWith(f.roomType.replace('RT-', 'RP-')));

  const booking = () => ({
    externalId: f.externalId, revision: f.revision, status: f.status, channel: f.ota, arrival: f.arrival, departure: f.departure, currency: 'EUR',
    total: Number(f.total).toFixed(2), taxIncluded: true, commission: (Number(f.total) * (f.ota === 'airbnb' ? 0.03 : f.ota === 'expedia' ? 0.18 : 0.15)).toFixed(2),
    bookedAt: new Date().toISOString(), ...(f.status === 'cancelled' ? { cancelledAt: new Date().toISOString() } : {}),
    rooms: [{ remoteRoomTypeId: f.roomType, ...(f.ratePlan ? { remoteRatePlanId: f.ratePlan } : {}), adults: Number(f.adults), children: 0 }],
    guest: { name: f.name }, payment: { collectedBy: f.collectedBy },
  });
  const send = async (mode: 'normal' | 'again' | 'bad') => {
    setBusy(true);
    try {
      const msg = mode === 'again' && last ? last : { eventId: `evt_${uid()}`, booking: booking() };
      const r = await api('POST', '/demo/channel/send', { booking: msg.booking, event_id: msg.eventId, bad_signature: mode === 'bad' });
      setResult({ ...r, mode, eventId: msg.eventId });
      if (mode === 'normal') { setLast(msg); setF((v) => ({ ...v, revision: v.revision + 1, status: v.status === 'new' ? 'modified' : v.status })); }
      changed();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });

  return (
    <section className="page sim">
      <header className="page-head"><h1>{t('chan.title')}</h1><Chip tone="amber">{t('app.demo')}</Chip></header>
      <p className="lead">{t('chan.intro')}</p>
      <div className="sim-grid">
        <form className="bulk" onSubmit={(e) => { e.preventDefault(); send('normal'); }}>
          <div className="form-grid">
            <Field label={t('chan.ota')}>
              <select value={f.ota} onChange={(e) => setF({ ...f, ota: e.target.value, externalId: newId(e.target.value), revision: 1, status: 'new' })}>
                {OTAS.map(([v, n]) => <option key={v} value={v}>{n}</option>)}
              </select>
            </Field>
            <Field label={t('chan.event')}>
              <select value={f.status} onChange={set('status')}>{['new', 'modified', 'cancelled'].map((s) => <option key={s} value={s}>{t(`chan.event.${s}`)}</option>)}</select>
            </Field>
            <Field label={t('chan.externalId')}>
              <div className="with-btn"><input required value={f.externalId} onChange={set('externalId')} /><button type="button" onClick={() => setF({ ...f, externalId: newId(f.ota), revision: 1, status: 'new' })}>{t('chan.newId')}</button></div>
            </Field>
            <Field label={`${t('common.roomType')} (${t('common.channel').toLowerCase()})`}>
              <select value={f.roomType} onChange={(e) => setF({ ...f, roomType: e.target.value, ratePlan: e.target.value.startsWith('RT-') ? e.target.value.replace('RT-', 'RP-') + '-FLEX' : '' })}>
                {roomTypes.map((m) => <option key={m.external_id} value={m.external_id}>{m.external_id} → {m.name}</option>)}
                <option value="RT-PENTHOUSE">RT-PENTHOUSE → {t('chan.unknownRoom')}</option>
              </select>
            </Field>
            <Field label={t('common.ratePlan')}>
              <select value={f.ratePlan} onChange={set('ratePlan')}>
                {plans.map((m) => <option key={m.external_id} value={m.external_id}>{m.external_id} → {m.name}</option>)}
                {!plans.length && <option value="">–</option>}
              </select>
            </Field>
            <Field label={t('common.name')}><input required value={f.name} onChange={set('name')} /></Field>
            <Field label={t('common.checkIn')}><input type="date" required value={f.arrival} onChange={set('arrival')} /></Field>
            <Field label={t('common.checkOut')}><input type="date" required min={addDays(f.arrival, 1)} value={f.departure} onChange={set('departure')} /></Field>
            <Field label={`${t('common.total')} (EUR)`}><input inputMode="decimal" required value={f.total} onChange={set('total')} /></Field>
            <Field label={t('res.payment')}>
              <select value={f.collectedBy} onChange={set('collectedBy')}><option value="hotel">{t('pay.hotel_to_collect')}</option><option value="ota">{t('pay.ota_collected')}</option></select>
            </Field>
          </div>
          <div className="form-actions wrap">
            <button className="primary" type="submit" disabled={busy}>{t('chan.sendNormal')}</button>
            <button type="button" disabled={busy || !last} onClick={() => send('again')}>{t('chan.sendAgain')}</button>
            <button type="button" className="danger-ghost" disabled={busy} onClick={() => send('bad')}>{t('chan.sendBad')}</button>
          </div>
        </form>

        <div className="sim-out">
          <h2>{t('chan.result')}</h2>
          {!result ? <p className="note">{t('chan.postman').replace('{id}', demo?.channelConnectionId ?? '{id}')}</p> : (
            <>
              <div className={'http ' + (result.http_status === 200 ? 'ok' : 'bad')}>HTTP {result.http_status}</div>
              <ol className="steps">
                {result.steps.map((s: any) => <li key={s.step} className={s.ok ? 'ok' : 'bad'}><b>{t(`chan.step.${s.step}`)}</b><span>{stepText(s, t)}</span></li>)}
              </ol>
              {result.reservation_id && result.http_status === 200 && <button onClick={() => openRes(result.reservation_id)}>{t('chan.open')} →</button>}
              <details>
                <summary>{t('chan.payload')}</summary>
                <pre>{`POST /v1/channel-connections/${demo?.channelConnectionId ?? ':id'}/webhook\nx-signature: ${result.headers['x-signature']}\n\n${JSON.stringify(result.payload, null, 2)}`}</pre>
              </details>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

function stepText(s: any, t: (k: string, p?: any) => string) {
  switch (s.step) {
    case 'signature': return t(s.ok ? 'chan.ok.signature' : 'chan.fail.signature');
    case 'inbox': return t(s.detail?.duplicate ? 'chan.inbox.dup' : 'chan.inbox.new');
    case 'process': return t('chan.process', { p: s.detail.processed, i: s.detail.ignored, e: s.detail.error });
    case 'reservation': return [t('chan.res', { status: t(`status.${s.detail.status}`), v: s.detail.external_version }), s.detail.overbooked ? t('chan.overbooked') : '', s.detail.unmapped ? t('chan.unmapped') : ''].filter(Boolean).join(' ');
    case 'ari': return s.detail.sent ? `${t('chan.ari', { n: s.detail.sent })}: ${s.detail.updates.map((u: any) => `${u.remoteRoomTypeId} ${u.dateFrom}→${u.dateTo} = ${u.availability ?? u.price}`).join(' · ')}` : t('chan.ariNone');
    default: return '';
  }
}

/** The guest's side: the booking engine on the hotel's own website */
export function WebBooking() {
  const { api, hotelId, hotelName, today, t, locale, changed, fail, openRes } = useApp();
  const [q, setQ] = useState({ check_in: addDays(today, 7), check_out: addDays(today, 10), adults: 2 });
  const [offers, setOffers] = useState<any[] | null>(null);
  const [pick, setPick] = useState<any>(null);
  const [guest, setGuest] = useState({ name: '', email: '', phone: '' });
  const [held, setHeld] = useState<any>(null);
  const [pay, setPay] = useState<any>(null);
  const [done, setDone] = useState<'ok' | 'fail' | null>(null);
  const reset = () => { setOffers(null); setPick(null); setHeld(null); setPay(null); setDone(null); };
  const n = nightsBetween(q.check_in, q.check_out);

  return (
    <section className="page booking">
      <header className="page-head"><h1>{t('book.title')}</h1><Chip tone="amber">{t('app.demo')}</Chip></header>
      <p className="lead">{t('book.intro')}</p>
      <div className="site">
        <div className="site-hero"><b>{hotelName}</b><span>Alaçatı · Çeşme</span></div>
        {!held && (
          <form className="site-search" onSubmit={async (e) => { e.preventDefault(); reset(); try { setOffers((await api('POST', `/v1/booking/hotels/${hotelId}/quote`, q)).offers); } catch (err) { fail(err); } }}>
            <Field label={t('common.checkIn')}><input type="date" min={today} value={q.check_in} onChange={(e) => setQ({ ...q, check_in: e.target.value, check_out: e.target.value >= q.check_out ? addDays(e.target.value, 1) : q.check_out })} /></Field>
            <Field label={t('common.checkOut')}><input type="date" min={addDays(q.check_in, 1)} value={q.check_out} onChange={(e) => setQ({ ...q, check_out: e.target.value })} /></Field>
            <Field label={t('common.adults')}><input type="number" min={1} max={4} value={q.adults} onChange={(e) => setQ({ ...q, adults: Number(e.target.value) })} /></Field>
            <button className="primary" type="submit">{t('book.search')}</button>
          </form>
        )}
        {offers && !pick && (offers.length === 0 ? <p className="empty">{t('book.noOffer')}</p> : (
          <div className="offers">
            {offers.map((o) => (
              <article key={o.ratePlanId} className="offer">
                <div><h3>{o.roomTypeName}</h3><small>{o.ratePlanName} · {o.refundable ? t('book.refundable') : t('book.nonRefundable')}</small></div>
                <div className="offer-price"><b>{money(o.total, o.currency, locale)}</b><small>{t('book.perStay', { n })}</small>
                  <small>{o.prepaymentRatio > 0 ? t('book.prepay', { amount: money(o.prepaymentAmount, o.currency, locale) }) : t('book.payAtHotel')}</small></div>
                <button className="primary" onClick={() => setPick(o)}>{t('book.choose')}</button>
              </article>
            ))}
          </div>
        ))}
        {pick && !held && (
          <form className="site-guest" onSubmit={async (e) => {
            e.preventDefault();
            try {
              const h = await api('POST', `/v1/booking/hotels/${hotelId}/holds`, { ...q, children: 0, room_type_id: pick.roomTypeId, rate_plan_id: pick.ratePlanId,
                guest: { name: guest.name, ...(guest.email ? { email: guest.email } : {}), ...(guest.phone ? { phone: guest.phone } : {}) }, idempotency_key: `web-${uid()}` });
              setHeld(h); changed();
              if (h.status === 'hold') setPay(await api('POST', `/v1/booking/reservations/${h.id}/payment?guest_token=${encodeURIComponent(h.guest_token)}`, { return_url: 'https://example.com/thanks' }));
              else setDone('ok');
            } catch (err) { fail(err); }
          }}>
            <h3>{pick.roomTypeName} · {pick.ratePlanName} · {money(pick.total, pick.currency, locale)}</h3>
            <h4>{t('book.yourDetails')}</h4>
            <div className="form-grid">
              <Field label={t('common.name')}><input required value={guest.name} onChange={(e) => setGuest({ ...guest, name: e.target.value })} autoFocus /></Field>
              <Field label={t('common.email')}><input type="email" value={guest.email} onChange={(e) => setGuest({ ...guest, email: e.target.value })} /></Field>
              <Field label={t('common.phone')}><input type="tel" value={guest.phone} onChange={(e) => setGuest({ ...guest, phone: e.target.value })} /></Field>
            </div>
            <div className="form-actions"><button type="button" onClick={() => setPick(null)}>{t('common.cancel')}</button><button className="primary" type="submit">{t('book.hold')}</button></div>
          </form>
        )}
        {held && pay && !done && (
          <div className="paypage">
            <Chip tone="amber">{t('book.held')}</Chip>
            <h3>{t('book.payPage')}</h3>
            <p className="note">{t('book.payNote')}</p>
            <div className="pay-amount">{money(pay.amount, pay.currency, locale)}</div>
            <code className="url">{pay.checkout_url}</code>
            <div className="form-actions">
              <button className="danger-ghost" onClick={async () => { try { await api('POST', '/demo/payment/complete', { provider_payment_id: pay.checkout_url.split('/').pop(), status: 'failed' }); setDone('fail'); changed(); } catch (e) { fail(e); } }}>{t('book.fail')}</button>
              <button className="primary" onClick={async () => { try { await api('POST', '/demo/payment/complete', { provider_payment_id: pay.checkout_url.split('/').pop(), status: 'captured' }); setDone('ok'); changed(); } catch (e) { fail(e); } }}>{t('book.pay')}</button>
            </div>
          </div>
        )}
        {done && (
          <div className={'site-done ' + done}>
            <h3>{done === 'ok' ? t('book.confirmed') : t('book.failed')}</h3>
            <p>{dateLabel(q.check_in, locale)} – {dateLabel(q.check_out, locale)} · {pick?.roomTypeName}</p>
            <div className="form-actions">
              <button onClick={() => openRes(held.id)}>{t('chan.open')} →</button>
              <button className="primary" onClick={reset}>{t('book.again')}</button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
