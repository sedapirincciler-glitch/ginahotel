/**
 * Transactional email contract (ADR-003 inventory, ADR-012). Provider: Resend (decision K-05, 12 Dec 2026).
 *
 * Rules:
 *  - Only transactional mail (invitations, later booking confirmations); no marketing.
 *  - Minimum data to the provider: address, name, subject and body. Nothing else about the guest or hotel.
 *  - Every message carries an idempotency key; providers that support it get it, the job queue guarantees it otherwise.
 *  - The provider is platform-level (one sender for GinaHotel), configured with environment variables, not per hotel.
 */
export interface EmailMessage {
  to: { email: string; name?: string };
  from: string;
  subject: string;
  text: string;
  html: string;
  /** e.g. "invite:<user id>:<invitation hash>" */
  idempotencyKey: string;
  /** Category for the provider's statistics, e.g. "invitation" */
  tag: string;
}

export interface EmailProvider {
  provider: string;
  /** Errors are IntegrationError: transient / rate_limited are retried, auth / permanent are not */
  send(msg: EmailMessage): Promise<{ providerMessageId: string }>;
}
