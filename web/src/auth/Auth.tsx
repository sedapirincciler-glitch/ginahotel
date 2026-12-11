/**
 * Sign-in for the real app (ADR-006): password → authenticator code (or recovery code);
 * first sign-in and invitations go through authenticator setup and show the recovery codes once.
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
  | { kind: 'invite'; inviteToken: string };

export function AuthScreen(props: { api: Api; locale: Locale; setLocale: (l: Locale) => void; onSignedIn: (token: string) => void; inviteToken?: string; notice?: string }) {
  const { api, locale } = props;
  const t = (k: string, p?: Record<string, unknown>) => translate(locale, k, p);
  const [step, setStep] = useState<Step>(props.inviteToken ? { kind: 'invite', inviteToken: props.inviteToken } : { kind: 'login' });
  const [error, setError] = useState<string | null>(props.notice ?? null);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setError(null);
    try { await fn(); } catch (e) { setError(e instanceof ApiError ? t(`err.${e.code}`, e.params) : t('err.internal')); } finally { setBusy(false); }
  };
  const afterPassword = (r: any) => setStep(r.status === 'mfa_required' ? { kind: 'code', mfaToken: r.mfa_token } : { kind: 'setup', setupToken: r.setup_token });

  return (
    <div className="auth">
      <div className="auth-card">
        <div className="auth-top">
          <b>GinaHotel</b>
          <div className="lang" role="group" aria-label="Language">
            {(['tr', 'en'] as Locale[]).map((l) => <button key={l} className={locale === l ? 'on' : ''} aria-pressed={locale === l} onClick={() => props.setLocale(l)}>{l.toUpperCase()}</button>)}
          </div>
        </div>
        {error && <p className="auth-error" role="alert">{error}</p>}
        {step.kind === 'login' && <Login t={t} busy={busy} onSubmit={(email, password) => run(async () => afterPassword(await api('POST', '/v1/auth/login', { email, password })))} />}
        {step.kind === 'code' && <Code t={t} busy={busy} onBack={() => setStep({ kind: 'login' })}
          onSubmit={(code) => run(async () => props.onSignedIn((await api('POST', '/v1/auth/mfa/verify', { mfa_token: step.mfaToken, code })).token))} />}
        {step.kind === 'setup' && <Setup t={t} api={api} busy={busy} setupToken={step.setupToken} onError={(e) => setError(e)}
          onSubmit={(code) => run(async () => { const r = await api('POST', '/v1/auth/mfa/activate', { setup_token: step.setupToken, code }); setStep({ kind: 'recovery', token: r.token, codes: r.recovery_codes }); })} />}
        {step.kind === 'recovery' && <Recovery t={t} codes={step.codes} onDone={() => props.onSignedIn(step.token)} />}
        {step.kind === 'invite' && <Invite t={t} busy={busy} onError={setError}
          onSubmit={(password) => run(async () => { const r = await api('POST', '/v1/auth/accept-invite', { invite_token: step.inviteToken, password }); history.replaceState(null, '', location.pathname); setStep({ kind: 'setup', setupToken: r.setup_token }); })} />}
      </div>
    </div>
  );
}

type T = (k: string, p?: Record<string, unknown>) => string;

function Login({ t, busy, onSubmit }: { t: T; busy: boolean; onSubmit: (email: string, password: string) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSubmit(email, password); }}>
      <h1>{t('auth.title')}</h1>
      <label className="field"><span>{t('auth.email')}</span><input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus /></label>
      <label className="field"><span>{t('auth.password')}</span><input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
      <button className="primary wide" type="submit" disabled={busy}>{t('auth.login')}</button>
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

function Setup({ t, api, busy, setupToken, onSubmit, onError }: { t: T; api: Api; busy: boolean; setupToken: string; onSubmit: (code: string) => void; onError: (e: string) => void }) {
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
