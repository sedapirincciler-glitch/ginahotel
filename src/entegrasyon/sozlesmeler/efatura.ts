/**
 * e-Fatura / e-Arşiv sözleşmesi (ADR-003 envanter #3).
 *
 * Kurallar:
 *  - Faturayı OTEL keser: kendi VKN'si, kendi özel entegratör hesabı (GİB özel entegratörü). Bağlantı otel bazındadır.
 *    GinaHotel adına fatura kesilmez (ödemedeki "para otelin hesabına" ilkesiyle aynı).
 *  - Belge türü alıcıya göre: alıcı e-Fatura mükellefi ise e-Fatura (mükellefiyet entegratörden sorgulanır), değilse e-Arşiv.
 *    Yabancı misafir: e-Arşiv; pasaport no ve uyruk alanları — kural mali müşavirle TEYİT EDİLECEK.
 *  - Konaklama vergisi ayrı satır; KDV oranları kalem bazında. Oranlar ve matrah formülü mali müşavirle teyit edilecek (H4).
 *  - Tetik: folyo kapanışı (ya da sahibin "faturala" komutu) → iş kuyruğu. Tekil anahtar: `fatura:{folyoId}:{sira}`.
 *  - İptal ve iade: yasal süre içinde iptal ya da iade faturası; süre ve yöntem teyit edilecek.
 *  - Dış PMS modunda faturayı dış PMS keser; biz kesmeyiz.
 *  - Aday entegratörler pilot otellerin kullandıklarına göre seçilir (soru P7).
 */
import type { AdapterContext } from '../../moduller/kanal/tipler.js';

export interface EInvoiceCapabilities {
  eInvoice: boolean;             // e-Fatura (mükellefe)
  eArchive: boolean;             // e-Arşiv
  taxpayerLookup: boolean;       // alıcı e-Fatura mükellefi mi sorgusu
  cancel: boolean;
  pdf: boolean;                  // misafire gönderilecek PDF / bağlantı
}

export interface InvoiceLine {
  description: string;           // "Konaklama 10–13 Temmuz, Deluxe", "Minibar", "Konaklama vergisi"
  quantity: string;
  unitPrice: string;             // vergi hariç, ondalık metin
  vatRate: string;               // ör. "0.10" — teyit edilecek
  kind: 'accommodation' | 'extra' | 'accommodation_tax' | 'other';
}

export interface InvoiceRequest {
  reference: string;             // `fatura:{folyoId}:{sira}`
  issueDate: string;
  currency: string;
  exchangeRate?: string;         // döviz faturada TCMB kuru — teyit edilecek
  buyer:
    | { type: 'company'; taxNumber: string; taxOffice: string; title: string; address: string; email?: string }
    | { type: 'person'; nationalId?: string; passportNumber?: string; nationality: string; name: string; address?: string; email?: string };
  lines: InvoiceLine[];
  note?: string;
}

export interface InvoiceResult {
  providerInvoiceId: string;
  documentType: 'e_fatura' | 'e_arsiv';
  invoiceNumber: string;         // GİB fatura numarası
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
