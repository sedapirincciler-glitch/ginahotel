import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { Api } from '../api.js';
import { ApiError } from '../api.js';
import { translate, type Locale } from '../i18n.js';
import { Ctx, type AppCtx } from './ctx.js';
import { Calendar } from './Calendar.js';
import { NewReservation, ReservationDrawer, Reservations } from './Reservations.js';
import { Alerts, Rates, SetupPage } from './Setup.js';
import { ChannelSimulator, WebBooking } from './Simulators.js';
import { Team } from './Team.js';
import { Performance } from './Performance.js';
import { ExpensesPage, PnlPage, SummaryPage } from './Finance.js';
import { RevenuePage } from './Revenue.js';
import { InboxPage } from './Inbox.js';
import { ReviewsPage } from './Reviews.js';
import { Budget } from './Budget.js';
import { CheckinPage } from './Checkin.js';
import { GuestPhone } from './GuestPhone.js';
import { HousekeepingPage, TasksPage } from './Tasks.js';
import { PropertyPage } from './Property.js';
import { OnboardingPage } from './Onboarding.js';
import { WebsitePage } from './Website.js';
import { ModulesPage, PAGE_MODULE, type ModuleRow } from './Modules.js';
import { dateLabel } from './util.js';

const PAGES = ['summary', 'calendar', 'reservations', 'checkin', 'inbox', 'housekeeping', 'tasks', 'reviews', 'revenue', 'pnl', 'expenses', 'performance', 'budget', 'property', 'website', 'rates', 'setup', 'team', 'channel', 'booking', 'phone', 'alerts', 'modules', 'onboarding'] as const;
type Page = typeof PAGES[number];
// a page may carry a sub-view after a slash (#revenue/pace)
const readHash = (): Page => { const h = location.hash.slice(1).split('/')[0]; return (PAGES as readonly string[]).includes(h) ? h as Page : 'summary'; };

export interface Session {
  userName: string;
  hotels: { hotel_id: string; hotel_name: string; role: string }[];
  onSwitchHotel: (id: string) => void;
  onLogout: () => void;
}

/** Pages that only the demo has (they play the channel manager and the payment provider) */
const DEMO_ONLY: Page[] = ['channel', 'booking', 'phone'];

