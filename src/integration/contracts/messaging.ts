/**
 * Guest messaging contract (ADR-003 inventory; candidates: WhatsApp through Twilio, Netgsm SMS).
 * Template messages only (WhatsApp needs Meta-approved templates outside a 24-hour session).
 * The text is built from our template; the provider gets the number and the text, nothing else.
 */
import type { AdapterContext } from '../../modules/channel/types.js';

export interface OutgoingMessage {
  to: string;                       // E.164 phone, or an email address for the email fallback
  channel: 'whatsapp' | 'sms' | 'email';
  template: string;                 // e.g. 'checkin_link', 'door_code'
  locale: 'tr' | 'en';
  text: string;                     // rendered body; may hold a link or a door code: never logged
}

export interface MessagingProvider {
  readonly provider: string;
  send(ctx: AdapterContext, m: OutgoingMessage): Promise<{ messageRef: string }>;
}
