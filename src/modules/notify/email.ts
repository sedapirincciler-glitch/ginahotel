/**
 * Outgoing email (ADR-012). Messages go through the job queue (ADR-003): queued in the same transaction as the change
 * that causes them, sent by the worker, retried on transient errors, an alert when they finally fail.
 *
 * Rules:
 *  E-01 Email is on only when EMAIL_PROVIDER is set; then EMAIL_FROM and APP_URL are required (startup fails otherwise).
 *       Without it the invitation link is shown to the inviter, as before.
 *  E-02 Secrets in a message (the invitation link) are stored encrypted in the job, never in plain text.
 *  E-03 Texts come from templates in both languages (ADR-007); the language is the recipient's, else the sender's.
 *  E-04 The same message is never sent twice (job idempotency key).
 *  E-05 Messages to guests and to the GinaHotel team are queued only when email is on (a queued message with no
 *       provider would fail and raise an alert for nothing).
 *  E-06 A guest's language: Turkish for a +90 phone number or a .tr address, else English (until guests choose).
 */
import type { Db, Tx } from '../../db.js';
import { decrypt, encrypt } from '../../integration/encryption.js';
import { enqueue, registerHandler, type Job } from '../../integration/jobs.js';
import type { EmailProvider } from '../../integration/contracts/email.js';

export type Locale = 'tr' | 'en';

export interface EmailConfig { provider: string; from: string; appUrl: string }

