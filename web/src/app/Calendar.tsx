import React, { useEffect, useState } from 'react';
import { useApp } from './ctx.js';
import { addDays, channelColor, channelName, dateLabel, isoWeekday, money } from './util.js';

const DAYS = 14;

export function Calendar() {
  const { api, hotelId, today, t, locale, version, openRes, newRes, fail } = useApp();
  const [from, setFrom] = useState(addDays(today, -1));
  const [data, setData] = useState<any>(null);
  const to = addDays(from, DAYS);

  useEffect(() => {
    let live = true;
    api('GET', `/v1/hotels/${hotelId}/calendar?from=${from}&to=${to}`).then((d) => live && setData(d)).catch(fail);
    return () => { live = false; };
  }, [from, version]);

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

  return (
    <section className="page cal">
      <header className="page-head">
        <h1>{t('nav.calendar')}</h1>
        <div className="toolbar">
          <button onClick={() => setFrom(addDays(from, -7))}>‹ {t('common.prev')}</button>
          <button onClick={() => setFrom(addDays(today, -1))}>{t('common.today')}</button>
          <button onClick={() => setFrom(addDays(from, 7))}>{t('common.next')} ›</button>
          <button className="primary" onClick={() => newRes()}>+ {t('cal.newRes')}</button>
        </div>
      </header>
      <p className="hint">{t('cal.hint')}</p>
      <div className="legend">
        {['booking.com', 'expedia', 'airbnb', 'direct', 'phone'].map((c) => <span key={c}><i style={{ background: channelColor(c) }} />{channelName(c, t)}</span>)}
        <span><i className="hatch" />{t('cal.closed')}</span>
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
                          <span>{p?.stop_sell ? '✕' : p?.price ? money(p.price, plan.currency, locale) : '–'}</span>
                          {p?.min_stay > 1 && <em>min {p.min_stay}</em>}
                        </div>
                      );
                    })}
                  </div>
                </div>
                {rt.unassigned.length > 0 && (
                  <div className="g-row g-unassigned">
                    <div className="g-label"><small>{t('cal.unassigned')}</small></div>
                    <div className="g-days bars">
                      {rt.unassigned.map((s: any, i: number) => {
                        const sp = span(s.check_in, s.check_out);
                        return (
                          <button key={s.reservation_id} className="bar unassigned" style={{ left: sp.left, width: sp.width, top: 4 + (i % 2) * 18 }}
                            onClick={() => openRes(s.reservation_id)} title={s.guest_name}>{s.guest_name}</button>
                        );
                      })}
                    </div>
                  </div>
                )}
                {rt.rooms.map((room: any) => (
                  <div key={room.id} className="g-row g-room">
                    <div className="g-label"><b>{room.number}</b></div>
                    <div className="g-days bars">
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
                        return (
                          <button key={s.reservation_room_id} className={'bar' + state + (sp.cutL ? ' cut-l' : '') + (sp.cutR ? ' cut-r' : '')}
                            style={{ left: sp.left, width: sp.width, ['--c' as any]: channelColor(s.channel) }}
                            onClick={() => openRes(s.reservation_id)} title={`${s.guest_name} · ${channelName(s.channel, t)}`}>
                            {s.checked_in && !s.checked_out && <span className="dot" />}{s.guest_name}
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
    </section>
  );
}
