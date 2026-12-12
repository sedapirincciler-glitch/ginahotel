/**
 * Guest messages (ADR-024): conversations from the check-in link. The assistant answers what Tesisim knows; the team
 * sees the ones waiting for a person first, replies, and can hand a conversation back to the assistant.
 */
import React, { useEffect, useRef, useState } from 'react';
import { useApp } from './ctx.js';
import { Chip, Empty } from './ui.js';
import { dateLabel, timeLabel } from './util.js';

export function InboxPage({ canSettings }: { canSettings: boolean }) {
  const { api, hotelId, t, locale, version, changed, toast, fail, openRes } = useApp();
  const [list, setList] = useState<any | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [th, setTh] = useState<any | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const load = () => api('GET', `/v1/hotels/${hotelId}/conversations`).then((x) => { setList(x); if (!sel && x.conversations[0]) setSel(x.conversations[0].id); }).catch(fail);
  useEffect(() => { load(); const i = setInterval(load, 20000); return () => clearInterval(i); }, [version]);
  useEffect(() => { if (sel) api('GET', `/v1/hotels/${hotelId}/conversations/${sel}`).then(setTh).catch(fail); }, [sel, version]);
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); }, [th?.messages?.length]);
  const reply = async () => {
    if (!text.trim() || !sel) return;
    setBusy(true);
    try { setTh(await api('POST', `/v1/hotels/${hotelId}/conversations/${sel}/messages`, { text: text.trim() })); setText(''); changed(); } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const handBack = async () => { try { setTh(await api('POST', `/v1/hotels/${hotelId}/conversations/${sel}/hand-back`)); toast(t('inbox.handedBack')); changed(); } catch (e) { fail(e); } };
  const toggle = async (on: boolean) => { try { await api('PUT', `/v1/hotels/${hotelId}/chat-settings`, { assistant: on }); toast(t('auto.saved')); changed(); } catch (e) { fail(e); } };
  if (!list) return <section className="page"><header className="page-head"><h1>{t('inbox.title')}</h1></header><Empty>{t('common.loading')}</Empty></section>;
  const s = list.settings;
  const cur = list.conversations.find((c: any) => c.id === sel);
  return (
    <section className="page">
      <header className="page-head">
        <h1>{t('inbox.title')}</h1>
        <div className="toolbar">
          <span className="muted">{s.provider ? t(s.assistant ? 'inbox.assistantOn' : 'inbox.assistantOff', { p: s.provider }) : t('inbox.noProvider')}</span>
          {canSettings && s.provider && <button onClick={() => toggle(!s.assistant)}>{t(s.assistant ? 'inbox.turnOff' : 'inbox.turnOn')}</button>}
        </div>
      </header>
      <p className="lead">{t('inbox.lead')}</p>
      {list.conversations.length === 0 ? <Empty>{t('inbox.empty')}</Empty> : (
        <div className="inbox">
          <ul className="inbox-list" role="listbox" aria-label={t('inbox.title')}>
            {list.conversations.map((c: any) => (
              <li key={c.id} role="option" aria-selected={c.id === sel} className={(c.id === sel ? 'on ' : '') + (c.status === 'staff' && c.unread ? 'waiting' : '')} onClick={() => setSel(c.id)}>
                <div><b>{c.guest_name ?? t('inbox.guest')}</b>{c.room && <small> · {t('inbox.room', { r: c.room })}</small>}
                  {c.status === 'staff' && c.unread > 0 && <Chip tone="red">{c.unread}</Chip>}</div>
                <small className="muted">{c.last_text}</small>
                <small className="muted">{timeLabel(c.last_message_at, locale)} · {t(c.status === 'staff' ? 'inbox.team' : 'inbox.assistant')}</small>
              </li>
            ))}
          </ul>
          <div className="inbox-thread">
            {!th || !cur ? <Empty>{t('common.loading')}</Empty> : (
              <>
                <div className="inbox-head">
                  <div><b>{cur.guest_name ?? t('inbox.guest')}</b> <small className="muted">{dateLabel(cur.check_in, locale)} – {dateLabel(cur.check_out, locale)} · {cur.locale.toUpperCase()}</small></div>
                  <div className="toolbar">
                    <button className="link" onClick={() => openRes(cur.reservation_id)}>{t('chan.open')}</button>
                    {th.status === 'staff' && <button onClick={handBack}>{t('inbox.handBack')}</button>}
                  </div>
                </div>
                <div className="chat-log" aria-live="polite">
                  {th.messages.map((m: any) => (
                    <div key={m.id} className={'msg ' + m.sender}>
                      <small>{m.sender === 'guest' ? (cur.guest_name ?? t('inbox.guest')) : m.sender === 'staff' ? m.staff_name : t('inbox.assistant')} · {timeLabel(m.created_at, locale)}
                        {m.intent && m.intent !== 'smalltalk' && <> · <em>{t(`inbox.intent.${m.intent}`)}</em></>}{m.task_id && <> · {t('inbox.task')}</>}</small>
                      <span>{m.text}</span>
                    </div>
                  ))}
                  <div ref={end} />
                </div>
                <div className="chat-input">
                  <textarea rows={2} value={text} maxLength={2000} placeholder={t('inbox.replyPh')} aria-label={t('inbox.replyPh')} onChange={(e) => setText(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) reply(); }} />
                  <button className="primary" disabled={busy || !text.trim()} onClick={reply}>{t('inbox.send')}</button>
                </div>
                <small className="muted">{t(th.status === 'staff' ? 'inbox.teamNote' : 'inbox.assistantNote')}</small>
              </>
            )}
          </div>
        </div>
      )}
      <div className="notes"><p>{t('inbox.rules')}</p></div>
    </section>
  );
}
