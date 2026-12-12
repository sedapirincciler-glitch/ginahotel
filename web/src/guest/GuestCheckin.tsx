/**
 * The guest's self check-in pages (link from WhatsApp/SMS, ADR-013). No login: the link's token is the credential.
 * The identity provider's camera screens are rendered by `provider` (the provider's web SDK in production; a stand-in in the demo).
 * The door code itself is never shown here: it comes by message on the arrival day.
 */
import React, { useEffect, useRef, useState, type ReactNode } from 'react';
import { translate, type Locale } from '../i18n.js';

type Api = (method: string, url: string, body?: unknown) => Promise<any>;
export interface ProviderProps { session: { session_ref: string; client_token: string; provider: string }; ordinal: number; firstName: string; locale: Locale; onDone: () => void }

export function GuestCheckin({ api, token, locale: initial, provider, onCheckout }: { api: Api; token: string; locale: Locale; provider: (p: ProviderProps) => ReactNode; onCheckout: (url: string, paymentId: string, done: () => void) => void }) {
  const [locale, setLocale] = useState<Locale>(initial);
  const t = (k: string, p?: Record<string, unknown>) => translate(locale, k, p);
  const [v, setV] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState<'home' | 'consent' | 'provider' | 'arrival' | 'done'>('home');
  const [ordinal, setOrdinal] = useState(1);
  const [c1, setC1] = useState(false), [c2, setC2] = useState(false), [cErr, setCErr] = useState(false);
  const [session, setSession] = useState<ProviderProps['session'] | null>(null);
  const [arrival, setArrival] = useState('14:00–16:00');
  const [busy, setBusy] = useState(false);

  const load = async () => { try { const d = await api('GET', `/v1/checkin/${token}`); setV(d); setError(null); return d; } catch (e: any) { setError(e?.code ?? 'internal'); return null; } };
  useEffect(() => { load(); }, [token]);

  if (error) return <div className="g-page"><Header t={t} locale={locale} setLocale={setLocale} /><div className="g-body"><h1>{t('g.badLink')}</h1><p>{t('g.badLinkHint')}</p></div></div>;
  if (!v) return <div className="g-page"><div className="g-body"><p>{t('common.loading')}</p></div></div>;

  const dateFmt = (d: string) => new Intl.DateTimeFormat(locale === 'tr' ? 'tr-TR' : 'en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(d + 'T00:00:00Z'));
  const nights = Math.round((Date.parse(v.check_out) - Date.parse(v.check_in)) / 86400000);
  const guests: any[] = v.guests;
  const done = (g: any) => g.status === 'verified' || g.status === 'approved_manually';
  const next = guests.find((g) => !done(g) && g.status !== 'manual_review' && g.status !== 'rejected');
  const allDone = guests.every(done);
  const money = (n: number) => new Intl.NumberFormat(locale === 'tr' ? 'tr-TR' : 'en-GB', { style: 'currency', currency: v.currency }).format(n);

  const startGuest = async (n: number) => {
    setOrdinal(n);
    const g = guests.find((x) => x.ordinal === n);
    if (!g.consent) { setC1(false); setC2(false); setStep('consent'); return; }
    await begin(n);
  };
  const begin = async (n: number) => {
    setBusy(true);
    try { setSession(await api('POST', `/v1/checkin/${token}/guests/${n}/verification`, { locale })); setStep('provider'); }
    catch (e: any) { setError(null); await load(); setStep('home'); }
    finally { setBusy(false); }
  };

  return (
    <div className="g-page">
      <Header t={t} locale={locale} setLocale={setLocale} hotel={v.hotel} />
      {step !== 'home' && step !== 'done' && <div className="g-progress">{['consent', 'provider', 'arrival'].map((s, i) => <i key={s} className={['consent', 'provider', 'arrival'].indexOf(step) >= i ? 'on' : ''} />)}</div>}

      {step === 'home' && (
        <div className="g-body">
          {v.door ? (
            <>
              <h1>{t('g.doorTitle', { name: v.first_name })}</h1>
              <p>{t('g.doorHint', { room: v.room ?? '' })}</p>
              <p className="g-note">{t('g.doorValid', { from: new Date(v.door.valid_from).toLocaleString(locale), to: new Date(v.door.valid_to).toLocaleString(locale) })}</p>
            </>
          ) : (
            <>
              <h1>{allDone ? t('g.allDone') : t('g.title')}</h1>
              <p>{allDone ? t('g.allDoneHint', { date: dateFmt(v.check_in), time: v.pin_from }) : t('g.lead')}</p>
            </>
          )}
          <div className="g-card">
            <span className="g-muted">{t('g.booking')}</span>
            <b>{dateFmt(v.check_in)} – {dateFmt(v.check_out)} · {t('common.nights', { n: nights })}</b>
            <span>{v.room_type}</span>
          </div>
          <ul className="g-guests">
            {guests.map((g) => (
              <li key={g.ordinal}>
                <span>{t('g.guestN', { n: g.ordinal })}</span>
                <em className={'g-st ' + (done(g) ? 'ok' : g.status === 'manual_review' || g.status === 'rejected' ? 'bad' : 'wait')}>{t(`g.st.${g.status}`)}</em>
                {!done(g) && g.status !== 'manual_review' && g.status !== 'rejected' && !v.door && <button className="g-link" disabled={busy} onClick={() => startGuest(g.ordinal)}>{g.attempts > 0 ? t('g.tryAgain', { n: 3 - g.attempts }) : t('g.start')}</button>}
              </li>
            ))}
          </ul>
          {guests.some((g) => g.status === 'pending' && g.attempts > 0) && <p className="g-warn">{t('g.lowMatch')}</p>}
          {guests.some((g) => g.status === 'manual_review') && <p className="g-warn">{t('g.review')}</p>}
          {!v.door && (next ? <button className="g-btn" disabled={busy} onClick={() => startGuest(next.ordinal)}>{t('g.verifyGuest', { n: next.ordinal })}</button>
            : allDone ? <button className="g-btn" onClick={() => setStep('arrival')}>{v.arrival_window ? t('g.changeArrival') : t('g.continue')}</button> : null)}
          {v.door && v.info?.[locale] && <StayInfo info={v.info[locale]} t={t} />}
          {/* ADR-024: with guest chat on, requests go through the chat; otherwise the request form (T-05) */}
          <GuestChat api={api} token={token} t={t} locale={locale} fallback={v.door ? <GuestRequest api={api} token={token} t={t} /> : null} />
          <p className="g-muted small">{t('g.privacyShort')}</p>
        </div>
      )}

      {step === 'consent' && (
        <div className="g-body">
          <h1>{t('g.consentTitle', { n: ordinal })}</h1>
          <p>{t('g.consentLead')}</p>
          <label className="g-check"><input type="checkbox" checked={c1} onChange={() => { setC1(!c1); setCErr(false); }} />{t('g.privacy')}</label>
          <label className="g-check"><input type="checkbox" checked={c2} onChange={() => { setC2(!c2); setCErr(false); }} />{t('g.biometric')}</label>
          {cErr && <p className="g-err">{t('g.consentRequired')}</p>}
          <button className="g-btn" disabled={busy} onClick={async () => {
            if (!c1 || !c2) { setCErr(true); return; }
            try { await api('POST', `/v1/checkin/${token}/guests/${ordinal}/consent`, { privacy: true, biometric: true }); await begin(ordinal); } catch { setCErr(true); }
          }}>{t('g.start')}</button>
          <p className="g-muted small">{t('g.noConsent')}</p>
          <button className="g-link" onClick={() => setStep('home')}>{t('g.back')}</button>
        </div>
      )}

      {step === 'provider' && session && provider({ session, ordinal, firstName: v.first_name, locale, onDone: async () => { await load(); setSession(null); setStep('home'); } })}

      {step === 'arrival' && (
        <div className="g-body">
          <h1>{t('g.arrivalTitle')}</h1>
          <label className="g-field">{t('g.arrivalWindow')}
            <select value={arrival} onChange={(e) => setArrival(e.target.value)}>{['14:00–16:00', '16:00–18:00', '18:00–20:00', '20:00–22:00', '22:00+'].map((w) => <option key={w}>{w}</option>)}</select>
          </label>
          {v.paid_by_ota ? <p className="g-note">{t('g.otaPaid')}</p> : v.balance > 0 ? (
            <div className="g-card">
              <b>{t('g.balanceTitle')}</b>
              <div className="g-row"><span>{t('g.total')}</span><span>{money(v.total)}</span></div>
              <div className="g-row strong"><span>{t('g.balance')}</span><span>{money(v.balance)}</span></div>
              <button className="g-btn" disabled={busy} onClick={async () => {
                setBusy(true);
                try {
                  await api('POST', `/v1/checkin/${token}/arrival`, { arrival_window: arrival, pay_choice: 'now' });
                  const p = await api('POST', `/v1/checkin/${token}/payment`, { return_url: `${location.origin}/#checkin=${token}` });
                  onCheckout(p.checkout_url, p.payment_id, async () => { await load(); setStep('done'); });
                } catch { /* stays here */ } finally { setBusy(false); }
              }}>{t('g.payNow', { v: money(v.balance) })}</button>
              <button className="g-btn ghost" disabled={busy} onClick={async () => { await api('POST', `/v1/checkin/${token}/arrival`, { arrival_window: arrival, pay_choice: 'later' }); await load(); setStep('done'); }}>{t('g.payLater')}</button>
              <p className="g-muted small">{t('g.cardSafe')}</p>
            </div>
          ) : <p className="g-note">{t('g.nothingDue')}</p>}
          {(v.paid_by_ota || v.balance <= 0) && <button className="g-btn" onClick={async () => { await api('POST', `/v1/checkin/${token}/arrival`, { arrival_window: arrival }); await load(); setStep('done'); }}>{t('g.continue')}</button>}
        </div>
      )}

      {step === 'done' && (
        <div className="g-body">
          <div className="g-ok" aria-hidden="true">✓</div>
          <h1>{t('g.readyTitle')}</h1>
          <p>{t('g.readyHint', { date: dateFmt(v.check_in), time: v.pin_from })}</p>
          <button className="g-link" onClick={() => setStep('home')}>{t('g.back')}</button>
        </div>
      )}
    </div>
  );
}

function Header({ t, locale, setLocale, hotel }: { t: (k: string) => string; locale: Locale; setLocale: (l: Locale) => void; hotel?: string }) {
  return (
    <header className="g-head">
      <div><b>{hotel ?? ''}</b><span>{t('g.subtitle')}</span></div>
      <div className="g-lang">{(['tr', 'en'] as Locale[]).map((l) => <button key={l} className={l === locale ? 'on' : ''} aria-pressed={l === locale} onClick={() => setLocale(l)}>{l.toUpperCase()}</button>)}</div>
    </header>
  );
}

/** Production stand-in until the identity provider's web SDK is wired (it would mount here with the client token) */
export function ProviderSdkPlaceholder({ locale, onDone }: ProviderProps) {
  return <div className="g-body"><h1>{translate(locale, 'g.sdkTitle')}</h1><p>{translate(locale, 'g.sdkHint')}</p><button className="g-btn" onClick={onDone}>{translate(locale, 'g.back')}</button></div>;
}

/** T-05: the guest asks for something or reports a problem; it becomes a task for the hotel */
function GuestRequest({ api, token, t }: { api: Api; token: string; t: (k: string, p?: Record<string, unknown>) => string }) {
  const [cat, setCat] = useState<'request' | 'issue'>('request');
  const [text, setText] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(false);
  const send = async () => {
    setBusy(true); setErr(false);
    try { await api('POST', `/v1/checkin/${token}/requests`, { text: text.trim(), category: cat }); setSent(true); setText(''); }
    catch { setErr(true); } finally { setBusy(false); }
  };
  return (
    <div className="g-card">
      <b>{t('g.req.title')}</b>
      {sent ? <p>{t('g.req.sent')}</p> : (
        <>
          <div className="g-seg">
            {(['request', 'issue'] as const).map((c) => <button key={c} className={cat === c ? 'on' : ''} onClick={() => setCat(c)}>{t(`g.req.${c}`)}</button>)}
          </div>
          <textarea rows={3} value={text} maxLength={1000} placeholder={t(cat === 'issue' ? 'g.req.issueHint' : 'g.req.requestHint')} onChange={(e) => setText(e.target.value)} />
          {err && <p className="g-err">{t('g.req.failed')}</p>}
          <button className="g-btn" disabled={busy || text.trim().length < 3} onClick={send}>{t('g.req.send')}</button>
        </>
      )}
      {sent && <button className="g-link" onClick={() => setSent(false)}>{t('g.req.another')}</button>}
    </div>
  );
}

/** ADR-024: ask the hotel; the assistant answers from Tesisim, requests become tasks, the team can take over */
function GuestChat({ api, token, t, locale, fallback }: { api: Api; token: string; t: (k: string, p?: Record<string, unknown>) => string; locale: Locale; fallback: ReactNode }) {
  const [d, setD] = useState<{ status: string; messages: any[] } | null | false>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { api('GET', `/v1/checkin/${token}/chat`).then(setD).catch(() => setD(false)); }, [token]);
  // the team may answer while the page is open
  useEffect(() => {
    if (!d) return;
    const i = setInterval(() => api('GET', `/v1/checkin/${token}/chat`).then(setD).catch(() => {}), 15000);
    return () => clearInterval(i);
  }, [!!d]);
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); }, [d && d.messages.length]);
  if (d === null) return null;
  if (d === false) return <>{fallback}</>;
  const send = async () => {
    const body = text.trim();
    if (!body) return;
    setBusy(true); setErr(null);
    try { setD(await api('POST', `/v1/checkin/${token}/chat`, { text: body, locale })); setText(''); }
    catch (e: any) { setErr(e?.code === 'chat_rate_limited' ? t('g.chat.limit') : t('g.chat.failed')); } finally { setBusy(false); }
  };
  return (
    <div className="g-card g-chat">
      <b>{t('g.chat.title')}</b>
      <span className="g-muted small">{t(d.status === 'staff' ? 'g.chat.team' : 'g.chat.lead')}</span>
      <div className="g-chat-log" aria-live="polite">
        {d.messages.length === 0 && <p className="g-muted small">{t('g.chat.empty')}</p>}
        {d.messages.map((m) => (
          <div key={m.id} className={'g-msg ' + m.sender}>
            {m.sender !== 'guest' && <small>{m.sender === 'staff' ? m.staff_name || t('g.chat.teamName') : t('g.chat.assistant')}</small>}
            <span>{m.text}</span>
          </div>
        ))}
        <div ref={end} />
      </div>
      {err && <p className="g-err">{err}</p>}
      <div className="g-chat-input">
        <input value={text} maxLength={1000} placeholder={t('g.chat.placeholder')} aria-label={t('g.chat.placeholder')} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !busy && send()} />
        <button className="g-btn" disabled={busy || !text.trim()} onClick={send}>{t('g.chat.send')}</button>
      </div>
      <p className="g-muted small">{t('g.chat.privacy')}</p>
    </div>
  );
}

/** P-04: Wi-Fi and the house manual, once the door code has been sent */
function StayInfo({ info, t }: { info: any; t: (k: string, p?: Record<string, unknown>) => string }) {
  return (
    <div className="g-card">
      <b>{t('g.info.title')}</b>
      {info.wifi && <div className="g-row"><span>{t('g.info.wifi')}</span><b>{info.wifi.name}</b></div>}
      {info.wifi?.password && <div className="g-row"><span>{t('g.info.password')}</span><b>{info.wifi.password}</b></div>}
      <div className="g-row"><span>{t('g.info.checkout')}</span><b>{info.check_out_until}</b></div>
      {info.breakfast && <div className="g-row"><span>{t('g.info.breakfast')}</span><b>{info.breakfast}</b></div>}
      {info.quiet && <div className="g-row"><span>{t('g.info.quiet')}</span><b>{info.quiet}</b></div>}
      {info.house_manual && <details><summary>{t('g.info.manual')}</summary><p className="g-pre">{info.house_manual}</p></details>}
    </div>
  );
}
