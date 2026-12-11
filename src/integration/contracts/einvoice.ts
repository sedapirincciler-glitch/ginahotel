/**
 * e-Fatura / e-Arşiv contract (ADR-003 inventory #3).
 *
 * Rules:
 *  - The HOTEL issues the invoice: its own tax number, its own e-invoice integrator account (GİB private integrator).
 *    Connections are per hotel. No invoice is ever issued in GinaHotel's name (same principle as "money goes to the hotel").
 *  - Document type by buyer: e-Fatura if the buyer is an e-invoice taxpayer (looked up via the integrator), otherwise e-Arşiv.
 *    Foreign guest: e-Arşiv with passport number and nationality — rule TO BE CONFIRMED with the accountant.
 *  - Accommodation tax is a separate line; VAT rates per line. Rates and tax base to be confirmed with the accountant (H4).
 *  - Trigger: folio close (or the owner's "invoice" command) → job queue. Idempotency key: `invoice:{folioId}:{seq}`.
 *  - Cancellation and refund: cancellation or return invoice within the legal period; period and method to be confirmed.
 *  - With an external PMS, the external PMS issues the invoice; we do not.
 *  - Candidate integrators are chosen by what the pilot hotels use (question P7).
 */
import type { AdapterContext } from '../../modules/channel/types.js';

export interface EInvoiceCapabilities {
  eInvoice: boolean;             // e-Fatura (to a taxpayer)
  eArchive: boolean;             // e-Arşiv
  taxpayerLookup: boolean;       // is the buyer an e-invoice taxpayer
  cancel: boolean;
  pdf: boolean;                  // PDF / link to send to the guest
}

export interface InvoiceLine {
  description: string;           // "Konaklama 10–13 Temmuz, Deluxe", "Minibar", "Konaklama vergisi" (invoice text, Turkish)
  quantity: string;
  unitPrice: string;             // tax excluded, decimal string
  vatRate: string;               // e.g. "0.10" — to be confirmed
  kind: 'accommodation' | 'extra' | 'accommodation_tax' | 'other';
}

export interface InvoiceRequest {
  reference: string;             // `invoice:{folioId}:{seq}`
  issueDate: string;
  currency: string;
  exchangeRate?: string;         // central bank rate on foreign-currency invoices — to be confirmed
  buyer:
    | { type: 'company'; taxNumber: string; taxOffice: string; title: string; address: string; email?: string }
    | { type: 'person'; nationalId?: string; passportNumber?: string; nationality: string; name: string; address?: string; email?: string };
  lines: InvoiceLine[];
  note?: string;
}

export interface InvoiceResult {
  providerInvoiceId: string;
  documentType: 'e_invoice' | 'e_archive';
  invoiceNumber: string;         // GİB invoice number
  status: 'issued' | 'pending' | 'rejected' | 'cancelled';
  pdfUrl?: string;
  rejectReason?: string;
}

export interface EInvoiceProvider {
  readonly provider: string;
  readonly capabilities: EInvoiceCapabilities;

  testConnection(ctx: AdapterContext): Promise<void>;
  isEInvoiceTaxpayer?(ctx: AdapterContext, taxNumber: string): Promise<boolean>;
  issue(ctx: AdapterContext, req: InvoiceRequest): Promise<InvoiceResult>;
  getStatus(ctx: AdapterContext, providerInvoiceId: string): Promise<InvoiceResult>;
  cancel?(ctx: AdapterContext, providerInvoiceId: string, reason: string): Promise<InvoiceResult>;
}
