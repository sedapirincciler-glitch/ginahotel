/**
 * Sign-in for the real app (ADR-006): password → authenticator code (or recovery code);
 * first sign-in and invitations go through authenticator setup and show the recovery codes once.
 * Self sign-up (ADR-026): form → email code → the same authenticator setup → the app opens the setup wizard.
 * The session token lives in sessionStorage: it ends when the tab closes.
 */
import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { ApiError, type Api } from '../api.js';
import { translate, type Locale } from '../i18n.js';

type Step =
  | { kind: 'login' }
  | { kind: 'code'; mfaToken: string }
  | { kind: 'setup'; setupToken: string }
  | { kind: 'recovery'; token: string; codes: string[] }
  | { kind: 'invite'; inviteToken: string }
  | { kind: 'signup' }
  | { kind: 'verify'; signupToken: string; email: string; devCode?: string };

/** The sign-up form keeps what was typed when the person goes back from the code step */
export interface SignupForm { name: string; email: string; password: string; hotel_name: string; room_count: string; reporting_currency: 'EUR' | 'TRY'; accept_terms: boolean }
const EMPTY_FORM: SignupForm = { name: '', email: '', password: '', hotel_name: '', room_count: '', reporting_currency: 'EUR', accept_terms: false };

export function AuthScreen(props: { api: Api; locale: Locale; setLocale: (l: Locale) => void; onSignedIn: (token: string) => void; inviteToken?: string; notice?: string;
  /** open on the sign-up form (app.ginahotel.com/#signup) */
  startSignup?: boolean;
  /** demo only: shows the authenticator's current code so the flow can be tried without a phone */
  demoCode?: (secret: string) => string }) {
  const { api, locale } = props;
  const t = (k: string, p?: Record<string, unknown>) => translate(locale, k, p);
  const [step, setStep] = useState<Step>(props.inviteToken ? { kind: 'invite', inviteToken: props.inviteToken } : props.startSignup ? { kind: 'signup' } : { kind: 'login' });
  const [form, setForm] = useState<SignupForm>(EMPTY_FORM);
  const [error, setError] = useState<string | null>(props.notice ?? null);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setError(null);
    try { await fn(); } catch (e) {
      // sign-up has its own wording for some codes (an existing account, too many tries)
      const own = e instanceof ApiError && (step.kind === 'signup' || step.kind === 'verify') ? t(`su.err.${e.code}`) : null;
      setError(e instanceof ApiError ? (own && own !== `su.err.${e.code}` ? own : t(`err.${e.code}`, e.params)) : t('err.internal'));
    } finally { setBusy(false); }
  };
  const afterPassword = (r: any) => setStep(r.status === 'mfa_required' ? { kind: 'code', mfaToken: r.mfa_token } : { kind: 'setup', setupToken: r.setup_token });

  return (
    <div className="auth">
      <div className={'auth-card' + (step.kind === 'signup' ? ' wide-card' : '')}>
        <div className="auth-top">
          <b>GinaHotel</b>
          <div className="lang" role="group" aria-label="Language">
            {(['tr', 'en'] as Locale[]).map((l) => <button key={l} className={locale === l ? 'on' : ''} aria-pressed={locale === l} onClick={() => props.setLocale(l)}>{l.toUpperCase()}</button>)}
          </div>
        </div>
        {error && <p className="auth-error" role="alert">{error}</p>}
        {(step.kind === 'signup' || step.kind === 'verify' || (step.kind === 'setup' && form.email) || (step.kind === 'recovery' && form.email)) && <SignupSteps t={t} at={step.kind} />}
        {step.kind === 'login' && <Login t={t} busy={busy} onSubmit={(email, password) => run(async () => afterPassword(await api('POST', '/v1/auth/login', { email, password })))}
          onSignup={() => { setError(null); setStep({ kind: 'signup' }); }} />}
        {step.kind === 'signup' && <Signup t={t} busy={busy} form={form} setForm={setForm} onLogin={() => { setError(null); setStep({ kind: 'login' }); }}
          onSubmit={() => run(async () => {
            const r = await api('POST', '/v1/auth/signup', { name: form.name, email: form.email, password: form.password, hotel_name: form.hotel_name,
              room_count: Number(form.room_count), reporting_currency: form.reporting_currency, locale, accept_terms: form.accept_terms });
            setStep({ kind: 'verify', signupToken: r.signup_token, email: r.email, devCode: r.dev_code });
          })} />}
        {step.kind === 'verify' && <VerifyEmail t={t} busy={busy} email={step.email} devCode={step.devCode} onBack={() => { setError(null); setStep({ kind: 'signup' }); }}
          onSubmit={(code) => run(async () => { const r = await api('POST', '/v1/auth/signup/verify', { signup_token: step.signupToken, code }); setForm({ ...form, password: '' }); setStep({ kind: 'setup', setupToken: r.setup_token }); })} />}
        {step.kind === 'code' && <Code t={t} busy={busy} onBack={() => setStep({ kind: 'login' })}
          onSubmit={(code) => run(async () => props.onSignedIn((await api('POST', '/v1/auth/mfa/verify', { mfa_token: step.mfaToken, code })).token))} />}
        {step.kind === 'setup' && <Setup t={t} api={api} busy={busy} setupToken={step.setupToken} onError={(e) => setError(e)} demoCode={props.demoCode}
          onSubmit={(code) => run(async () => { const r = await api('POST', '/v1/auth/mfa/activate', { setup_token: step.setupToken, code }); setStep({ kind: 'recovery', token: r.token, codes: r.recovery_codes }); })} />}
        {step.kind === 'recovery' && <Recovery t={t} codes={step.codes} onDone={() => props.onSignedIn(step.token)} />}
        {step.kind === 'invite' && <Invite t={t} busy={busy} onError={setError}
          onSubmit={(password) => run(async () => { const r = await api('POST', '/v1/auth/accept-invite', { invite_token: step.inviteToken, password }); history.replaceState(null, '', location.pathname); setStep({ kind: 'setup', setupToken: r.setup_token }); })} />}
      </div>
    </div>
  );
}