/** E-01 */
export function emailConfig(env: NodeJS.ProcessEnv = process.env): EmailConfig | null {
  const provider = env.EMAIL_PROVIDER?.trim();
  if (!provider) return null;
  const from = env.EMAIL_FROM?.trim(), appUrl = env.APP_URL?.trim().replace(/\/+$/, '');
  if (!from || !appUrl) throw new Error('EMAIL_PROVIDER is set: EMAIL_FROM and APP_URL are required too');
  if (!/^https:\/\//.test(appUrl) && env.NODE_ENV === 'production') throw new Error('APP_URL must be https in production');
  return { provider, from, appUrl };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

interface Rendered { subject: string; text: string; html: string }
type Template = (p: Record<string, string>) => Rendered;

const page = (lines: string[], button?: { href: string; label: string }) =>
  `<div style="font-family:Arial,sans-serif;font-size:16px;line-height:1.5;color:#0e1116;max-width:560px">${lines.map((l) => `<p>${esc(l)}</p>`).join('')}` +
  (button ? `<p><a href="${esc(button.href)}" style="display:inline-block;background:#1f5eff;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:bold">${esc(button.label)}</a></p><p style="font-size:13px;color:#5b6472">${esc(button.href)}</p>` : '') +
  '</div>';

/** E-03: every template in both languages */
export const TEMPLATES: Record<string, Record<Locale, Template>> = {
  invitation: {
    tr: (p) => ({
      subject: `${p.hotel} ekibine davet edildiniz`,
      text: `Merhaba ${p.name},\n\n${p.inviter} sizi GinaHotel'de ${p.hotel} ekibine ekledi.\n\nŞifrenizi belirlemek ve iki adımlı doğrulamayı kurmak için bu bağlantıyı açın (${p.hours} saat geçerli, bir kez kullanılır):\n${p.link}\n\nBu daveti beklemiyorsanız e-postayı yok sayabilirsiniz.`,
      html: page([`Merhaba ${p.name},`, `${p.inviter} sizi GinaHotel'de ${p.hotel} ekibine ekledi.`, `Şifrenizi belirlemek ve iki adımlı doğrulamayı kurmak için aşağıdaki düğmeye basın. Bağlantı ${p.hours} saat geçerli ve bir kez kullanılır.`],
        { href: p.link, label: 'Daveti kabul et' }) + page(['Bu daveti beklemiyorsanız e-postayı yok sayabilirsiniz.']),
    }),
    en: (p) => ({
      subject: `You have been invited to the ${p.hotel} team`,
      text: `Hello ${p.name},\n\n${p.inviter} added you to the ${p.hotel} team on GinaHotel.\n\nOpen this link to set your password and two-step verification (valid for ${p.hours} hours, works once):\n${p.link}\n\nIf you were not expecting this invitation, you can ignore this email.`,
      html: page([`Hello ${p.name},`, `${p.inviter} added you to the ${p.hotel} team on GinaHotel.`, `Press the button below to set your password and two-step verification. The link is valid for ${p.hours} hours and works once.`],
        { href: p.link, label: 'Accept the invitation' }) + page(['If you were not expecting this invitation, you can ignore this email.']),
    }),
  },
};

TEMPLATES.signup_code = {
  tr: (p) => ({
    subject: `GinaHotel doğrulama kodunuz: ${p.code}`,
    text: `Merhaba ${p.name},\n\n${p.hotel} için GinaHotel hesabınızı açmak üzeresiniz. Doğrulama kodunuz:\n\n${p.code}\n\nKod ${p.minutes} dakika geçerli. Bu kaydı siz başlatmadıysanız e-postayı yok sayabilirsiniz; hesap açılmaz.`,
    html: page([`Merhaba ${p.name},`, `${p.hotel} için GinaHotel hesabınızı açmak üzeresiniz. Doğrulama kodunuz:`]) +
      `<p style="font:700 32px/1.2 ui-monospace,Menlo,monospace;letter-spacing:6px;margin:8px 0 16px">${esc(p.code)}</p>` +
      page([`Kod ${p.minutes} dakika geçerli. Bu kaydı siz başlatmadıysanız e-postayı yok sayabilirsiniz; hesap açılmaz.`]),
  }),
  en: (p) => ({
    subject: `Your GinaHotel verification code: ${p.code}`,
    text: `Hello ${p.name},\n\nYou are about to open a GinaHotel account for ${p.hotel}. Your verification code:\n\n${p.code}\n\nThe code is valid for ${p.minutes} minutes. If you did not start this sign-up, ignore this email; no account is opened.`,
    html: page([`Hello ${p.name},`, `You are about to open a GinaHotel account for ${p.hotel}. Your verification code:`]) +
      `<p style="font:700 32px/1.2 ui-monospace,Menlo,monospace;letter-spacing:6px;margin:8px 0 16px">${esc(p.code)}</p>` +
      page([`The code is valid for ${p.minutes} minutes. If you did not start this sign-up, ignore this email; no account is opened.`]),
  }),
};

const money = (v: string, cur: string, l: Locale) => new Intl.NumberFormat(l === 'tr' ? 'tr-TR' : 'en-GB', { style: 'currency', currency: cur }).format(Number(v));
const day = (d: string, l: Locale) => new Date(d + 'T00:00:00Z').toLocaleDateString(l === 'tr' ? 'tr-TR' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

TEMPLATES.booking_confirmation = {
  tr: (p) => {
    const lines = [`Merhaba ${p.name},`, `${p.hotel} rezervasyonunuz onaylandı.`, `Giriş: ${day(p.check_in, 'tr')}, ${p.check_in_from} itibarıyla`, `Çıkış: ${day(p.check_out, 'tr')}, ${p.check_out_until}’a kadar`,
      `Oda: ${p.room_type} · ${p.guests} kişi`, `Toplam: ${money(p.total, p.currency, 'tr')}${p.paid !== '0' ? ` · Ödenen: ${money(p.paid, p.currency, 'tr')}` : ' · Ödeme otelde'}`,
      ...(p.self_checkin === '1' ? ['Otelimizde resepsiyon yok: girişten önce check-in bağlantısı göndereceğiz; kimliğinizi doğrulayınca kapı kodunuz telefonunuza gelecek.'] : []),
      ...(p.address ? [`Adres: ${p.address}`] : []), `Rezervasyon numarası: ${p.ref}`];
    return { subject: `${p.hotel} · rezervasyonunuz onaylandı (${p.ref})`, text: lines.join('\n'), html: page(lines) };
  },
  en: (p) => {
    const lines = [`Hello ${p.name},`, `Your booking at ${p.hotel} is confirmed.`, `Arrival: ${day(p.check_in, 'en')}, from ${p.check_in_from}`, `Departure: ${day(p.check_out, 'en')}, by ${p.check_out_until}`,
      `Room: ${p.room_type} · ${p.guests} guests`, `Total: ${money(p.total, p.currency, 'en')}${p.paid !== '0' ? ` · Paid: ${money(p.paid, p.currency, 'en')}` : ' · Pay at the hotel'}`,
      ...(p.self_checkin === '1' ? ['There is no reception at our hotel: we will send you a check-in link before arrival; once your ID is verified, your door code arrives on your phone.'] : []),
      ...(p.address ? [`Address: ${p.address}`] : []), `Booking reference: ${p.ref}`];
    return { subject: `${p.hotel} · your booking is confirmed (${p.ref})`, text: lines.join('\n'), html: page(lines) };
  },
};
TEMPLATES.checkin_link = {
  tr: (p) => ({ subject: `${p.hotel} · girişinizi önceden tamamlayın`,
    text: `Merhaba ${p.name},\n\n${p.hotel} için girişinizi önceden tamamlayın: kimliğinizi doğrulayın, giriş günü kapı kodunuz telefonunuza gelsin.\n${p.link}`,
    html: page([`Merhaba ${p.name},`, `${p.hotel} için girişinizi önceden tamamlayın: kimliğinizi doğrulayın, giriş günü kapı kodunuz telefonunuza gelsin.`], { href: p.link, label: 'Check-in yap' }) }),
  en: (p) => ({ subject: `${p.hotel} · complete your check-in in advance`,
    text: `Hello ${p.name},\n\nComplete your check-in for ${p.hotel} in advance: verify your ID and your door code arrives on your phone on the arrival day.\n${p.link}`,
    html: page([`Hello ${p.name},`, `Complete your check-in for ${p.hotel} in advance: verify your ID and your door code arrives on your phone on the arrival day.`], { href: p.link, label: 'Check in' }) }),
};
TEMPLATES.consulting_request = {
  tr: (p) => {
    const lines = [`Yeni danışmanlık talebi: ${p.hotel}`, `Konu: ${p.topic}`, `İsteyen: ${p.user}`, `Telefon: ${p.phone || '–'}`, `Uygun zaman: ${p.when || '–'}`, `Not: ${p.message || '–'}`];
    return { subject: `Danışmanlık talebi · ${p.hotel} · ${p.topic}`, text: lines.join('\n'), html: page(lines) };
  },
  en: (p) => {
    const lines = [`New consulting request: ${p.hotel}`, `Topic: ${p.topic}`, `From: ${p.user}`, `Phone: ${p.phone || '–'}`, `When: ${p.when || '–'}`, `Note: ${p.message || '–'}`];
    return { subject: `Consulting request · ${p.hotel} · ${p.topic}`, text: lines.join('\n'), html: page(lines) };
  },
};

/** E-05: set at start-up (API and worker) from the email configuration */
let emailOn = false;
let teamAddress: string | null = null;
export function setEmailOn(cfg: EmailConfig | null, env: NodeJS.ProcessEnv = process.env) {
  emailOn = !!cfg;
  teamAddress = cfg ? env.TEAM_EMAIL?.trim() || null : null;
}
export const isEmailOn = () => emailOn;
export const teamEmail = () => teamAddress;
/** E-06 */
export const guestLocale = (phone?: string | null, email?: string | null): Locale => (/^\+?90/.test((phone ?? '').replace(/\s/g, '')) || /\.tr$/i.test(email ?? '') ? 'tr' : 'en');

export function render(template: string, locale: Locale, params: Record<string, string>): Rendered {
  const t = TEMPLATES[template]?.[locale] ?? TEMPLATES[template]?.tr;
  if (!t) throw new Error(`No email template: ${template}`);
  return t(params);
}

export interface QueuedEmail {
  template: keyof typeof TEMPLATES;
  locale: Locale;
  to: { email: string; name?: string };
  params: Record<string, string>;
  /** E-02: stored encrypted */
  secretParams?: Record<string, string>;
  idempotencyKey: string;
  hotelId?: string | null;
}

export async function queueEmail(c: Tx | Db, m: QueuedEmail) {
  return enqueue(c, {
    kind: 'email.send', idempotencyKey: `email:${m.idempotencyKey}`, hotelId: m.hotelId ?? null,
    payload: { template: m.template, locale: m.locale, to: m.to, params: m.params, secret: m.secretParams ? encrypt(m.secretParams) : null },
  });
}

/** The worker registers this with the configured provider. */
export function registerEmailJobs(provider: EmailProvider, cfg: EmailConfig) {
  registerHandler('email.send', async (job: Job) => {
    const p = job.payload;
    const params = { ...p.params, ...(p.secret ? decrypt(p.secret) : {}) };
    const r = render(p.template, p.locale, params);
    await provider.send({ to: p.to, from: cfg.from, ...r, idempotencyKey: `gina-job-${job.id}`, tag: p.template });
  });
}

/**
 * The adapter for the configured provider: Resend (decision K-05, 12 Dec 2026). The fake provider is for development
 * and tests and is refused in production.
 */
export async function emailProvider(cfg: EmailConfig, env: NodeJS.ProcessEnv = process.env): Promise<EmailProvider> {
  if (cfg.provider === 'fake') {
    if (env.NODE_ENV === 'production') throw new Error('EMAIL_PROVIDER=fake is not allowed in production');
    const { fakeEmailProvider, newFakeEmailState } = await import('../../integration/adapters/fake-email.js');
    const inner = fakeEmailProvider(newFakeEmailState());
    // Development: the message is logged without its body (the body holds the invitation link)
    return { provider: 'fake', send: async (m) => { console.log(JSON.stringify({ email: 'fake', to: m.to.email, subject: m.subject })); return inner.send(m); } };
  }
  if (cfg.provider === 'resend') {
    const apiKey = env.RESEND_API_KEY?.trim();
    if (!apiKey) throw new Error('EMAIL_PROVIDER=resend: RESEND_API_KEY is required');
    const { resendEmailProvider } = await import('../../integration/adapters/resend-email.js');
    return resendEmailProvider({ apiKey });
  }
  throw new Error(`No email adapter for "${cfg.provider}" (supported: resend; fake outside production)`);
}