export function App(props: { api: Api; hotelId: string; hotelName: string; today: string; initialLocale: Locale; demo?: AppCtx['demo']; session?: Session }) {
  // The demo has no sign-in, so no team page; the real app has no simulators
  const myRole = props.session?.hotels.find((h) => h.hotel_id === props.hotelId)?.role;
  const [modules, setModules] = useState<ModuleRow[] | null>(null);
  const moduleOn = (p: Page) => !PAGE_MODULE[p] || PAGE_MODULE[p].split('|').some((k) => !!modules?.some((m) => m.key === k && m.enabled));
  const pages = PAGES.filter((p) => (props.demo ? p !== 'team' : !DEMO_ONLY.includes(p) && !((p === 'team' || p === 'performance' || p === 'budget' || p === 'pnl' || p === 'expenses' || p === 'revenue' || p === 'onboarding') && myRole === 'staff')))
    .filter((p) => modules == null ? !PAGE_MODULE[p] : moduleOn(p));
  const [locale, setLocaleState] = useState<Locale>(props.initialLocale);
  const [page, setPage] = useState<Page>(readHash());
  const [version, setVersion] = useState(0);
  const [toasts, setToasts] = useState<{ id: number; msg: string; kind: 'ok' | 'err' }[]>([]);
  const [resId, setResId] = useState<string | null>(null);
  const [newRes, setNewRes] = useState<{ roomTypeId?: string; checkIn?: string } | null>(null);
  const [alertCount, setAlertCount] = useState(0);

  useEffect(() => { const h = () => setPage(readHash()); window.addEventListener('hashchange', h); return () => window.removeEventListener('hashchange', h); }, []);
  useEffect(() => { document.documentElement.lang = locale; }, [locale]);
  const loadModules = () => props.api('GET', `/v1/hotels/${props.hotelId}/modules`).then((d) => setModules(d.modules)).catch(() => setModules([]));
  useEffect(() => { loadModules(); }, [props.hotelId]);
  // O-01: an owner or consultant who has not finished the wizard starts there
  useEffect(() => {
    if (props.demo || !(myRole === 'owner' || myRole === 'consultant') || location.hash) return;
    props.api('GET', `/v1/hotels/${props.hotelId}/onboarding`).then((o) => { if (!o.completed_at) { location.hash = 'onboarding'; setPage('onboarding'); } }).catch(() => {});
  }, [props.hotelId]);
  // a page of a module that is off: go to the first page that is on
  useEffect(() => { if (modules && !pages.includes(page)) { const first = pages[0] ?? 'modules'; location.hash = first; setPage(first); } }, [modules, page]);
  useEffect(() => { props.api('GET', `/v1/hotels/${props.hotelId}/alerts`).then((d) => setAlertCount(d.alerts.length)).catch(() => {}); }, [version]);

  const t = useCallback((k: string, p?: Record<string, unknown>) => translate(locale, k, p), [locale]);
  const toast = useCallback((msg: string, kind: 'ok' | 'err' = 'ok') => {
    const id = Date.now() + Math.random();
    setToasts((x) => [...x, { id, msg, kind }]);
    setTimeout(() => setToasts((x) => x.filter((y) => y.id !== id)), kind === 'err' ? 6000 : 3000);
  }, []);
  const ctx: AppCtx = useMemo(() => ({
    api: props.api, hotelId: props.hotelId, hotelName: props.hotelName, userName: props.session?.userName ?? (props.demo ? 'Cenk' : undefined), today: props.today, locale, t,
    setLocale: (l) => { setLocaleState(l); props.api('PATCH', '/v1/me', { locale: l }).catch(() => {}); try { localStorage.setItem('gina.locale', l); } catch { /* storage off */ } },
    toast,
    fail: (e) => toast(e instanceof ApiError ? translate(locale, `err.${e.code}`, e.params) : translate(locale, 'err.internal'), 'err'),
    openRes: (id) => setResId(id),
    newRes: (p) => setNewRes(p ?? {}),
    version, changed: () => setVersion((v) => v + 1), demo: props.demo,
  }), [locale, version]);

  const go = (p: Page) => { location.hash = p; setPage(p); };
  return (
    <Ctx.Provider value={ctx}>
      <div className="shell">
        <nav className="rail">
          <div className="brand"><b>GinaHotel</b><span>{props.hotelName}</span></div>
          <ul>
            {pages.map((p) => (
              <li key={p}><a href={`#${p}`} className={page === p ? 'on' : ''} onClick={(e) => { e.preventDefault(); go(p); }}>
                {t(`nav.${p}`)}{p === 'alerts' && alertCount > 0 && <span className="badge">{alertCount}</span>}
                {DEMO_ONLY.includes(p) && <em>{t('app.demo')}</em>}
              </a></li>
            ))}
          </ul>
          <div className="rail-foot">
            <div className="today">{dateLabel(props.today, locale, { weekday: 'long', day: 'numeric', month: 'long' })}</div>
            <div className="lang" role="group" aria-label="Language">
              {(['tr', 'en'] as Locale[]).map((l) => <button key={l} className={locale === l ? 'on' : ''} aria-pressed={locale === l} onClick={() => ctx.setLocale(l)}>{l.toUpperCase()}</button>)}
            </div>
            {props.demo && <><p className="demo-note">{t('app.demoNote')}</p><button className="link light" onClick={props.demo.reset}>{t('app.reset')}</button>{props.demo.trySignup && <button className="link light" onClick={props.demo.trySignup}>{t('su.demoTry')}</button>}</>}
            {props.session && (
              <div className="session">
                <span>{props.session.userName}</span>
                {props.session.hotels.length > 1 && (
                  <select aria-label={t('auth.chooseHotel')} value={props.hotelId} onChange={(e) => props.session!.onSwitchHotel(e.target.value)}>
                    {props.session.hotels.map((h) => <option key={h.hotel_id} value={h.hotel_id}>{h.hotel_name}</option>)}
                  </select>
                )}
                <button className="link light" onClick={props.session.onLogout}>{t('auth.logout')}</button>
              </div>
            )}
          </div>
        </nav>
        <main>
          {page === 'summary' && <SummaryPage go={(p) => go(p as Page)} />}
          {page === 'calendar' && <Calendar />}
          {page === 'inbox' && <InboxPage canSettings={!!props.demo || myRole === 'owner' || myRole === 'consultant'} />}
          {page === 'reservations' && <Reservations />}
          {page === 'checkin' && <CheckinPage />}
          {page === 'housekeeping' && <HousekeepingPage />}
          {page === 'tasks' && <TasksPage canSettings={!!props.demo || myRole === 'owner' || myRole === 'consultant'} />}
          {page === 'phone' && props.demo && <GuestPhone />}
          {page === 'revenue' && <RevenuePage />}
          {page === 'reviews' && <ReviewsPage canImport={!!props.demo || myRole === 'owner' || myRole === 'consultant'} />}
          {page === 'pnl' && <PnlPage />}
          {page === 'expenses' && <ExpensesPage />}
          {page === 'performance' && <Performance />}
          {page === 'budget' && <Budget />}
          {page === 'property' && <PropertyPage canEdit={!!props.demo || myRole === 'owner' || myRole === 'consultant'} />}
          {page === 'website' && <WebsitePage canEdit={!!props.demo || myRole === 'owner' || myRole === 'consultant'} />}
          {page === 'rates' && <Rates />}
          {page === 'setup' && <SetupPage />}
          {page === 'channel' && props.demo && <ChannelSimulator />}
          {page === 'booking' && props.demo && <WebBooking />}
          {page === 'alerts' && <Alerts />}
          {page === 'team' && props.session && <Team />}
          {page === 'onboarding' && <OnboardingPage go={(p) => go(p as Page)} onModules={loadModules} />}
          {page === 'modules' && <ModulesPage canManage={!!props.demo || myRole === 'owner' || myRole === 'consultant'} onChanged={setModules} />}
        </main>
      </div>
      {resId && <ReservationDrawer id={resId} onClose={() => setResId(null)} />}
      {newRes && <NewReservation preset={newRes} onClose={() => setNewRes(null)} />}
      <div className="toasts" aria-live="polite">{toasts.map((x) => <div key={x.id} className={'toast ' + x.kind}>{x.msg}</div>)}</div>
    </Ctx.Provider>
  );
}
