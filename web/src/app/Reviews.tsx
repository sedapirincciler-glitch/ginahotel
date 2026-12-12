/**
 * Reviews (ADR-025): what guests write on Booking.com, Google and others, by topic; reply drafts a person sends.
 */
import React, { useEffect, useRef, useState } from 'react';
import { useApp } from './ctx.js';
import { Chip, Empty, Modal, Field } from './ui.js';
import { dateLabel } from './util.js';
import { parseReviewCsv } from '../../../src/modules/reviews/csv.js';

const SOURCES = ['booking', 'google', 'tripadvisor', 'airbnb', 'expedia', 'direct', 'other'];
const fmt = (v: number | null | undefined, locale: string) => (v == null ? '–' : new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(v));
const tone = (s: number | null | undefined) => (s == null ? 'slate' : s >= 0.3 ? 'green' : s <= -0.3 ? 'red' : 'amber') as 'green' | 'red' | 'amber' | 'slate';

export function ReviewsPage({ canImport }: { canImport: boolean }) {
  const { api, hotelId, today, t, locale, version, changed, toast, fail } = useApp();
  const [s, setS] = useState<any | null>(null);
  const [rows, setRows] = useState<any[] | null>(null);
  const [filter, setFilter] = useState<{ status?: string; topic?: string; negative?: boolean }>({ status: 'new' });
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [csv, setCsv] = useState<ReturnType<typeof parseReviewCsv> | null>(null);
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => { api('GET', `/v1/hotels/${hotelId}/reviews/summary`).then(setS).catch(fail); }, [version]);
  useEffect(() => {
    const q = new URLSearchParams();
    if (filter.status) q.set('status', filter.status);
    if (filter.topic) q.set('topic', filter.topic);
    if (filter.negative) q.set('negative', 'true');
    setRows(null);
    api('GET', `/v1/hotels/${hotelId}/reviews?${q}`).then((x) => setRows(x.reviews)).catch(fail);
  }, [version, filter.status, filter.topic, filter.negative]);
  const importCsv = async () => {
    if (!csv?.rows.length) return;
    try { const r = await api('POST', `/v1/hotels/${hotelId}/reviews`, { rows: csv.rows }); toast(t('rv.imported', { n: r.added, d: r.duplicates })); setCsv(null); changed(); } catch (e) { fail(e); }
  };
  if (!s) return <section className="page"><header className="page-head"><h1>{t('rv.title')}</h1></header><Empty>{t('common.loading')}</Empty></section>;
  const diff = s.last_90.rating != null && s.previous_90.rating != null ? s.last_90.rating - s.previous_90.rating : null;
  const maxN = Math.max(1, ...s.topics.map((x: any) => x.now?.n ?? 0));
  return (
    <section className="page">
      <header className="page-head">
        <h1>{t('rv.title')}</h1>
        {canImport && <div className="toolbar">
          <button onClick={() => setAdding(true)}>{t('rv.add')}</button>
          <button onClick={() => file.current?.click()}>{t('rv.csv')}</button>
          <input ref={file} type="file" hidden accept=".csv,text/csv" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setCsv(parseReviewCsv(await f.text())); e.target.value = ''; }} />
        </div>}
      </header>
      <p className="lead">{t('rv.lead')}</p>
      {!s.ai && <p className="warn-box">{t('rv.noAi', { n: s.unanalysed })}</p>}
      {s.ai && s.unanalysed > 0 && canImport && <p className="warn-box">{t('rv.unanalysed', { n: s.unanalysed })} <button className="link" onClick={async () => { try { await api('POST', `/v1/hotels/${hotelId}/reviews/analyze`); changed(); } catch (e) { fail(e); } }}>{t('rv.analyze')}</button></p>}
      {csv && (
        <div className={'card sheet-check ' + (csv.errors.length ? 'warn' : '')} role="status">
          <h2>{t('rev.csvRead', { n: csv.rows.length })}</h2>
          {csv.errors.length > 0 && <ul>{csv.errors.slice(0, 12).map((e, i) => <li key={i}>{t('rev.line', { n: e.line })} · {t(`err.${e.code}`, e.params)}</li>)}</ul>}
          <div className="row-actions"><button className="primary" disabled={!csv.rows.length} onClick={importCsv}>{t('rev.csvImport')}</button><button onClick={() => setCsv(null)}>{t('common.cancel')}</button></div>
          <p className="hint">{t('rv.csvHint')}</p>
        </div>
      )}

      <div className="kpi-row">
        <div className="kpi"><span>{t('rv.rating90')}</span><b>{fmt(s.last_90.rating, locale)}<small> / 10</small></b>
          <small className={diff == null ? '' : diff >= 0 ? 'pos' : 'neg'}>{diff == null ? t('rv.noCompare') : t('rv.vsBefore', { v: (diff > 0 ? '+' : '') + fmt(diff, locale) })}</small></div>
        <div className="kpi"><span>{t('rv.count90')}</span><b>{s.last_90.n}</b><small>{t('rv.negative', { n: s.last_90.negative })}</small></div>
        <button className="kpi link-kpi" onClick={() => setFilter({ status: 'new' })}><span>{t('rv.waiting')}</span><b>{s.waiting}</b><small>{t('rv.replied', { n: s.last_90.replied, m: s.last_90.n })}</small></button>
      </div>

      <div className="sum-grid">
        <section className="card">
          <h2>{t('rv.topics')}</h2>
          {s.topics.length === 0 ? <p className="hint">{t('rv.noTopics')}</p> : (
            <ul className="topic-bars">
              {s.topics.map((x: any) => {
                const now = x.now?.sentiment, before = x.before?.sentiment;
                return (
                  <li key={x.topic}>
                    <button className={'link' + (filter.topic === x.topic ? ' on' : '')} onClick={() => setFilter(filter.topic === x.topic ? { status: filter.status } : { topic: x.topic })}>{t(`rv.t.${x.topic}`)}</button>
                    <div className="tbar"><i className={tone(now)} style={{ width: `${((x.now?.n ?? 0) / maxN) * 100}%` }} /></div>
                    <small>{x.now?.n ?? 0}</small>
                    <Chip tone={tone(now)}>{now == null ? '–' : now >= 0.3 ? t('rv.pos') : now <= -0.3 ? t('rv.neg') : t('rv.mixed')}</Chip>
                    {now != null && before != null && Math.abs(now - before) >= 0.2 && <small className={now > before ? 'pos' : 'neg'}>{now > before ? '↑' : '↓'}</small>}
                  </li>
                );
              })}
            </ul>
          )}
          <p className="hint">{t('rv.topicsNote')}</p>
        </section>
        <section className="card">
          <h2>{t('rv.bySource')}</h2>
          <ul className="plain">{s.by_source.map((x: any) => <li key={x.source}><b>{t(`rv.src.${x.source}`)}</b> · {x.n} · {fmt(x.rating, locale)}/10</li>)}</ul>
        </section>
      </div>

      <div className="exp-bar">
        <div className="seg" role="group">
          {[['new', t('rv.f.new')], ['replied', t('rv.f.replied')], ['', t('rv.f.all')]].map(([k, l]) => (
            <button key={k} className={(filter.status ?? '') === k && !filter.negative && !filter.topic ? 'on' : ''} onClick={() => setFilter(k ? { status: k } : {})}>{l}</button>
          ))}
          <button className={filter.negative ? 'on' : ''} onClick={() => setFilter({ negative: true })}>{t('rv.f.negative')}</button>
        </div>
        {filter.topic && <Chip tone="blue">{t(`rv.t.${filter.topic}`)} <button className="icon" aria-label="×" onClick={() => setFilter({ status: 'new' })}>×</button></Chip>}
      </div>
      {!rows ? <Empty>{t('common.loading')}</Empty> : rows.length === 0 ? <Empty>{t('rv.none')}</Empty> : (
        <ul className="review-list">
          {rows.map((r) => (
            <li key={r.id} onClick={() => setOpen(r.id)} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && setOpen(r.id)}>
              <div className="rv-top">
                <b className={'rv-score ' + tone(r.rating == null ? null : (r.rating - 7.5) / 2.5)}>{fmt(r.rating, locale)}</b>
                <span>{t(`rv.src.${r.source}`)} · {r.author ?? t('rv.anon')} · {dateLabel(r.posted_on, locale)} · {r.language.toUpperCase()}</span>
                <span className="grow" />
                <Chip tone={r.status === 'new' ? 'amber' : r.status === 'replied' ? 'green' : 'slate'}>{t(`rv.st.${r.status}`)}</Chip>
              </div>
              {r.title && <b>{r.title}</b>}
              <p>{r.excerpt}{r.excerpt.length >= 280 ? '…' : ''}</p>
              <div className="rv-topics">{r.topics.map((x: any) => <Chip key={x.topic} tone={tone(x.sentiment)}>{t(`rv.t.${x.topic}`)}</Chip>)}</div>
            </li>
          ))}
        </ul>
      )}
      <div className="notes"><p>{t('rv.rules')}</p></div>
      {open && <ReviewModal id={open} onClose={() => setOpen(null)} />}
      {adding && <AddReview onClose={() => setAdding(false)} today={today} />}
    </section>
  );
}