type T = (k: string, p?: Record<string, unknown>) => string;

function Login({ t, busy, onSubmit, onSignup }: { t: T; busy: boolean; onSubmit: (email: string, password: string) => void; onSignup: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSubmit(email, password); }}>
      <h1>{t('auth.title')}</h1>
      <label className="field"><span>{t('auth.email')}</span><input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus /></label>
      <label className="field"><span>{t('auth.password')}</span><input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
      <button className="primary wide" type="submit" disabled={busy}>{t('auth.login')}</button>
      <p className="auth-switch">{t('su.noAccount')} <button type="button" className="link" onClick={onSignup}>{t('su.create')}</button></p>
    </form>
  );
}

/** 1 account · 2 email code · 3 security · 4 hotel setup: the person sees how short the road is */
function SignupSteps({ t, at }: { t: T; at: Step['kind'] }) {
  const n = at === 'signup' ? 0 : at === 'verify' ? 1 : 2;
  return <ol className="su-steps" aria-label={t('su.stepsLabel')}>{['su.s1', 'su.s2', 'su.s3', 'su.s4'].map((k, i) =>
    <li key={k} className={i < n ? 'done' : i === n ? 'on' : ''} aria-current={i === n ? 'step' : undefined}>{t(k)}</li>)}</ol>;
}

function Signup({ t, busy, form, setForm, onSubmit, onLogin }: { t: T; busy: boolean; form: SignupForm; setForm: (f: SignupForm) => void; onSubmit: () => void; onLogin: () => void }) {
  const set = (k: keyof SignupForm) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm({ ...form, [k]: e.target.type === 'checkbox' ? (e.target as HTMLInputElement).checked : e.target.value });
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSubmit(); }}>
      <h1>{t('su.title')}</h1>
      <p className="note">{t('su.lead')}</p>
      <ul className="su-perks">{['su.p1', 'su.p2', 'su.p3'].map((k) => <li key={k}>{t(k)}</li>)}</ul>
      <div className="su-grid">
        <label className="field"><span>{t('su.name')}</span><input autoComplete="name" required maxLength={120} value={form.name} onChange={set('name')} autoFocus /></label>
        <label className="field"><span>{t('auth.email')}</span><input type="email" autoComplete="email" required maxLength={254} value={form.email} onChange={set('email')} /></label>
      </div>
      <label className="field"><span>{t('auth.password')}</span><input type="password" autoComplete="new-password" required minLength={10} maxLength={200} value={form.password} onChange={set('password')} aria-describedby="su-pw" />
        <small id="su-pw">{t('su.pwHint')}</small></label>
      <label className="field"><span>{t('su.hotel')}</span><input autoComplete="organization" required maxLength={120} value={form.hotel_name} onChange={set('hotel_name')} /></label>
      <div className="su-grid">
        <label className="field"><span>{t('su.rooms')}</span><input type="number" inputMode="numeric" min={1} max={500} required value={form.room_count} onChange={set('room_count')} /></label>
        <label className="field"><span>{t('su.currency')}</span><select value={form.reporting_currency} onChange={set('reporting_currency')}><option value="EUR">EUR</option><option value="TRY">TRY</option></select></label>
      </div>
      <label className="check"><input type="checkbox" required checked={form.accept_terms} onChange={set('accept_terms')} /><span>{t('su.terms')}</span></label>
      <button className="primary wide" type="submit" disabled={busy}>{t('su.submit')}</button>
      <p className="auth-switch">{t('su.haveAccount')} <button type="button" className="link" onClick={onLogin}>{t('auth.login')}</button></p>
    </form>
  );
}

