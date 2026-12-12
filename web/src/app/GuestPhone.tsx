/**
 * Demo only: the guest's phone and the hotel door. Messages arrive here as they would on WhatsApp; the link opens the real
 * guest pages; the identity provider's camera screens and the payment page are stand-ins that send the provider's signed
 * webhook; the door keypad plays the lock. Everything else is the real check-in code.
 */
import React, { useEffect, useState } from 'react';
import { useApp } from './ctx.js';
import { Chip, Empty } from './ui.js';
import { timeLabel } from './util.js';
import { GuestCheckin, type ProviderProps } from '../guest/GuestCheckin.js';
import { translate } from '../i18n.js';

export function GuestPhone() {
  const { api, t, locale, version, changed, fail } = useApp();
  const [phone, setPhone] = useState<any | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [pay, setPay] = useState<{ url: string; id: string; done: () => void } | null>(null);
  const [door, setDoor] = useState({ room: '', code: '' });
  const [doorResult, setDoorResult] = useState<null | boolean>(null);
  const [key, setKey] = useState(0);
  const load = () => api('GET', '/demo/phone').then(setPhone).catch(fail);
  useEffect(() => { load(); }, [version]);

  const provider = (p: ProviderProps) => <DemoIdentity {...p} onDone={async () => { await p.onDone(); load(); changed(); }} />;

  return (
    <section className="page">
      <header className="page-head"><h1>{t('ph.title')}</h1><button onClick={load}>{t('ph.refresh')}</button></header>
      <p className="lead">{t('ph.lead')}</p>
      <div className="phone-layout">
        <div className="phone">
          <div className="phone-screen">
            {pay ? (
              <div className="g-page"><div className="g-body">
                <span className="g-muted">{t('ph.payProvider')}</span>
                <h1>{t('ph.payTitle')}</h1>
                <p className="g-muted small">{pay.url}</p>
                <button className="g-btn" onClick={async () => {
                  try { await api('POST', '/demo/payment/complete', { provider_payment_id: pay.id, status: 'captured' }); const d = pay.done; setPay(null); d(); changed(); } catch (e) { fail(e); }
                }}>{t('ph.payOk')}</button>
                <button className="g-btn ghost" onClick={() => setPay(null)}>{t('ph.payCancel')}</button>
              </div></div>
            ) : token ? (
              <GuestCheckin key={token + key} api={api} token={token} locale={locale} provider={provider}
                onCheckout={(url, _id, done) => setPay({ url, id: url.split('/').pop()!, done })} />
            ) : (
              <div className="wa">
                <div className="wa-head">WhatsApp</div>
                {!phone ? <Empty>{t('common.loading')}</Empty> : phone.messages.length === 0 ? <p className="wa-empty">{t('ph.noMessages')}</p> :
                  phone.messages.map((m: any, i: number) => {
                    const link = /#checkin=(gck_[\w-]+)/.exec(m.text)?.[1];
                    const code = /: (\d{6})/.exec(m.text)?.[1], room = /(?:Oda|Room) (\d+)/.exec(m.text)?.[1];
                    return (
                      <div key={i} className="wa-msg">
                        <p>{m.text.replace(/https?:\/\/\S+/, t('ph.linkWord'))}</p>
                        <small>{timeLabel(m.at, locale)}</small>
                        {link && <button className="g-link" onClick={() => { setToken(link); setKey(key + 1); }}>{t('ph.openLink')}</button>}
                        {code && <button className="g-link" onClick={() => { setDoor({ room: room ?? '', code }); setDoorResult(null); }}>{t('ph.toDoor')}</button>}
                      </div>
                    );
                  })}
              </div>
            )}
          </div>
          <div className="phone-bar">{token && <button className="link light" onClick={() => setToken(null)}>{t('ph.back')}</button>}</div>
        </div>

        <div className="phone-side">
          <section className="card">
            <h2>{t('ph.door')}</h2>
            <p className="hint">{t('ph.doorHint')}</p>
            <div className="form-grid">
              <label className="field"><span>{t('ci.room')}</span><input value={door.room} onChange={(e) => setDoor({ ...door, room: e.target.value })} /></label>
              <label className="field"><span>{t('ph.code')}</span><input inputMode="numeric" value={door.code} onChange={(e) => setDoor({ ...door, code: e.target.value })} /></label>
            </div>
            <div className="toolbar">
              <button className="primary" onClick={async () => { try { const r = await api('POST', '/demo/lock/press', door); setDoorResult(r.opened); changed(); load(); } catch (e) { fail(e); } }}>{t('ph.enter')}</button>
              {door.room && <button onClick={async () => { const st = phone?.locks?.find((l: any) => l.device === `lock-${door.room}`); await api('POST', '/demo/lock/online', { room: door.room, online: !(st?.online ?? true) }); load(); }}>
                {phone?.locks?.find((l: any) => l.device === `lock-${door.room}`)?.online === false ? t('ph.lockOn') : t('ph.lockOff')}</button>}
            </div>
            {doorResult != null && <p className={doorResult ? 'pos' : 'neg'}><b>{t(doorResult ? 'ph.opened' : 'ph.notOpened')}</b></p>}
          </section>
          <section className="card">
            <h2>{t('ph.mail')}</h2>
            {!phone?.emails?.length ? <p className="hint">{t('ph.noMail')}</p> : <ul className="mails">{phone.emails.map((m: any, i: number) => <li key={i}><details><summary><b>{m.subject}</b> <small>→ {m.to}</small></summary><pre>{m.text}</pre></details></li>)}</ul>}
            <h2>{t('ph.kbs')}</h2>
            {!phone?.kbs?.length ? <p className="hint">{t('ph.noKbs')}</p> : <ul className="events">{phone.kbs.map((k: any, i: number) => <li key={i}><Chip tone={k.kind === 'in' ? 'green' : 'slate'}>{t(k.kind === 'in' ? 'ph.kbsIn' : 'ph.kbsOut')}</Chip> {k.name}{k.room ? ` · ${t('ci.room')} ${k.room}` : ''} <small>{timeLabel(k.at, locale)}</small></li>)}</ul>}
          </section>
          <section className="card"><h2>{t('ph.howTitle')}</h2><ol className="how">{[1, 2, 3, 4, 5].map((n) => <li key={n}>{t(`ph.how${n}`)}</li>)}</ol></section>
        </div>
      </div>
    </section>
  );
}