function ReviewModal({ id, onClose }: { id: string; onClose: () => void }) {
  const { api, hotelId, t, locale, changed, toast, fail } = useApp();
  const [r, setR] = useState<any | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { api('GET', `/v1/hotels/${hotelId}/reviews/${id}`).then((x) => { setR(x); setText(x.reply ?? x.reply_draft ?? ''); }).catch(fail); }, [id]);
  const draft = async () => { setBusy(true); try { const d = await api('POST', `/v1/hotels/${hotelId}/reviews/${id}/draft`); setText(d.reply_draft); } catch (e) { fail(e); } finally { setBusy(false); } };
  const decide = async (action: 'replied' | 'ignored' | 'reopen') => {
    setBusy(true);
    try {
      if (action === 'replied') { try { await navigator.clipboard.writeText(text); } catch { /* clipboard off */ } }
      setR(await api('POST', `/v1/hotels/${hotelId}/reviews/${id}/decision`, { action, ...(action === 'replied' ? { reply: text } : {}) }));
      toast(t(`rv.done.${action}`)); changed();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  return (
    <Modal title={t('rv.review')} onClose={onClose} wide>
      {!r ? <Empty>{t('common.loading')}</Empty> : (
        <div className="rv-modal">
          <p className="muted">{t(`rv.src.${r.source}`)} · {r.author ?? t('rv.anon')} · {dateLabel(r.posted_on, locale)} · {r.rating == null ? '–' : `${fmt(r.rating_raw, locale)}/${r.scale}`}</p>
          {r.title && <h3>{r.title}</h3>}
          <blockquote>{r.text}</blockquote>
          <div className="rv-topics">{r.topics.map((x: any) => <Chip key={x.topic} tone={tone(x.sentiment)}>{t(`rv.t.${x.topic}`)}</Chip>)}</div>
          <Field label={t('rv.reply')} hint={t('rv.replyHint')}>
            <textarea rows={8} value={text} maxLength={3000} onChange={(e) => setText(e.target.value)} disabled={r.status === 'replied'} />
          </Field>
          <div className="row-actions">
            {r.status !== 'replied' && <button onClick={draft} disabled={busy}>{t(text ? 'rv.redraft' : 'rv.draft')}</button>}
            {r.status !== 'replied' && <button className="primary" disabled={busy || !text.trim()} onClick={() => decide('replied')}>{t('rv.markReplied')}</button>}
            {r.status === 'new' && <button disabled={busy} onClick={() => decide('ignored')}>{t('rv.ignore')}</button>}
            {r.status !== 'new' && <button disabled={busy} onClick={() => decide('reopen')}>{t('rv.reopen')}</button>}
          </div>
          {r.status === 'replied' && <p className="hint">{t('rv.repliedBy', { n: r.replied_by_name ?? '–', d: new Date(r.replied_at).toLocaleDateString(locale) })}</p>}
        </div>
      )}
    </Modal>
  );
}

function AddReview({ onClose, today }: { onClose: () => void; today: string }) {
  const { api, hotelId, t, changed, toast, fail } = useApp();
  const [f, setF] = useState({ source: 'booking', posted_on: today, rating: '', author: '', title: '', text: '' });
  const scale = ['google', 'tripadvisor', 'airbnb'].includes(f.source) ? 5 : 10;
  const save = async () => {
    try {
      await api('POST', `/v1/hotels/${hotelId}/reviews`, { rows: [{ source: f.source, posted_on: f.posted_on, text: f.text.trim(), scale, rating: f.rating ? Number(f.rating.replace(',', '.')) : null, author: f.author || null, title: f.title || null }] });
      toast(t('rv.added')); changed(); onClose();
    } catch (e) { fail(e); }
  };
  return (
    <Modal title={t('rv.add')} onClose={onClose}>
      <div className="form-grid">
        <Field label={t('rv.source')}><select value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })}>{SOURCES.map((x) => <option key={x} value={x}>{t(`rv.src.${x}`)}</option>)}</select></Field>
        <Field label={t('rv.date')}><input type="date" value={f.posted_on} max={today} onChange={(e) => setF({ ...f, posted_on: e.target.value })} /></Field>
        <Field label={t('rv.ratingOf', { s: scale })}><input inputMode="decimal" value={f.rating} onChange={(e) => setF({ ...f, rating: e.target.value })} /></Field>
        <Field label={t('rv.author')} hint={t('rv.authorHint')}><input value={f.author} maxLength={120} onChange={(e) => setF({ ...f, author: e.target.value })} /></Field>
      </div>
      <Field label={t('rv.titleF')}><input value={f.title} maxLength={200} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
      <Field label={t('rv.text')}><textarea rows={6} value={f.text} maxLength={5000} onChange={(e) => setF({ ...f, text: e.target.value })} /></Field>
      <div className="row-actions"><button className="primary" disabled={!f.text.trim()} onClick={save}>{t('common.save')}</button><button onClick={onClose}>{t('common.cancel')}</button></div>
    </Modal>
  );
}