function VerifyEmail({ t, busy, email, devCode, onSubmit, onBack }: { t: T; busy: boolean; email: string; devCode?: string; onSubmit: (code: string) => void; onBack: () => void }) {
  const [code, setCode] = useState('');
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSubmit(code); }}>
      <h1>{t('su.verifyTitle')}</h1>
      <p>{t('su.verifyLead', { email })}</p>
      {devCode && <p className="su-dev" role="note">{t('su.devCode')} <b>{devCode}</b></p>}
      <label className="field"><span>{t('su.code')}</span>
        <input className="code-input" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" required maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoFocus /></label>
      <button className="primary wide" type="submit" disabled={busy || code.length !== 6}>{t('su.verify')}</button>
      <p className="note">{t('su.noCode')}</p>
      <button type="button" className="link" onClick={onBack}>{t('su.change')}</button>
    </form>
  );
}

function Code({ t, busy, onSubmit, onBack }: { t: T; busy: boolean; onSubmit: (code: string) => void; onBack: () => void }) {
  const [code, setCode] = useState('');
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSubmit(code.trim()); }}>
      <h1>{t('auth.codeTitle')}</h1>
      <p className="note">{t('auth.codeHint')}</p>
      <label className="field"><span>{t('auth.code')}</span>
        <input className="code-input" inputMode="text" autoComplete="one-time-code" required maxLength={20} value={code} onChange={(e) => setCode(e.target.value)} autoFocus /></label>
      <button className="primary wide" type="submit" disabled={busy}>{t('auth.verify')}</button>
      <button type="button" className="link" onClick={onBack}>{t('auth.back')}</button>
    </form>
  );
}

function Setup({ t, api, busy, setupToken, onSubmit, onError, demoCode }: { t: T; api: Api; busy: boolean; setupToken: string; onSubmit: (code: string) => void; onError: (e: string) => void; demoCode?: (secret: string) => string }) {
  const [secret, setSecret] = useState<{ secret: string; qr: string } | null>(null);
  const [code, setCode] = useState('');
  useEffect(() => {
    api('POST', '/v1/auth/mfa/setup', { setup_token: setupToken })
      .then(async (r) => setSecret({ secret: r.secret, qr: await QRCode.toDataURL(r.otpauth_url, { margin: 1, width: 220 }) }))
      .catch((e) => onError(e instanceof ApiError ? t(`err.${e.code}`) : t('err.internal')));
  }, [setupToken]);
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSubmit(code.trim()); }}>
      <h1>{t('auth.setupTitle')}</h1>
      <p>{t('auth.setupStep1')}</p>
      <p>{t('auth.setupStep2')}</p>
      {secret ? <img className="qr" src={secret.qr} width={220} height={220} alt="QR" /> : <div className="qr" />}
      <p className="note">{t('auth.setupManual')} <code className="secret">{secret?.secret.replace(/(.{4})/g, '$1 ').trim()}</code></p>
      <p>{t('auth.setupStep3')}</p>
      {demoCode && secret && <p className="su-dev" role="note">{t('su.demoTotp')} <button type="button" className="link" onClick={() => setCode(demoCode(secret.secret))}>{t('su.demoFill')}</button></p>}
      <label className="field"><span>{t('auth.code')}</span>
        <input className="code-input" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" required maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} /></label>
      <button className="primary wide" type="submit" disabled={busy || !secret}>{t('auth.activate')}</button>
    </form>
  );
}

function Recovery({ t, codes, onDone }: { t: T; codes: string[]; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div>
      <h1>{t('auth.recoveryTitle')}</h1>
      <p className="note">{t('auth.recoveryHint')}</p>
      <ol className="codes">{codes.map((c) => <li key={c}><code>{c}</code></li>)}</ol>
      <button type="button" onClick={async () => { try { await navigator.clipboard.writeText(codes.join('\n')); setCopied(true); } catch { /* clipboard refused */ } }}>{copied ? t('auth.copied') : t('auth.copy')}</button>
      <button className="primary wide" type="button" onClick={onDone}>{t('auth.saved')}</button>
    </div>
  );
}

function Invite({ t, busy, onSubmit, onError }: { t: T; busy: boolean; onSubmit: (password: string) => void; onError: (e: string) => void }) {
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (a !== b) return onError(t('auth.mismatch')); onSubmit(a); }}>
      <h1>{t('auth.inviteTitle')}</h1>
      <p className="note">{t('auth.inviteHint')}</p>
      <label className="field"><span>{t('auth.newPassword')}</span><input type="password" autoComplete="new-password" minLength={10} required value={a} onChange={(e) => setA(e.target.value)} autoFocus /></label>
      <label className="field"><span>{t('auth.repeatPassword')}</span><input type="password" autoComplete="new-password" minLength={10} required value={b} onChange={(e) => setB(e.target.value)} /></label>
      <button className="primary wide" type="submit" disabled={busy}>{t('auth.setPassword')}</button>
    </form>
  );
}
