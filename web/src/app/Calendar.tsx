import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from './ctx.js';
import { Modal } from './ui.js';
import { addDays, channelColor, channelName, dateLabel, isoWeekday, money } from './util.js';

type Filter = 'all' | 'arrivals' | 'departures' | 'inhouse' | 'unassigned';
/** What is being dragged (ADR-018): a stay to move, its right edge to stretch, or an unassigned stay to place */
interface Drag { mode: 'move' | 'resize'; resId: string; lineId: string; ci: string; co: string; grab: string; guest: string; roomId: string | null; typeId: string; locked?: boolean }

export function Calendar() {
  const { api, hotelId, today, t, locale, version, openRes, newRes, fail, toast, changed } = useApp();
  const [days_, setDays] = useState<14 | 30>(() => { try { return localStorage.getItem('gina.cal.days') === '30' ? 30 : 14; } catch { return 14; } });
  const [compact, setCompact] = useState(() => { try { return localStorage.getItem('gina.cal.compact') === '1'; } catch { return false; } });
  const [filter, setFilter] = useState<Filter>('all');
  const [from, setFrom] = useState(addDays(today, -1));
  const [data, setData] = useState<any>(null);
  const [pending, setPending] = useState<{ drag: Drag; body: Record<string, unknown>; preview: any; target: string } | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const drag = useRef<Drag | null>(null);
  const DAYS = days_;
  const to = addDays(from, DAYS);

  useEffect(() => { try { localStorage.setItem('gina.cal.days', String(DAYS)); localStorage.setItem('gina.cal.compact', compact ? '1' : '0'); } catch { /* storage off */ } }, [DAYS, compact]);
  useEffect(() => {
    let live = true;
    api('GET', `/v1/hotels/${hotelId}/calendar?from=${from}&to=${to}`).then((d) => live && setData(d)).catch(fail);
    return () => { live = false; };
  }, [from, DAYS, version]);

  const days: string[] = data?.days ?? Array.from({ length: DAYS }, (_, i) => addDays(from, i));
  const short = t('days.short').split(',');
  const col = (d: string) => days.indexOf(d);
  /** Bar from the middle of the arrival day to the middle of the departure day, clipped to the range */
  const span = (ci: string, co: string) => {
    const s = ci < from ? -0.5 : col(ci);
    const e = co >= to ? DAYS + 0.5 : col(co);
    const left = Math.max(0, (s + 0.55) / DAYS), right = Math.min(1, (e + 0.45) / DAYS);
    return { left: `${left * 100}%`, width: `${Math.max(0, right - left) * 100}%`, cutL: ci < from, cutR: co > to };
  };

  // occupancy per day for the whole hotel (rooms sold / rooms open)
  const occ = useMemo(() => {
    if (!data) return null;
    const rooms = data.room_types.flatMap((rt: any) => rt.rooms);
    return Object.fromEntries(days.map((d) => {
      const closed = rooms.filter((r: any) => r.closures.some((c: any) => c.start_date <= d && c.end_date > d)).length;
      const sold = rooms.reduce((n: number, r: any) => n + r.stays.filter((s: any) => s.check_in <= d && s.check_out > d).length, 0)
        + data.room_types.reduce((n: number, rt: any) => n + rt.unassigned.filter((s: any) => s.check_in <= d && s.check_out > d).length, 0);
      const open = rooms.length - closed;
      return [d, { pct: open ? Math.round((100 * sold) / open) : 0, free: Math.max(0, open - sold) }];
    }));
  }, [data]);
  const unassignedCount = data ? data.room_types.reduce((n: number, rt: any) => n + rt.unassigned.length, 0) : 0;
  const match = (s: any) => filter === 'all' || (filter === 'arrivals' && s.check_in === today) || (filter === 'departures' && s.check_out === today)
    || (filter === 'inhouse' && s.check_in <= today && s.check_out > today) || (filter === 'unassigned' && s.unassigned);

  // ---- drag and drop
  const dayAt = (e: React.DragEvent | React.MouseEvent, el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    const i = Math.min(DAYS - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * DAYS)));
    return days[i];
  };
  const start = (e: React.DragEvent, d: Drag) => {
    if (d.locked) { e.preventDefault(); toast(t('cal.locked'), 'err'); return; }
    drag.current = d;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', d.resId);
  };
  const drop = async (e: React.DragEvent, room: { id: string; number: string; typeId: string }, rowEl: HTMLElement) => {
    e.preventDefault(); setOver(null);
    const d = drag.current; drag.current = null;
    if (!d) return;
    const day = dayAt(e, rowEl);
    const body: Record<string, unknown> = { line_id: d.lineId };
    if (d.mode === 'resize') {
      const co = addDays(day, 1);
      if (co <= d.ci || co === d.co) return;
      body.check_out = co;
    } else {
      const shift = Math.round((Date.parse(day) - Date.parse(d.grab)) / 86400000);
      if (room.id !== d.roomId) body.room_id = room.id;
      if (shift) { body.check_in = addDays(d.ci, shift); body.check_out = addDays(d.co, shift); }
      if (!body.room_id && !shift) return;
    }
    try {
      const preview = await api('POST', `/v1/hotels/${hotelId}/reservations/${d.resId}/move`, { ...body, dry_run: true });
      const simple = !preview.type_change && !body.check_in && !body.check_out;
      if (simple) { await api('POST', `/v1/hotels/${hotelId}/reservations/${d.resId}/move`, body); toast(t('cal.moved', { guest: d.guest, room: room.number })); changed(); return; }
      setPending({ drag: d, body, preview, target: room.number });
    } catch (err) { fail(err); }
  };
  const confirm = async () => {
    if (!pending) return;
    try {
      await api('POST', `/v1/hotels/${hotelId}/reservations/${pending.drag.resId}/move`, { ...pending.body, ...(pending.preview.type_change ? { type_change: true } : {}) });
      toast(t('cal.changed')); setPending(null); changed();
    } catch (err) { fail(err); }
  };

  return (
    <section className={'page cal' + (compact ? ' compact' : '')}>
      <header className="page-head">
        <h1>{t('nav.calendar')}</h1>
        <div className="toolbar">
          <button onClick={() => setFrom(addDays(from, -7))}>‹ {t('common.prev')}</button>
          <button onClick={() => setFrom(addDays(today, -1))}>{t('common.today')}</button>
          <button onClick={() => setFrom(addDays(from, 7))}>{t('common.next')} ›</button>
          <button className="primary" onClick={() => newRes()}>+ {t('cal.newRes')}</button>
        </div>
      </header>
      <div className="cal-tools">
        <div className="seg" role="group" aria-label={t('cal.filter')}>
          {(['all', 'arrivals', 'departures', 'inhouse', 'unassigned'] as Filter[]).map((f) => (
            <button key={f} className={filter === f ? 'on' : ''} aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {t(`cal.f.${f}`)}{f === 'unassigned' && unassignedCount > 0 && <b className="count">{unassignedCount}</b>}
            </button>
          ))}
        </div>
        <div className="seg" role="group" aria-label={t('cal.range')}>
          {([14, 30] as const).map((n) => <button key={n} className={DAYS === n ? 'on' : ''} aria-pressed={DAYS === n} onClick={() => setDays(n)}>{t('cal.days', { n })}</button>)}
          <button className={compact ? 'on' : ''} aria-pressed={compact} onClick={() => setCompact(!compact)}>{t('cal.compact')}</button>
        </div>
      </div>
      <p className="hint">{t('cal.hint2')}</p>
      <div className="legend">
        {['booking.com', 'expedia', 'airbnb', 'direct', 'phone'].map((c) => <span key={c}><i style={{ background: channelColor(c) }} />{channelName(c, t)}</span>)}
        <span><i className="hatch" />{t('cal.closed')}</span>
        <span>● {t('cal.lg.in')}</span><span>⬆ {t('cal.lg.upgraded')}</span><span>🔒 {t('cal.lg.locked')}</span>
      </div>
      <div className="grid-scroll">
        <div className="grid" style={{ ['--days' as any]: DAYS }}>
          <div className="g-row g-head">
            <div className="g-label" />
            <div className="g-days">
              {days.map((d) => (
                <div key={d} className={'g-day' + (d === today ? ' is-today' : '') + (isoWeekday(d) >= 6 ? ' is-weekend' : '')}>
                  <b>{dateLabel(d, locale, { day: 'numeric' })}</b>
                  <span>{short[isoWeekday(d) - 1]} {dateLabel(d, locale, { month: 'short' })}</span>
                </div>
              ))}
            </div>
          </div>
          {occ && (
            <div className="g-row g-occ">
              <div className="g-label"><b>{t('cal.occ')}</b><small>{t('cal.occHint')}</small></div>
              <div className="g-days">
                {days.map((d) => <div key={d} className={'g-occday' + (occ[d].pct >= 90 ? ' hi' : occ[d].pct >= 60 ? ' mid' : '')}><b>%{occ[d].pct}</b><span>{t('cal.free', { n: occ[d].free })}</span><i style={{ height: `${occ[d].pct}%` }} /></div>)}
              </div>
            </div>
          )}
          {!data && <div className="g-loading">{t('common.loading')}</div>}
          {data && data.room_types.length === 0 && (
            <div className="g-loading">
              <p>{t('cal.noRooms')}</p>
              <a className="button primary" href="#setup">{t('nav.setup')} →</a>
            </div>
          )}
          {data?.room_types.map((rt: any) => {
            const plan = rt.rate_plans[0];
            return (
              <div key={rt.id} className="g-type">
                <div className="g-row g-typehead">
                  <div className="g-label"><b>{rt.name}</b><small>{plan?.name} · {t('cal.available')}</small></div>
                  <div className="g-days">
                    {days.map((d) => {
                      const a = rt.available[d] ?? 0;
                      const p = plan?.days[d];
                      return (
                        <div key={d} className={'g-avail' + (a <= 0 ? ' zero' : a === 1 ? ' low' : '') + (p?.stop_sell ? ' stop' : '')}>
                          <b>{a}</b>
                          {!compact && <span>{p?.stop_sell ? '✕' : p?.price ? money(p.price, plan.currency, locale) : '–'}</span>}
                          {p?.min_stay > 1 && <em>min {p.min_stay}</em>}
                        </div>
                      );
                    })}
                  </div>
                </div>
                {rt.unassigned.length > 0 && (
                  <div className="g-row g-unassigned">
                    <div className="g-label"><small>{t('cal.unassigned')}</small><small className="muted">{t('cal.dragToRoom')}</small></div>
                    <div className="g-days bars">
                      {rt.unassigned.map((s: any, i: number) => {
                        const sp = span(s.check_in, s.check_out);
                        return (
                          <button key={s.reservation_id} draggable className={'bar unassigned' + (match({ ...s, unassigned: true }) ? '' : ' dim')} style={{ left: sp.left, width: sp.width, top: 4 + (i % 2) * 18 }}
                            onDragStart={(e) => start(e, { mode: 'move', resId: s.reservation_id, lineId: s.reservation_room_id, ci: s.check_in, co: s.check_out, grab: s.check_in < from ? from : s.check_in, guest: s.guest_name, roomId: null, typeId: rt.id })}
                            onClick={() => openRes(s.reservation_id)} title={s.guest_name}>{s.guest_name}</button>
                        );
                      })}
                    </div>
                  </div>
                )}
                {rt.rooms.map((room: any) => (
                  <div key={room.id} className={'g-row g-room' + (over === room.id ? ' drop' : '')}>
                    <div className="g-label"><b>{room.number}</b></div>
                    <div className="g-days bars"
                      onDragOver={(e) => { if (drag.current) { e.preventDefault(); if (over !== room.id) setOver(room.id); } }}
                      onDragLeave={() => setOver(null)}
                      onDrop={(e) => drop(e, { id: room.id, number: room.number, typeId: rt.id }, e.currentTarget as HTMLElement)}>
                      {days.map((d) => (
                        <button key={d} className={'g-cell' + (d === today ? ' is-today' : '') + (isoWeekday(d) >= 6 ? ' is-weekend' : '')}
                          aria-label={`${room.number} ${d}`} onClick={() => newRes({ roomTypeId: rt.id, checkIn: d < today ? today : d })} />
                      ))}
                      {room.closures.map((c: any) => {
                        const sp = span(c.start_date, c.end_date);
                        return <div key={c.id} className="bar closure" style={{ left: sp.left, width: sp.width }} title={c.reason}>{c.reason || t('cal.closed')}</div>;
                      })}
                      {room.stays.map((s: any) => {
                        const sp = span(s.check_in, s.check_out);
                        const state = s.checked_out ? ' out' : s.checked_in ? ' in' : s.status === 'hold' ? ' hold' : '';
                        const movable = !s.checked_out && s.status === 'confirmed';
                        const d0: Drag = { mode: 'move', resId: s.reservation_id, lineId: s.reservation_room_id, ci: s.check_in, co: s.check_out, grab: s.check_in, guest: s.guest_name, roomId: room.id, typeId: rt.id, locked: s.locked };
                        return (
                          <button key={s.reservation_room_id} draggable={movable}
                            className={'bar' + state + (sp.cutL ? ' cut-l' : '') + (sp.cutR ? ' cut-r' : '') + (match(s) ? '' : ' dim') + (s.locked ? ' locked' : '')}
                            style={{ left: sp.left, width: sp.width, ['--c' as any]: channelColor(s.channel) }}
                            onDragStart={(e) => start(e, { ...d0, grab: dayAt(e, (e.currentTarget.parentElement as HTMLElement)) })}
                            onClick={() => openRes(s.reservation_id)} title={`${s.guest_name} · ${channelName(s.channel, t)}${s.from_channel ? ` · ${t('cal.channelOwned')}` : ''}`}>
                            {s.checked_in && !s.checked_out && <span className="dot" />}{s.locked && '🔒 '}{s.upgraded && '⬆ '}{s.guest_name}
                            {movable && !s.locked && !s.from_channel && (
                              <span className="grip" draggable aria-label={t('cal.stretch')} onClick={(e) => e.stopPropagation()}
                                onDragStart={(e) => { e.stopPropagation(); start(e, { ...d0, mode: 'resize' }); }} />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      </div>
      {pending && (
        <Modal title={t('cal.confirm')} onClose={() => setPending(null)}>
          <p><b>{pending.drag.guest}</b></p>
          <ul className="cal-change">
            {pending.preview.type_change && <li>{t('cal.typeChange', { from: pending.preview.type_change.from, to: pending.preview.type_change.to })}</li>}
            {pending.body.room_id ? <li>{t('cal.toRoom', { room: pending.target })}</li> : null}
            {(pending.body.check_in || pending.body.check_out) && <li>{t('cal.newDates', { ci: dateLabel(pending.preview.check_in, locale), co: dateLabel(pending.preview.check_out, locale) })}</li>}
            {pending.preview.nights_added.length > 0 && <li>{t('cal.added', { n: pending.preview.nights_added.length })}</li>}
            {pending.preview.nights_removed.length > 0 && <li>{t('cal.removed', { n: pending.preview.nights_removed.length })}</li>}
            <li>{pending.preview.total_before === pending.preview.total_after
              ? t('cal.samePrice', { v: money(pending.preview.total_after, pending.preview.currency, locale) })
              : t('cal.newPrice', { a: money(pending.preview.total_before, pending.preview.currency, locale), b: money(pending.preview.total_after, pending.preview.currency, locale) })}</li>
          </ul>
          {pending.preview.type_change && <p className="muted small">{t('cal.upgradeHint')}</p>}
          <div className="toolbar end"><button onClick={() => setPending(null)}>{t('common.cancel')}</button><button className="primary" onClick={confirm}>{t('cal.apply')}</button></div>
        </Modal>
      )}
    </section>
  );
}
