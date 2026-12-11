/**
 * Fake payment provider for tests and demos (contract: src/integration/contracts/payment.ts).
 * Behaves like a real provider: hosted checkout URL, signed webhooks, results re-readable with getPayment.
 * `complete()` plays the guest paying on the provider's page. Real adapters (iyzico) must pass the same tests.
 */
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { IntegrationError } from '../errors.js';
import type { Money, PaymentEvent, PaymentProvider, PaymentRequest, PaymentResult, PaymentStatus } from '../contracts/payment.js';

export interface FakePaymentState {
  payments: Map<string, PaymentResult & { request: PaymentRequest }>;
  /** Idempotency: the same reference returns the same checkout */
  byReference: Map<string, string>;
  failNext?: IntegrationError;
}

export const FAKE_PAYMENT_SECRET = 'fake-payment-webhook-secret';

export function newFakePaymentState(): FakePaymentState {
  return { payments: new Map(), byReference: new Map() };
}

export function fakePaymentProvider(state: FakePaymentState): PaymentProvider {
  const maybeFail = () => { const e = state.failNext; state.failNext = undefined; if (e) throw e; };
  return {
    provider: 'fake',
    capabilities: {
      hostedCheckout: true, paymentLinks: true, preAuthorization: true, partialCapture: true,
      refunds: true, partialRefunds: true, storedCards: false, currencies: ['TRY', 'EUR'],
    },
    async testConnection() { maybeFail(); },
    async createCheckout(_ctx, req) {
      maybeFail();
      const existing = state.byReference.get(req.reference);
      const id = existing ?? `fp_${randomUUID()}`;
      if (!existing) {
        state.byReference.set(req.reference, id);
        state.payments.set(id, { providerPaymentId: id, reference: req.reference, status: 'pending', amount: req.amount, request: req });
      }
      return { providerPaymentId: id, url: `https://pay.fake.test/checkout/${id}`, expiresAt: req.expiresAt };
    },
    async getPayment(_ctx, id) {
      maybeFail();
      const p = state.payments.get(id);
      if (!p) throw new IntegrationError('permanent', 'unknown payment');
      const { request: _r, ...result } = p;
      return structuredClone(result);
    },
    async refund(_ctx, id, amount) {
      maybeFail();
      const p = state.payments.get(id);
      if (!p || p.status !== 'captured') throw new IntegrationError('permanent', 'nothing to refund');
      p.status = 'refunded';
      p.refundedAmount = amount ?? p.capturedAmount ?? p.amount;
      const { request: _r, ...result } = p;
      return structuredClone(result);
    },
    parseWebhook(_ctx, rawBody, headers): PaymentEvent[] {
      const expected = createHmac('sha256', FAKE_PAYMENT_SECRET).update(rawBody).digest();
      const given = Buffer.from(headers['x-signature'] ?? '', 'hex');
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new IntegrationError('permanent', 'invalid signature');
      return JSON.parse(rawBody.toString('utf8')).events;
    },
  };
}

/** Plays the guest on the provider's page: sets the result and returns the signed webhook the provider would send */
export function completeFakePayment(state: FakePaymentState, providerPaymentId: string, status: Extract<PaymentStatus, 'captured' | 'authorized' | 'failed'>, amount?: Money) {
  const p = state.payments.get(providerPaymentId);
  if (!p) throw new Error('unknown payment');
  p.status = status;
  if (status === 'captured') p.capturedAmount = amount ?? p.amount;
  return fakePaymentWebhook([{ externalEventId: `ev_${randomUUID()}`, providerPaymentId, reference: p.reference, type: status }]);
}

export function fakePaymentWebhook(events: PaymentEvent[]) {
  const body = Buffer.from(JSON.stringify({ events }));
  return { body, headers: { 'x-signature': createHmac('sha256', FAKE_PAYMENT_SECRET).update(body).digest('hex') } };
}
