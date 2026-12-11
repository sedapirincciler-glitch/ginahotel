/**
 * Panel · self check-in (ADR-013): the day's arrivals with identity, door code, KBS; the owner's manual decisions.
 */
import React, { useEffect, useState } from 'react';
import { useApp } from './ctx.js';
import { Chip, Drawer, Empty, Field } from './ui.js';
import { addDays, channelName, dateLabel, money, timeLabel } from './util.js';

type Tone = 'blue' | 'green' | 'amber' | 'red' | 'slate' | 'ink';
const CK_TONE: Record<string, Tone> = { new: 'slate', link_sent: 'slate', verifying: 'amber', manual_review: 'red', approved: 'blue', pin_ready: 'green', in_house: 'green', checked_out: 'slate', rejected: 'red' };
const G_TONE: Record<string, Tone> = { pending: 'slate', verifying: 'amber', verified: 'green', approved_manually: 'green', manual_review: 'red', rejected: 'red' };

export function CheckinPage() {
  const { api, hotelId, today, t, locale, version, fail } = useApp();
  const [date, setDate] = useState(today);
  const [rows, setRows] = useState<any[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'review' | 'waiting' | 'ready' | 'in'>('all');
  useEffect(() => { setRows(null); api('GET', `/v1/hotels/${hotelId}/checkins?date=${date}`).then((d) => setRows(d.arrivals)).catch(fail); }, [date, version]);

  const bucket = (r: any) => r.status === 'manual_review' ? 'review' : r.status === 'in_house' || r.checked_in_at ? 'in' : r.status === 'approved' || r.status === 'pin_ready' ? 'ready' : 'waiting';
  const counts = (rows ?? []).reduce((a: Record<string, number>, r) => { a[bucket(r)] = (a[bucket(r)] ?? 0) + 1; return a; }, {});
  const shown = (rows ?? []).filter((r) => filter === 'all' || bucket(r) === filter);

  return (
    <section className="page">
      <header className="page-head">
        <h1>{t('ci.title', { d: dateLabel(date, locale, { weekday: 'long', day: 'numeric', month: 'long' }) })}</h1>
        <div className="toolbar">
          <button onClick={() => setDate(addDays(date, -1))} aria-label={t('common.prev')}>‹</button>
          <button onClick={() => setDate(today)}>{t('common.today')}</button>
          <button onClick={() => setDate(addDays(date, 1))} aria-label={t('common.next')}>›</button>
        </div>
      </header>
      <p className="lead">{t('ci.lead')}</p>
      {!rows ? <Empty>{t('common.loading')}</Empty> : (
        <>
          <div className="kpi-row">
            {(['all', 'review', 'waiting', 'ready', 'in'] as const).map((k) => (
              <button key={k} className={'kpi kpi-btn' + (filter === k ? ' on' : '')} onClick={() => setFilter(k)} aria-pressed={filter === k}>
                <span>{t(`ci.k.${k}`)}</span><b className={k === 'review' && counts.review ? 'neg' : ''}>{k === 'all' ? rows.length : counts[k] ?? 0}</b>
              </button>
            ))}
          </div>
          {shown.length === 0 ? <Empty>{t('ci.empty')}</Empty> : (
            <div className="table-scroll">
              <table className="list stack">
                <thead><tr><th>{t('common.guest')}</th><th>{t('ci.room')}</th><th>{t('ci.identity')}</th><th>{t('ci.payment')}</th><th>{t('ci.door')}</th><th>KBS</th></tr></thead>
                <tbody>
                  {shown.map((r) => {
                    const gs: any[] = r.guests ?? [];
                    const ok = gs.filter((g) => g.status === 'verified' || g.status === 'approved_manually').length;
                    return (
                      <tr key={r.reservation_id} onClick={() => setOpen(r.reservation_id)} className={r.status === 'manual_review' ? 'attn' : ''}>
                        <td data-l={t('common.guest')}><b>{r.guest_name}</b><br /><small className="muted">{t('ci.adults', { n: r.adults })} · {channelName(r.channel, t)}</small></td>
                        <td data-l={t('ci.room')}>{r.rooms || '–'}<br /><small className="muted">{dateLabel(r.check_in, locale)} – {dateLabel(r.check_out, locale)}</small></td>
                        <td data-l={t('ci.identity')}>{r.checkin_id ? <Chip tone={CK_TONE[r.status]}>{r.status === 'verifying' || r.status === 'link_sent' ? t('ci.okOf', { ok, n: gs.length }) : t(`ci.st.${r.status}`)}</Chip> : <span className="muted">{t('ci.noLink')}</span>}</td>
                        <td data-l={t('ci.payment')}>{r.payment_status === 'ota_collected' ? t('ci.otaPaid') : Number(r.balance) > 0 ? t('ci.due', { v: money(r.balance, 'EUR', locale) }) : Number(r.balance) < 0 ? t('ci.credit') : r.balance == null ? '–' : t('ci.paid')}</td>
                        <td data-l={t('ci.door')}>{r.first_entry_at ? t('ci.used', { at: timeLabel(r.first_entry_at, locale) }) : r.pin_sent_at ? t('ci.pinSent') : r.status === 'approved' ? t('ci.pinAt') : '–'}</td>
                        <td data-l="KBS">{gs.length && gs.every((g) => g.kbs === 'sent') ? <Chip tone="green">{t('ci.kbsSent')}</Chip> : gs.some((g) => g.kbs === 'failed') ? <Chip tone="red">{t('ci.kbsFailed')}</Chip> : '–'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      {open && <CheckinDrawer reservationId={open} row={rows?.find((r) => r.reservation_id === open)} onClose={() => setOpen(null)} />}
    </section>
  );
}

function CheckinDrawer({ reservationId, row, onClose }: { reservationId: string; row: any; onClose: () => void }) {
  const { api, hotelId, t, locale, changed, toast, fail, demo, openRes } = useApp();
  const [d, setD] = useState<any | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [decide, setDecide] = useState<{ guestId: string; decision: 'approve' | 'reject' | 'retry' } | null>(null);
  const [reason, setReason] = useState('');
  const [err, setErr] = useState(false);
  const id = row?.checkin_id as string | undefined;
  const load = () => { if (id) api('GET', `/v1/hotels/${hotelId}/checkins/${id}`).then(setD).catch(fail); };
  useEffect(load, [id]);

  const sendLink = async () => {
    try { const r = await api('POST', `/v1/hotels/${hotelId}/reservations/${reservationId}/checkin-link`); setLink(r.link); toast(t('ci.linkSent')); changed(); }
    catch (e) { fail(e); }
  };
  const pin = async (resend: boolean) => { try { setD(await api('POST', `/v1/hotels/${hotelId}/checkins/${id}/pin`, { resend })); toast(t(resend ? 'ci.pinResent' : 'ci.pinDone')); changed(); } catch (e) { fail(e); } };
  const submit = async () => {
    if (!decide) return;
    if (reason.trim().length < 3) { setErr(true); return; }
    try { setD(await api('POST', `/v1/hotels/${hotelId}/checkins/${id}/guests/${decide.guestId}/decision`, { decision: decide.decision, reason: reason.trim() })); setDecide(null); setReason(''); changed(); toast(t('ci.decided')); }
    catch (e) { fail(e); }
  };

  return (
    <Drawer title={<><b>{row?.guest_name}</b><small>{t('ci.drawerSub', { n: row?.adults ?? 1 })}</small></>} onClose={onClose}>
      <div className="toolbar">
        {row && !['in_house', 'checked_out'].includes(row.status) && <button className={id ? '' : 'primary'} onClick={sendLink}>{t(id ? 'ci.resendLink' : 'ci.sendLink')}</button>}
        {d?.status === 'approved' && <button className="primary" onClick={() => pin(false)}>{t('ci.sendPinNow')}</button>}
        {d?.has_pin && d.status === 'pin_ready' && <button onClick={() => pin(true)}>{t('ci.resendPin')}</button>}
        <button className="link" onClick={() => openRes(reservationId)}>{t('ci.openRes')}</button>
      </div>
      {link && <div className="linkbox"><p className="hint">{t('ci.linkHint')}</p><code>{link}</code>{demo && <p className="hint">{t('ci.linkDemo')}</p>}</div>}
      {!id ? <p className="hint">{t('ci.noLinkHint')}</p> : !d ? <Empty>{t('common.loading')}</Empty> : (
        <>
          <p><Chip tone={CK_TONE[d.status]}>{t(`ci.st.${d.status}`)}</Chip> {d.arrival_window && <span className="muted"> · {t('ci.arrival', { w: d.arrival_window })}</span>}</p>
          {d.pin_valid_from && <p className="hint">{t('ci.pinWindow', { from: timeLabel(d.pin_valid_from, locale), to: timeLabel(d.pin_valid_to, locale) })}</p>}
          <h3>{t('ci.guests')}</h3>
          <ul className="guests">
            {d.guests.map((g: any) => (
              <li key={g.id}>
                <div className="g-head"><b>{g.name ?? t('ci.guestN', { n: g.ordinal })}</b><Chip tone={G_TONE[g.status]}>{t(`ci.g.${g.status}`)}</Chip>{g.kbs_status === 'sent' && <Chip tone="green">KBS</Chip>}</div>
                {Object.keys(g.checks ?? {}).length > 0 && (
                  <dl className="checks-grid">
                    <dt>{t('ci.c.document')}</dt><dd className={g.checks.documentAuthentic === 'pass' ? 'pos' : 'neg'}>{t(`ci.c.v.${g.checks.documentAuthentic}`)}</dd>
                    <dt>{t('ci.c.liveness')}</dt><dd className={g.checks.liveness === 'pass' ? 'pos' : 'neg'}>{t(`ci.c.v.${g.checks.liveness}`)}</dd>
                    <dt>{t('ci.c.face')}</dt><dd className={g.checks.faceMatch === 'high' ? 'pos' : 'neg'}>{t(`ci.c.v.${g.checks.faceMatch}`)}</dd>
                    <dt>{t('ci.c.adult')}</dt><dd className={g.checks.adult ? 'pos' : 'neg'}>{t(g.checks.adult ? 'ci.yes' : 'ci.no')}</dd>
                    <dt>{t('ci.c.valid')}</dt><dd className={g.checks.valid_document ? 'pos' : 'neg'}>{t(g.checks.valid_document ? 'ci.yes' : 'ci.no')}</dd>
                    {g.checks.name_match != null && <><dt>{t('ci.c.name')}</dt><dd className={g.checks.name_match ? 'pos' : 'neg'}>{t(g.checks.name_match ? 'ci.yes' : 'ci.no')}</dd></>}
                  </dl>
                )}
                {g.attempts > 0 && <small className="muted">{t('ci.attempts', { n: g.attempts })}</small>}
                {g.decided_reason && <small className="muted"> · {t('ci.reason', { r: g.decided_reason })}</small>}
                {(g.status === 'manual_review' || g.status === 'pending' && g.attempts > 0) && (
                  <div className="toolbar small">
                    <button className="primary" onClick={() => setDecide({ guestId: g.id, decision: 'approve' })}>{t('ci.approve')}</button>
                    <button onClick={() => setDecide({ guestId: g.id, decision: 'retry' })}>{t('ci.retry')}</button>
                    <button className="link danger" onClick={() => setDecide({ guestId: g.id, decision: 'reject' })}>{t('ci.reject')}</button>
                  </div>
                )}
                {decide && decide.guestId === g.id && (
                  <div className="decide">
                    <Field label={t(`ci.reasonFor.${decide.decision}`)}><input value={reason} onChange={(e) => { setReason(e.target.value); setErr(false); }} autoFocus /></Field>
                    {err && <span className="warn-text">{t('ci.reasonRequired')}</span>}
                    <div className="toolbar small"><button className="primary" onClick={submit}>{t('common.save')}</button><button className="link" onClick={() => { setDecide(null); setReason(''); }}>{t('common.cancel')}</button></div>
                    {decide.decision === 'approve' && <p className="hint">{t('ci.approveHint')}</p>}
                  </div>
                )}
              </li>
            ))}
          </ul>
          <h3>{t('ci.log')}</h3>
          <ul className="events">{d.events.map((e: any, i: number) => <li key={i}><small>{timeLabel(e.at, locale)}</small> {t(`ci.e.${e.kind}`, e.params ?? {})}{e.by_name ? ` · ${e.by_name}` : ''}</li>)}</ul>
          <p className="hint">{t('ci.privacy')}</p>
        </>
      )}
    </Drawer>
  );
}
