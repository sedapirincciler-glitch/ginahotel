/**
 * Weekly P&L email (BUD-07, F-08): on Monday from 08:00 hotel time (S-14 proposal) the owners get last week's P&L,
 * once per week (weekly_report), only when email is on.
 */
import type { Db } from '../../db.js';
import { tx } from '../../db.js';
import { isEmailOn, queueEmail, TEMPLATES, type Locale } from '../notify/email.js';
import { monthlyPnl, weeklyPnl, weekStart } from './finance.js';

const money = (v: number | null, cur: string, l: Locale) => (v == null ? '–' : new Intl.NumberFormat(l === 'tr' ? 'tr-TR' : 'en-GB', { style: 'currency', currency: cur, maximumFractionDigits: 0 }).format(v));

TEMPLATES.weekly_pnl = {
  tr: (p) => {
    const lines = [`${p.hotel} · haftalık kâr-zarar`, `Hafta: ${p.from} – ${p.to}`, `Satılan oda gecesi: ${p.rn}`, `Oda geliri: ${p.room}`, `OTA komisyonu: −${p.commission}`, `Diğer gelir: ${p.other}`,
      `Giderler (aylık giderden dağıtılan tahmin): −${p.expenses}`, `Haftalık kâr (tahmini): ${p.profit}`, `Ay sonu kâr tahmini: ${p.month_forecast} (bütçe ${p.month_budget})`, `Yıl sonu kâr tahmini: ${p.year_forecast} (bütçe ${p.year_budget})`];
    return { subject: `${p.hotel} · haftalık kâr-zarar (${p.from})`, text: [...lines, '', p.link].join('\n'), html: `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6">${lines.map((l) => `<p style="margin:0 0 6px">${l.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]!))}</p>`).join('')}<p><a href="${p.link}">GinaHotel</a></p></div>` };
  },
  en: (p) => {
    const lines = [`${p.hotel} · weekly profit and loss`, `Week: ${p.from} – ${p.to}`, `Room nights sold: ${p.rn}`, `Room revenue: ${p.room}`, `OTA commission: −${p.commission}`, `Other revenue: ${p.other}`,
      `Expenses (estimated, spread from monthly expenses): −${p.expenses}`, `Weekly profit (estimated): ${p.profit}`, `Month-end profit forecast: ${p.month_forecast} (budget ${p.month_budget})`, `Year-end profit forecast: ${p.year_forecast} (budget ${p.year_budget})`];
    return { subject: `${p.hotel} · weekly P&L (${p.from})`, text: [...lines, '', p.link].join('\n'), html: `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6">${lines.map((l) => `<p style="margin:0 0 6px">${l.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]!))}</p>`).join('')}<p><a href="${p.link}">GinaHotel</a></p></div>` };
  },
};

export async function sendWeeklyReports(db: Db, appUrl = process.env.APP_URL ?? 'https://app.ginahotel.com') {
  if (!isEmailOn()) return 0;
  const due = (await db.query(`select h.id, h.name, (now() at time zone h.time_zone) local from hotel h join hotel_module m on m.hotel_id = h.id and m.module = 'budget'
    where extract(isodow from (now() at time zone h.time_zone)) = 1 and extract(hour from (now() at time zone h.time_zone)) >= 8`)).rows;
  let sent = 0;
  for (const h of due) {
    const localDay = new Date(h.local).toISOString().slice(0, 10);
    const lastWeek = weekStart(new Date(Date.parse(localDay) - 7 * 86400000).toISOString().slice(0, 10));
    sent += await tx(db, [h.id], async (c) => {
      const fresh = (await c.query('insert into weekly_report (hotel_id, week_start) values ($1, $2) on conflict do nothing returning 1', [h.id, lastWeek])).rowCount;
      if (!fresh) return 0;
      const w = await weeklyPnl(c, h.id, lastWeek);
      const year = +localDay.slice(0, 4), month = +localDay.slice(5, 7);
      const p = await monthlyPnl(c, h.id, year);
      const owners = (await c.query(`select u.email, u.name, u.locale from membership m join app_user u on u.id = m.user_id where m.hotel_id = $1 and m.role = 'owner'`, [h.id])).rows;
      for (const o of owners) {
        const l: Locale = o.locale === 'en' ? 'en' : 'tr', cur = w.currency;
        await queueEmail(c, { template: 'weekly_pnl', locale: l, to: { email: o.email, name: o.name }, hotelId: h.id, idempotencyKey: `weekly:${h.id}:${lastWeek}:${o.email}`,
          params: { hotel: h.name, from: w.week_start, to: w.week_end, rn: String(w.sold_rn), room: money(w.room_revenue, cur, l), commission: money(w.commission, cur, l), other: money(w.other_revenue, cur, l),
            expenses: money(w.expenses, cur, l), profit: money(w.profit, cur, l), month_forecast: money(p.months[month - 1].forecast.profit, cur, l), month_budget: money(p.months[month - 1].budget?.profit ?? null, cur, l),
            year_forecast: money(p.year_total.forecast.profit, cur, l), year_budget: money(p.year_total.budget?.profit ?? null, cur, l), link: `${appUrl}/#pnl` } });
      }
      return owners.length ? 1 : 0;
    });
  }
  return sent;
}
