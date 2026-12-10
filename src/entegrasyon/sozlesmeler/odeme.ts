/**
 * Ödeme sağlayıcısı sözleşmesi (ADR-002 "Ödeme katmanı", ADR-003 envanter #2). Aday: iyzico, sonra PayTR vb.
 *
 * Kurallar:
 *  - Kart verisi platforma HİÇ girmez. Misafir kartını sağlayıcının 3D Secure ödeme sayfasında girer (PCI SAQ A hedefi).
 *    Biz yalnızca sağlayıcının belirteçlerini (ödeme kimliği, kayıtlı kart belirteci) saklarız.
 *  - Para otelin KENDİ üye işyeri hesabına gider; GinaHotel para tutmaz (6493 sayılı Kanun riski, hukuk teyidi açık).
 *    Bu yüzden bağlantı otel bazındadır: her otelin kendi API anahtarları.
 *  - Ödeme sonucu yalnızca sunucuya gelen, imzası doğrulanmış bildirimle (webhook) ya da sağlayıcıdan yeniden okunarak kabul edilir.
 *    Tarayıcının "ödeme tamam" yönlendirmesi tek başına yeterli değildir (mimari İ5).
 *  - Her çağrı tekil anahtar taşır (aynı tahsilat iki kez çekilmez).
 *
 * Tahsilat yolları (konaklayan misafir):
 *  1. Ödeme linki (WhatsApp/SMS/e-posta) — resepsiyonsuz modelin ana yolu
 *  2. Ön provizyon / depozito (online check-in'de), çıkışta harcanan kadar kapama, kalanı serbest
 *  3. Kayıtlı kart (misafir onayıyla) — ikinci sürüm
 *  4. Fiziki POS, nakit, havale — sağlayıcı yok; folyoya elle kayıt
 *  5. OTA tahsil etti — misafirden istenmez; sanal kart (VCC) ilk sürümde POS'tan çekilir
 */
import type { AdapterContext } from '../../moduller/kanal/tipler.js';

export interface PaymentCapabilities {
  hostedCheckout: boolean;       // 3D Secure ödeme sayfası
  paymentLinks: boolean;         // linkle tahsilat
  preAuthorization: boolean;     // provizyon (bloke) + kapama
  partialCapture: boolean;       // provizyonun bir kısmını kapama
  refunds: boolean;
  partialRefunds: boolean;
  storedCards: boolean;          // kayıtlı kart belirteci
  currencies: string[];          // ör. ['TRY'] ya da ['TRY', 'EUR'] — teyit edilecek
  /** Provizyon en fazla kaç gün açık kalabilir (bankaya göre değişir) */
  maxAuthorizationDays?: number;
}

export interface Money { amount: string; currency: string } // ondalık metin; float yok

export interface PaymentRequest {
  /** Bizim tekil referansımız: ör. "folyo:<id>:<sıra>" ya da "rez:<id>:onodeme" */
  reference: string;
  amount: Money;
  mode: 'capture' | 'authorize';
  description: string;
  /** Sağlayıcıya en az veri: ad ve e-posta yalnızca sağlayıcı zorunlu tutuyorsa */
  payer?: { name?: string; email?: string; phone?: string };
  returnUrl: string;
  expiresAt?: Date;
  storeCard?: boolean;           // yalnızca misafirin açık onayıyla
}

export type PaymentStatus = 'pending' | 'authorized' | 'captured' | 'partially_refunded' | 'refunded' | 'failed' | 'expired' | 'voided';

export interface PaymentResult {
  providerPaymentId: string;
  reference: string;
  status: PaymentStatus;
  amount: Money;
  capturedAmount?: Money;
  refundedAmount?: Money;
  /** Kayıtlı kart belirteci ve maskeli gösterim (ör. "•••• 4417"); kart numarası ASLA */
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
  /** 3D Secure ödeme sayfası ya da ödeme linki oluşturur; misafir bu adrese yönlendirilir */
  createCheckout(ctx: AdapterContext, req: PaymentRequest): Promise<{ providerPaymentId: string; url: string; expiresAt?: Date }>;
  /** Sonucu sağlayıcıdan yeniden okur (webhook'tan sonra savunma derinliği) */
  getPayment(ctx: AdapterContext, providerPaymentId: string): Promise<PaymentResult>;
  capture?(ctx: AdapterContext, providerPaymentId: string, amount?: Money): Promise<PaymentResult>;
  voidAuthorization?(ctx: AdapterContext, providerPaymentId: string): Promise<PaymentResult>;
  refund?(ctx: AdapterContext, providerPaymentId: string, amount?: Money): Promise<PaymentResult>;
  chargeStoredCard?(ctx: AdapterContext, cardToken: string, req: Omit<PaymentRequest, 'returnUrl' | 'storeCard'>): Promise<PaymentResult>;
  parseWebhook(ctx: AdapterContext, rawBody: Buffer, headers: Record<string, string>): PaymentEvent[];
}

/**
 * Sağlayıcı olmadan alınan ödemeler folyoya elle işlenir (POS, nakit, havale, OTA tahsilatı).
 * Folyo modülü bu tipleri kullanır; entegrasyon katmanına çağrı yapılmaz.
 */
export type ManualPaymentMethod = 'pos' | 'cash' | 'bank_transfer' | 'ota_collected' | 'ota_virtual_card';
