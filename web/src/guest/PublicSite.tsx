/**
 * The hotel's public website and booking engine (ADR-019). Same components for the real site (/s/:slug), the engine
 * embedded in the hotel's own site (/book/:slug in a frame) and the panel preview.
 */
import React, { useEffect, useState } from 'react';
import { translate, type Locale } from '../i18n.js';

type Api = (method: string, url: string, body?: unknown) => Promise<any>;
/** How a payment is completed: the real app sends the guest to the provider; the demo plays the provider */
export type PayHandler = (p: { checkoutUrl: string; reservationId: string; guestToken: string; amount: string; currency: string }) => Promise<'ok' | 'fail' | 'redirected'>;

const addDays = (d: string, n: number) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const fmt = (v: string | number, cur: string, l: Locale) => new Intl.NumberFormat(l === 'tr' ? 'tr-TR' : 'en-GB', { style: 'currency', currency: cur, maximumFractionDigits: 0 }).format(Number(v));

export function PublicSite({ api, slug, locale: initial, mode, onPay, today = todayStr() }: { api: Api; slug: string; locale: Locale; mode: 'site' | 'book'; onPay: PayHandler; today?: string }) {
  const [locale, setLocale] = useState<Locale>(initial);
  const t = (k: string, p?: Record<string, unknown>) => translate(locale, k, p);
  const [s, setS] = useState<any>(null);
  const [err, setErr] = useState(false);
  const [booking, setBooking] = useState(mode === 'book');
  useEffect(() => { api('GET', `/v1/public/sites/${slug}?lang=${locale}`).then(setS).catch(() => setErr(true)); }, [slug, locale]);
  if (err) return <div className="ps ps-missing"><p>{t('ps.missing')}</p></div>;
  if (!s) return <div className="ps"><p className="ps-pad">…</p></div>;
  const Lang = () => <div className="ps-lang">{(['tr', 'en'] as Locale[]).map((l) => <button key={l} className={l === locale ? 'on' : ''} onClick={() => setLocale(l)}>{l.toUpperCase()}</button>)}</div>;

  if (mode === 'book' || !s.site_enabled) return (
    <div className={`ps ps-${s.theme} ps-book`}>
      <header className="ps-top"><b>{s.name}</b><Lang /></header>
      {s.booking_enabled ? <BookingFlow api={api} site={s} t={t} locale={locale} onPay={onPay} today={today} /> : <p className="ps-pad">{t('ps.noBooking')}</p>}
    </div>
  );

  const info = s.info ?? {};
  return (
    <div className={`ps ps-${s.theme}`}>
      <header className="ps-top"><b>{s.name}</b><nav><a href="#ps-rooms">{t('ps.rooms')}</a><a href="#ps-info">{t('ps.info')}</a></nav><Lang /></header>
      <section className="ps-hero">
        <h1>{s.headline ?? s.name}</h1>
        {info.city && <p>{info.city}</p>}
        {s.booking_enabled && <button className="ps-cta" onClick={() => setBooking(true)}>{t('ps.book')}</button>}
      </section>
      {booking && (
        <section className="ps-panel"><BookingFlow api={api} site={s} t={t} locale={locale} onPay={onPay} today={today} /><button className="ps-link" onClick={() => setBooking(false)}>{t('ps.close')}</button></section>
      )}
      {s.description && <section className="ps-sec"><p className="ps-lead">{s.description}</p></section>}
      <section className="ps-sec" id="ps-rooms">
        <h2>{t('ps.rooms')}</h2>
        <div className="ps-rooms">
          {s.room_types.map((r: any) => (
            <article key={r.id} className="ps-room">
              <div className="ps-photo" aria-hidden="true">{r.name.slice(0, 1)}</div>
              <h3>{r.name}</h3>
              <p className="ps-meta">{[r.size_m2 && `${r.size_m2} m²`, r.beds, r.view, t('ps.guests', { n: r.adult_capacity })].filter(Boolean).join(' · ')}</p>
              {r.description && <p>{r.description}</p>}
              {r.amenities?.length > 0 && <p className="ps-tags">{r.amenities.map((a: string) => t(`am.${a}`)).join(' · ')}</p>}
              {r.from_price && <p className="ps-price">{t('ps.from', { v: fmt(r.from_price, r.currency ?? 'EUR', locale) })}</p>}
            </article>
          ))}
        </div>
      </section>
      <section className="ps-sec ps-cols" id="ps-info">
        <div>
          <h2>{t('ps.info')}</h2>
          <ul className="ps-list">
            <li>{t('ps.checkin', { v: info.check_in_from })}</li><li>{t('ps.checkout', { v: info.check_out_until })}</li>
            {info.breakfast && <li>{t('ps.breakfast', { v: info.breakfast })}</li>}
            {info.rules && <li>{info.rules.children_allowed ? (info.rules.child_min_age ? t('ps.kidsFrom', { n: info.rules.child_min_age }) : t('ps.kids')) : t('ps.noKids')}</li>}
            {info.rules && <li>{info.rules.pets_allowed ? t('ps.pets') : t('ps.noPets')}</li>}
          </ul>
          {info.rules?.extra && <p>{info.rules.extra}</p>}
        </div>
        <div>
          <h2>{t('ps.amenities')}</h2>
          <p className="ps-tags">{(info.amenities ?? []).map((a: string) => t(`am.${a}`)).join(' · ')}</p>
          <h2>{t('ps.find')}</h2>
          <p>{[info.address, info.city].filter(Boolean).join(', ')}</p>
          {info.directions && <p>{info.directions}</p>}
          {info.phone && <p><a href={`tel:${info.phone.replace(/\s/g, '')}`}>{info.phone}</a></p>}
        </div>
      </section>
      <footer className="ps-foot">{s.name} · {t('ps.powered')}</footer>
    </div>
  );
}

