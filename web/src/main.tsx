/**
 * Real app entry: the same screens as the demo, talking to the real API on the same address (app. and api. point to one service).
 * Invitation links: https://app.ginahotel.com/#invite=<token> (the token stays in the browser; a # part is never sent to a server).
 */
import React, { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { httpTransport, makeApiWith401 } from './api.js';
import { App } from './app/App.js';
import { AuthScreen } from './auth/Auth.js';
import { translate, type Locale } from './i18n.js';
import { localToday } from './app/util.js';
import { GuestCheckin, ProviderSdkPlaceholder } from './guest/GuestCheckin.js';
import { PublicSite } from './guest/PublicSite.js';
import { makeApi } from './api.js';

const TOKEN = 'gina.session';
const store = {
  get: () => { try { return sessionStorage.getItem(TOKEN); } catch { return null; } },
  set: (v: string | null) => { try { v ? sessionStorage.setItem(TOKEN, v) : sessionStorage.removeItem(TOKEN); } catch { /* storage off */ } },
};
let memoryToken: string | null = store.get();

/** Guest self check-in link (ADR-013): no login, the token in the # part is the credential */
function GuestRoot({ token }: { token: string }) {
  const [api] = useState(() => makeApi(httpTransport('', () => null)));
  const locale: Locale = navigator.language?.startsWith('tr') ? 'tr' : 'en';
  return <GuestCheckin api={api} token={token} locale={locale} provider={(p) => <ProviderSdkPlaceholder {...p} />} onCheckout={(url) => { location.href = url; }} />;
}

/** The hotel website (/s/:slug) and the booking engine (/book/:slug, also inside the hotel's own site) — ADR-019 */
function SiteRoot({ slug, mode }: { slug: string; mode: 'site' | 'book' }) {
  const [api] = useState(() => makeApi(httpTransport('', () => null)));
  const qs = new URLSearchParams(location.search);
  const locale: Locale = (qs.get('lang') ?? navigator.language ?? 'tr').startsWith('tr') ? 'tr' : 'en';
  if (qs.get('paid')) return <div className="ps ps-book"><div className="ps-done ok"><h3>{translate(locale, 'ps.paidReturn')}</h3></div></div>;
  const framed = window.top !== window.self;
  return <PublicSite api={api} slug={slug} locale={locale} mode={mode} onPay={async (p) => {
    // the provider's secure payment page; inside a frame it opens in a new tab (payment pages refuse frames)
    if (framed) window.open(p.checkoutUrl, '_blank', 'noopener'); else location.href = p.checkoutUrl;
    return 'redirected';
  }} />;
}

function Root() {
  const [locale, setLocaleState] = useState<Locale>(() => { try { const l = localStorage.getItem('gina.locale'); return l === 'en' ? 'en' : 'tr'; } catch { return 'tr'; } });
  const [token, setToken] = useState<string | null>(memoryToken);
  const [me, setMe] = useState<any>(null);
  const [hotelId, setHotelId] = useState<string | null>(() => { try { return localStorage.getItem('gina.hotel'); } catch { return null; } });
  const [notice, setNotice] = useState<string | undefined>();
  const invite = /^#invite=([\w-]+)$/.exec(location.hash)?.[1];
  // ADR-026: the website's "try it" button links here (app.ginahotel.com/#signup)
  const signup = location.hash === '#signup';

  const signOut = useCallback((why?: string) => { memoryToken = null; store.set(null); setToken(null); setMe(null); setNotice(why); }, []);
  const [api] = useState(() => makeApiWith401(httpTransport('', () => memoryToken), () => signOut(translate(locale, 'auth.sessionEnded'))));
  const setLocale = (l: Locale) => { setLocaleState(l); try { localStorage.setItem('gina.locale', l); } catch { /* storage off */ } };

  useEffect(() => {
    if (!token) return;
    api('GET', '/v1/me').then((m) => {
      setMe(m);
      if (m.locale === 'tr' || m.locale === 'en') setLocale(m.locale);
      const ids = m.memberships.map((x: any) => x.hotel_id);
      if (!hotelId || !ids.includes(hotelId)) setHotelId(ids.length === 1 ? ids[0] : null);
    }).catch(() => {});
  }, [token]);
  useEffect(() => { document.documentElement.lang = locale; }, [locale]);
  useEffect(() => { if (hotelId) try { localStorage.setItem('gina.hotel', hotelId); } catch { /* storage off */ } }, [hotelId]);

  if (!token || (invite && !me)) {
    return <AuthScreen api={api} locale={locale} setLocale={setLocale} inviteToken={token ? undefined : invite} notice={notice} startSignup={signup}
      onSignedIn={(tk) => { memoryToken = tk; store.set(tk); setNotice(undefined); if (signup) history.replaceState(null, '', location.pathname); setToken(tk); }} />;
  }
  if (!me) return <div className="auth"><p>{translate(locale, 'common.loading')}</p></div>;
  const t = (k: string) => translate(locale, k);
  if (!hotelId) {
    return (
      <div className="auth"><div className="auth-card">
        <h1>{t('auth.chooseHotel')}</h1>
        {me.memberships.length === 0 ? <p className="note">{t('auth.noHotel')}</p> : (
          <ul className="hotel-list">{me.memberships.map((m: any) => <li key={m.hotel_id}><button className="wide" onClick={() => setHotelId(m.hotel_id)}>{m.hotel_name}</button></li>)}</ul>
        )}
        <button className="link" onClick={() => api('POST', '/v1/auth/logout').finally(() => signOut())}>{t('auth.logout')}</button>
      </div></div>
    );
  }
  const hotel = me.memberships.find((m: any) => m.hotel_id === hotelId);
  return (
    <App key={hotelId} api={api} hotelId={hotelId} hotelName={hotel.hotel_name} today={localToday()} initialLocale={locale}
      session={{ userName: me.name, hotels: me.memberships, onSwitchHotel: (id: string) => setHotelId(id),
        onLogout: () => api('POST', '/v1/auth/logout').finally(() => signOut()) }} />
  );
}

const guestToken = /^#checkin=(gck_[\w-]+)$/.exec(location.hash)?.[1];
const site = /^\/(s|book)\/([a-z0-9-]{3,40})\/?$/.exec(location.pathname);
createRoot(document.getElementById('root')!).render(guestToken ? <GuestRoot token={guestToken} /> : site ? <SiteRoot slug={site[2]} mode={site[1] === 's' ? 'site' : 'book'} /> : <Root />);
