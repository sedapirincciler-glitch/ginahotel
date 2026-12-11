export const addDays = (d: string, n: number) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
export const nightsBetween = (a: string, b: string) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
/** Local calendar date (never toISOString of now) */
export const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export const isoWeekday = (d: string) => ((new Date(d + 'T00:00:00Z').getUTCDay() + 6) % 7) + 1;
export function money(v: string | number | null | undefined, currency = 'EUR', locale = 'tr') {
  if (v == null || v === '') return '–';
  return new Intl.NumberFormat(locale === 'tr' ? 'tr-TR' : 'en-GB', { style: 'currency', currency, maximumFractionDigits: 2, minimumFractionDigits: Number(v) % 1 ? 2 : 0 }).format(Number(v));
}
export function dateLabel(d: string, locale = 'tr', opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' }) {
  return new Intl.DateTimeFormat(locale === 'tr' ? 'tr-TR' : 'en-GB', { timeZone: 'UTC', ...opts }).format(new Date(d + 'T00:00:00Z'));
}
export function timeLabel(ts: string | Date | null, locale = 'tr') {
  if (!ts) return '';
  return new Intl.DateTimeFormat(locale === 'tr' ? 'tr-TR' : 'en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(ts));
}
export const CHANNEL_COLOR: Record<string, string> = {
  'booking.com': 'var(--blue)', expedia: 'var(--amber)', airbnb: 'var(--red)', direct: 'var(--green)',
};
export const channelColor = (ch: string) => CHANNEL_COLOR[ch] ?? 'var(--slate)';
export const channelName = (ch: string, t: (k: string) => string) => {
  const k = `ch.${ch}`; const s = t(k); return s === k ? ({ 'booking.com': 'Booking.com', expedia: 'Expedia', airbnb: 'Airbnb' } as Record<string, string>)[ch] ?? ch : s;
};
export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