/** Search → choose → details → payment (booking engine rules: prices from the server, a hold for 15 minutes) */
export function BookingFlow({ api, site, t, locale, onPay, today }: { api: Api; site: any; t: (k: string, p?: Record<string, unknown>) => string; locale: Locale; onPay: PayHandler; today: string }) {
  const [q, setQ] = useState({ check_in: addDays(today, 7), check_out: addDays(today, 10), adults: 2 });
  const [offers, setOffers] = useState<any[] | null>(null);
  const [pick, setPick] = useState<any>(null);
  const [guest, setGuest] = useState({ name: '', email: '', phone: '' });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [done, setDone] = useState<'ok' | 'fail' | 'redirected' | null>(null);
  const nights = Math.round((Date.parse(q.check_out) - Date.parse(q.check_in)) / 86400000);
  const search = async (e: React.FormEvent) => {
    e.preventDefault(); setMsg(null); setPick(null); setBusy(true);
    try { setOffers((await api('POST', `/v1/booking/hotels/${site.hotel_id}/quote`, { ...q, children: 0 })).offers); } catch { setMsg(t('ps.error')); } finally { setBusy(false); }
  };
  const book = async (e: React.FormEvent) => {
    e.preventDefault(); setMsg(null); setBusy(true);
    try {
      const h = await api('POST', `/v1/booking/hotels/${site.hotel_id}/holds`, { ...q, children: 0, room_type_id: pick.roomTypeId, rate_plan_id: pick.ratePlanId,
        guest: { name: guest.name.trim(), ...(guest.email ? { email: guest.email.trim() } : {}), ...(guest.phone ? { phone: guest.phone.trim() } : {}) },
        idempotency_key: `site-${Date.now()}-${Math.random().toString(36).slice(2, 10)}` });
      if (h.status !== 'hold') { setDone('ok'); return; }
      const p = await api('POST', `/v1/booking/reservations/${h.id}/payment?guest_token=${encodeURIComponent(h.guest_token)}`, { return_url: `${location.origin.startsWith('https') ? location.origin : 'https://app.ginahotel.com'}/book/${site.slug}?paid=${h.id}` });
      setDone(await onPay({ checkoutUrl: p.checkout_url, reservationId: h.id, guestToken: h.guest_token, amount: p.amount, currency: p.currency }));
    } catch { setMsg(t('ps.error')); } finally { setBusy(false); }
  };
  if (done) return (
    <div className={'ps-done ' + done}>
      <h3>{t(done === 'ok' ? 'ps.confirmed' : done === 'fail' ? 'ps.failed' : 'ps.redirected')}</h3>
      {pick && <p>{new Date(q.check_in).toLocaleDateString(locale)} – {new Date(q.check_out).toLocaleDateString(locale)} · {pick.roomTypeName}</p>}
      <button className="ps-btn" onClick={() => { setDone(null); setPick(null); setOffers(null); }}>{t('ps.again')}</button>
    </div>
  );
  return (
    <div className="ps-flow">
      {!pick && (
        <form className="ps-search" onSubmit={search}>
          <label>{t('ps.arrive')}<input type="date" min={today} value={q.check_in} onChange={(e) => setQ({ ...q, check_in: e.target.value, check_out: e.target.value >= q.check_out ? addDays(e.target.value, 1) : q.check_out })} /></label>
          <label>{t('ps.leave')}<input type="date" min={addDays(q.check_in, 1)} value={q.check_out} onChange={(e) => setQ({ ...q, check_out: e.target.value })} /></label>
          <label>{t('ps.adults')}<input type="number" min={1} max={6} value={q.adults} onChange={(e) => setQ({ ...q, adults: Number(e.target.value) })} /></label>
          <button className="ps-btn" disabled={busy}>{t('ps.search')}</button>
        </form>
      )}
      {offers && !pick && (offers.length === 0 ? <p className="ps-pad">{t('ps.none')}</p> : (
        <div className="ps-offers">
          {offers.map((o) => (
            <article key={o.ratePlanId} className="ps-offer">
              <div><b>{o.roomTypeName}</b><span>{o.ratePlanName} · {o.refundable ? t('ps.refundable') : t('ps.nonRefundable')}</span></div>
              <div className="ps-offer-p"><b>{fmt(o.total, o.currency, locale)}</b><span>{t('ps.nights', { n: nights })}</span>
                <span>{o.prepaymentRatio > 0 ? t('ps.prepay', { v: fmt(o.prepaymentAmount, o.currency, locale) }) : t('ps.payAtHotel')}</span></div>
              <button className="ps-btn" onClick={() => setPick(o)}>{t('ps.choose')}</button>
            </article>
          ))}
        </div>
      ))}
      {pick && (
        <form className="ps-guest" onSubmit={book}>
          <p><b>{pick.roomTypeName}</b> · {pick.ratePlanName} · {fmt(pick.total, pick.currency, locale)}</p>
          <label>{t('ps.name')}<input required maxLength={200} value={guest.name} onChange={(e) => setGuest({ ...guest, name: e.target.value })} /></label>
          <label>{t('ps.email')}<input type="email" required maxLength={200} value={guest.email} onChange={(e) => setGuest({ ...guest, email: e.target.value })} /></label>
          <label>{t('ps.phone')}<input type="tel" maxLength={40} value={guest.phone} onChange={(e) => setGuest({ ...guest, phone: e.target.value })} /></label>
          <p className="ps-small">{t('ps.cardSafe')}</p>
          <div className="ps-row"><button type="button" className="ps-link" onClick={() => setPick(null)}>{t('ps.back')}</button><button className="ps-btn" disabled={busy}>{t('ps.pay')}</button></div>
        </form>
      )}
      {msg && <p className="ps-err">{msg}</p>}
    </div>
  );
}
