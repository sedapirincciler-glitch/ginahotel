/**
 * Resend adapter (contract: src/integration/contracts/email.ts; decision K-05, 12 Dec 2026).
 * API: POST https://api.resend.com/emails, Bearer key, Idempotency-Key header (≤256 chars, 24 h).
 *
 * Error classes (ADR-003):
 *   429 (rate or quota), 403 email_above_quota      → rate_limited (Retry-After if given; quota: 1 h)
 *   409 concurrent_idempotent_requests, 5xx, network → transient
 *   401, other 403                                   → auth (wrong, restricted or suspended key; unverified domain)
 *   400, 404, 405, 409 other, 422                    → permanent
 * Data: account data and logs are kept in the US → KVKK cross-border transfer inventory (ADR-010, E-05).
 * The API key is a secret: environment variable RESEND_API_KEY, entered in the hosting panel, never logged.
 */
import { IntegrationError } from '../errors.js';
import type { EmailMessage, EmailProvider } from '../contracts/email.js';

const URL = 'https://api.resend.com/emails';
const tagValue = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 256);

export function resendEmailProvider(opts: { apiKey: string; fetch?: typeof fetch; timeoutMs?: number }): EmailProvider {
  const doFetch = opts.fetch ?? fetch;
  return {
    provider: 'resend',
    async send(msg: EmailMessage) {
      let res: Response;
      try {
        res = await doFetch(URL, {
          method: 'POST',
          headers: { authorization: `Bearer ${opts.apiKey}`, 'content-type': 'application/json', 'idempotency-key': msg.idempotencyKey.slice(0, 256) },
          body: JSON.stringify({
            from: msg.from, to: [msg.to.name ? `${msg.to.name.replace(/[<>"]/g, '')} <${msg.to.email}>` : msg.to.email],
            subject: msg.subject, text: msg.text, html: msg.html, tags: [{ name: 'category', value: tagValue(msg.tag) }],
          }),
          signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
        });
      } catch (e) {
        throw new IntegrationError('transient', `resend: network error (${(e as Error).name})`);
      }
      const body: any = await res.json().catch(() => ({}));
      if (res.ok && typeof body?.id === 'string') return { providerMessageId: body.id };
      if (res.ok) throw new IntegrationError('transient', 'resend: unexpected response');
      throw classifyResend(res.status, String(body?.name ?? ''), String(body?.message ?? ''), res.headers.get('retry-after'));
    },
  };
}

export function classifyResend(status: number, name: string, message: string, retryAfter: string | null): IntegrationError {
  const text = `resend ${status} ${name}: ${message}`.slice(0, 300); // the provider's text, never the key or the email body
  const after = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) : undefined;
  if (status === 429) return new IntegrationError('rate_limited', text, after ?? (/quota/.test(name) ? 3600 : undefined));
  if (status === 403 && name === 'email_above_quota') return new IntegrationError('rate_limited', text, 3600);
  if (status === 409 && name === 'concurrent_idempotent_requests') return new IntegrationError('transient', text);
  if (status >= 500) return new IntegrationError('transient', text);
  if (status === 401 || status === 403) return new IntegrationError('auth', text);
  return new IntegrationError('permanent', text);
}
