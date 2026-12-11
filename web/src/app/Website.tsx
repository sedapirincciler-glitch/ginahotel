/** Website and booking engine settings (ADR-019), with previews: the hotel site, and the engine inside the hotel's own site. */
import React, { useEffect, useState } from 'react';
import { useApp } from './ctx.js';
import { Chip, Empty, Field, Modal } from './ui.js';
import { BookingFlow, PublicSite, type PayHandler } from '../guest/PublicSite.js';
import { translate } from '../i18n.js';

const APP_ORIGIN = 'https://app.ginahotel.com';

export function WebsitePage(props: { canEdit: boolean }) {
  const { api, hotelId, t, toast, fail, today, locale, demo, changed } = useApp();
  const [w, setW] = useState<any>(null);
  const [f, setF] = useState<any>(null);
  const [lang, setLang] = useState<'tr' | 'en'>('tr');
  const [tab, setTab] = useState<'site' | 'embed'>('site');
  const [domains, setDomains] = useState('');
  useEffect(() => { api('GET', `/v1/hotels/${hotelId}/website`).then((x) => { setW(x); setF(x); setDomains(x.allowed_domains.join('\n')); }).catch(fail); }, []);
  if (!w || !f) return <section className="page"><Empty>{t('common.loading')}</Empty></section>;
  const ro = !props.canEdit;
  const save = async () => {
    try {
      const x = await api('PUT', `/v1/hotels/${hotelId}/website`, { slug: f.slug, published: f.published, theme: f.theme, headline: f.headline,
        allowed_domains: domains.split(/[\s,]+/).map((d) => d.trim()).filter(Boolean) });
      setW(x); setF(x); setDomains(x.allowed_domains.join('\n')); toast(t('ws.saved'));
    } catch (e) { fail(e); }
  };
  const origin = demo ? APP_ORIGIN : location.origin;
  const snippet = `<script src="${origin}/embed.js" data-hotel="${w.slug}" async></script>`;
  /** Demo: the payment provider says yes at once; the real app sends the guest to the provider's page */
  const onPay: PayHandler = async (p) => {
    if (!demo) { window.open(p.checkoutUrl, '_blank', 'noopener'); return 'redirected'; }
    await api('POST', '/demo/payment/complete', { provider_payment_id: p.checkoutUrl.split('/').pop(), status: 'captured' });
    toast(t('ws.demoPaid')); changed(); return 'ok';
  };

  return (
    <section className="page">
      <header className="page-head"><h1>{t('ws.title')}</h1>
        {w.site_module ? (w.published ? <Chip tone="green">{t('ws.live')}</Chip> : <Chip tone="amber">{t('ws.draft')}</Chip>) : <Chip tone="slate">{t('ws.siteOff')}</Chip>}
      </header>
      <p className="lead">{t('ws.lead')}</p>
      {!w.booking_module && <p className="g-note">{t('ws.noEngine')}</p>}

      <div className="pr-grid">
        <fieldset className="card">
          <legend>{t('ws.s.site')}</legend>
          {!w.site_module && <p className="muted small">{t('ws.siteModuleHint')}</p>}
          <Field label={t('ws.address')} hint={`${origin}/s/${f.slug}`}><input readOnly={ro} value={f.slug} onChange={(e) => setF({ ...f, slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') })} /></Field>
          <div className="seg" role="group" aria-label={t('pr.lang')}>{(['tr', 'en'] as const).map((l) => <button key={l} className={lang === l ? 'on' : ''} onClick={() => setLang(l)}>{t(`pr.lang.${l}`)}</button>)}</div>
          <Field label={t('ws.headline')}><input readOnly={ro} maxLength={160} value={f.headline?.[lang] ?? ''} onChange={(e) => setF({ ...f, headline: { ...(f.headline ?? {}), [lang]: e.target.value } })} /></Field>
          <Field label={t('ws.theme')}>
            <div className="seg">{(['stone', 'sea', 'olive'] as const).map((th) => <button key={th} disabled={ro} className={f.theme === th ? 'on' : ''} onClick={() => setF({ ...f, theme: th })}><i className={`sw sw-${th}`} />{t(`ws.th.${th}`)}</button>)}</div>
          </Field>
          <label className="check"><input type="checkbox" disabled={ro || !w.site_module} checked={!!f.published} onChange={(e) => setF({ ...f, published: e.target.checked })} /> {t('ws.publish')}</label>
          <p className="muted small">{t('ws.fromTesisim')}</p>
          {!ro && <div className="toolbar end"><button className="primary" onClick={save}>{t('common.save')}</button></div>}
        </fieldset>
        <fieldset className="card">
          <legend>{t('ws.s.embed')}</legend>
          <p>{t('ws.embedLead')}</p>
          <pre className="code">{snippet}</pre>
          <div className="toolbar"><button onClick={() => { navigator.clipboard?.writeText(snippet).then(() => toast(t('ws.copied'))).catch(() => {}); }}>{t('ws.copy')}</button></div>
          <Field label={t('ws.domains')} hint={t('ws.domainsHint')}><textarea rows={3} readOnly={ro} value={domains} onChange={(e) => setDomains(e.target.value)} placeholder="https://www.oteliniz.com" /></Field>
          {!ro && <div className="toolbar end"><button className="primary" onClick={save}>{t('common.save')}</button></div>}
        </fieldset>
      </div>

      <h2 className="pr-h2">{t('ws.preview')}</h2>
      <div className="seg" role="group">
        <button className={tab === 'site' ? 'on' : ''} onClick={() => setTab('site')}>{t('ws.p.site')}</button>
        <button className={tab === 'embed' ? 'on' : ''} onClick={() => setTab('embed')}>{t('ws.p.embed')}</button>
      </div>
      <div className="browser">
        <div className="browser-bar"><i /><i /><i /><span>{tab === 'site' ? `${origin}/s/${w.slug}` : (w.allowed_domains[0] ?? 'https://www.oteliniz.com')}</span></div>
        <div className="browser-body">
          {tab === 'site'
            ? (w.site_module ? <PublicSite key={w.slug + w.theme + (w.headline?.tr ?? '')} api={api} slug={w.slug} locale={locale} mode="site" onPay={onPay} today={today} /> : <p className="ps-pad">{t('ws.siteOffPreview')}</p>)
            : <OldSite slug={w.slug} name={w.name} onPay={onPay} />}
        </div>
      </div>
      {!demo && <p className="muted small"><a href={`/s/${w.slug}`} target="_blank" rel="noopener">{t('ws.openSite')}</a></p>}
    </section>
  );
}

/** A stand-in for the hotel's existing website, with our button where the hotel pasted the code */
function OldSite({ slug, onPay }: { slug: string; name?: string; onPay: PayHandler }) {
  const { api, hotelName, locale, today } = useApp();
  const [open, setOpen] = useState(false);
  const [site, setSite] = useState<any>(null);
  const t = (k: string, p?: Record<string, unknown>) => translate(locale, k, p);
  useEffect(() => { api('GET', `/v1/public/sites/${slug}?lang=${locale}`).then(setSite).catch(() => {}); }, [slug]);
  return (
    <div className="oldsite">
      <header><b>{hotelName}</b><nav><span>{t('ws.old.home')}</span><span>{t('ws.old.rooms')}</span><span>{t('ws.old.gallery')}</span><span>{t('ws.old.contact')}</span></nav></header>
      <div className="oldsite-hero"><h2>{t('ws.old.welcome')}</h2><p>{t('ws.old.text')}</p>
        <button className="embed-btn" onClick={() => setOpen(true)}>{t('ws.old.book')}</button>
        <small>{t('ws.old.ours')}</small>
      </div>
      {open && site && (
        <Modal title={hotelName} onClose={() => setOpen(false)}>
          <div className={`ps ps-${site.theme} ps-book ps-inmodal`}>
            {site.booking_enabled ? <BookingFlow api={api} site={site} t={t} locale={locale} onPay={onPay} today={today} /> : <p>{t('ps.noBooking')}</p>}
          </div>
        </Modal>
      )}
    </div>
  );
}
