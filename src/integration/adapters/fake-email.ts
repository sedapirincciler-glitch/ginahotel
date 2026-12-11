/**
 * Fake email provider for tests and development (contract: src/integration/contracts/email.ts).
 * Keeps sent messages in memory. Real adapters (Postmark or Resend, K-05) must pass the same tests.
 */
import { IntegrationError } from '../errors.js';
import type { EmailMessage, EmailProvider } from '../contracts/email.js';

export interface FakeEmailState { sent: EmailMessage[]; failNext?: IntegrationError }
export const newFakeEmailState = (): FakeEmailState => ({ sent: [] });

export function fakeEmailProvider(state: FakeEmailState): EmailProvider {
  return {
    provider: 'fake',
    async send(msg) {
      const e = state.failNext; state.failNext = undefined;
      if (e) throw e;
      // Idempotency: the same key is delivered once
      const i = state.sent.findIndex((m) => m.idempotencyKey === msg.idempotencyKey);
      if (i < 0) state.sent.push(msg);
      return { providerMessageId: `fe_${msg.idempotencyKey}` };
    },
  };
}