/** Stand-in for the identity provider's web SDK (document photo, selfie, liveness); the outcome is chosen to show every path */
function DemoIdentity({ session, ordinal, firstName, locale, onDone }: ProviderProps) {
  const { api, fail } = useApp();
  const t = (k: string, p?: Record<string, unknown>) => translate(locale, k, p);
  const [stage, setStage] = useState<'doc' | 'selfie' | 'result'>('doc');
  const [doc, setDoc] = useState<'tr_national_id' | 'passport'>('passport');
  const [given, setGiven] = useState(ordinal === 1 ? firstName : '');
  const [family, setFamily] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <div className="g-body">
      <span className="g-muted">{t('ph.idProvider')} · {t('g.guestN', { n: ordinal })}</span>
      {stage === 'doc' && <>
        <h1>{t('ph.docTitle')}</h1>
        <div className="g-seg">{(['tr_national_id', 'passport'] as const).map((d) => <button key={d} className={doc === d ? 'on' : ''} onClick={() => setDoc(d)}>{t(`ph.doc.${d}`)}</button>)}</div>
        <div className="cam"><div className="cam-doc">{t('ph.docFrame')}</div></div>
        <button className="g-btn" onClick={() => setStage('selfie')}>{t('ph.takePhoto')}</button>
      </>}
      {stage === 'selfie' && <>
        <h1>{t('ph.selfieTitle')}</h1>
        <div className="cam"><div className="cam-face" /></div>
        <button className="g-btn" onClick={() => setStage('result')}>{t('ph.takeSelfie')}</button>
      </>}
      {stage === 'result' && <>
        <h1>{t('ph.resultTitle')}</h1>
        <p className="g-muted small">{t('ph.resultHint')}</p>
        <label className="g-field">{t('ph.given')}<input value={given} onChange={(e) => setGiven(e.target.value)} /></label>
        <label className="g-field">{t('ph.family')}<input value={family} onChange={(e) => setFamily(e.target.value)} /></label>
        {(['approved', 'low_face_match', 'fake_document', 'minor', 'expired_document'] as const).map((o) => (
          <button key={o} className={'g-btn' + (o === 'approved' ? '' : ' ghost')} disabled={busy || !given.trim() || !family.trim()} onClick={async () => {
            setBusy(true);
            try { await api('POST', '/demo/identity/complete', { session_ref: session.session_ref, outcome: o, given_name: given.trim(), family_name: family.trim(), document_type: doc, nationality: doc === 'tr_national_id' ? 'TUR' : 'GBR' }); onDone(); }
            catch (e) { fail(e); } finally { setBusy(false); }
          }}>{t(`ph.out.${o}`)}</button>
        ))}
      </>}
    </div>
  );
}
