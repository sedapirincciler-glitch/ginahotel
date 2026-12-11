/**
 * Payment provider contract (ADR-002 "Payment layer", ADR-003 inventory #2). Candidates: iyzico, later PayTR etc.
 *
 * Rules:
 *  - Card data NEVER enters the platform. The guest enters the card on the provider's 3D Secure page (PCI SAQ A target).
 *    We store only provider tokens (payment id, stored-card token).
 *  - Money goes to the hotel's OWN merchant account; GinaHotel never holds funds (Law 6493 risk, legal confirmation open).
 *    So connections are per hotel: each hotel has its own API keys.
 *  - A payment result is accepted only from a server-side, signature-verified notification (webhook) or by re-reading it from
 *    the provider. The browser's "payment done" redirect alone is never enough (architecture İ5).
 *  - Every call carries an idempotency key (the same charge is never taken twice).
 *
 * Ways to collect from an in-house guest:
 *  1. Payment link (WhatsApp/SMS/email) — the main path of the receptionless model
 *  2. Pre-authorization / deposit (at online check-in), captured for what was spent at check-out, the rest released
 *  3. Stored card (with the guest's consent) — second release
 *  4. Physical POS, cash, bank transfer — no provider; recorded on the folio by hand
 *  5. Collected by the OTA — not asked from the guest; a virtual card (VCC) is charged on the POS in the first release
 */
import type { AdapterContext } from '../../modules/channel/types.js';

export interface PaymentCapabilities {
  hostedCheckout: boolean;       // 3D Secure payment page
  paymentLinks: boolean;
  preAuthorization: boolean;     // authorize (block) + capture
  partialCapture: boolean;
  refunds: boolean;
  partialRefunds: boolean;
  storedCards: boolean;
  currencies: string[];          // e.g. ['TRY'] or ['TRY', 'EUR'] — to be confirmed
  /** How many days an authorization may stay open (depends on the bank) */
  maxAuthorizationDays?: number;
}

export interface Money { amount: string; currency: string } // decimal string; no floats

export interface PaymentRequest {
  /** Our unique reference, e.g. "folio:<id>:<seq>" or "res:<id>:prepayment" */
  reference: string;
  amount: Money;
  mode: 'capture' | 'authorize';
  description: string;
  /** Minimum data to the provider: name and email only if the provider requires them */
  payer?: { name?: string; email?: string; phone?: string };
  returnUrl: string;
  expiresAt?: Date;
  storeCard?: boolean;           // only with the guest's explicit consent
}

export type PaymentStatus = 'pending' | 'authorized' | 'captured' | 'partially_refunded' | 'refunded' | 'failed' | 'expired' | 'voided';

export interface PaymentResult {
  providerPaymentId: string;
  reference: string;
  status: PaymentStatus;
  amount: Money;
  capturedAmount?: Money;
  refundedAmount?: Money;
  /** Stored-card token and masked display (e.g. "•••• 4417"); NEVER the card number */
  cardToken?: string;
  cardDisplay?: string;
  failureReason?: string;
}

export interface PaymentEvent {
  externalEventId: string;
  providerPaymentId: string;
  reference: string;
  type: 'authorized' | 'captured' | 'refunded' | 'failed' | 'expired' | 'voided';
}

export interface PaymentProvider {
  readonly provider: string;
  readonly capabilities: PaymentCapabilities;

  testConnection(ctx: AdapterContext): Promise<void>;
  /** Creates a 3D Secure page or payment link; the guest is sent to this URL */
  createCheckout(ctx: AdapterContext, req: PaymentRequest): Promise<{ providerPaymentId: string; url: string; expiresAt?: Date }>;
  /** Re-reads the result from the provider (defence in depth after the webhook) */
  getPayment(ctx: AdapterContext, providerPaymentId: string): Promise<PaymentResult>;
  capture?(ctx: AdapterContext, providerPaymentId: string, amount?: Money): Promise<PaymentResult>;
  voidAuthorization?(ctx: AdapterContext, providerPaymentId: string): Promise<PaymentResult>;
  refund?(ctx: AdapterContext, providerPaymentId: string, amount?: Money): Promise<PaymentResult>;
  chargeStoredCard?(ctx: AdapterContext, cardToken: string, req: Omit<PaymentRequest, 'returnUrl' | 'storeCard'>): Promise<PaymentResult>;
  parseWebhook(ctx: AdapterContext, rawBody: Buffer, headers: Record<string, string>): PaymentEvent[];
}

/**
 * Payments taken without a provider are recorded on the folio by hand (POS, cash, transfer, OTA collection).
 * The folio module uses these types; no integration call is made.
 */
export type ManualPaymentMethod = 'pos' | 'cash' | 'bank_transfer' | 'ota_collected' | 'ota_virtual_card';
