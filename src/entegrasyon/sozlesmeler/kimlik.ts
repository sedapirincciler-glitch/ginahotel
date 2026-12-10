/**
 * Kimlik okuma ve doğrulama sözleşmeleri (ADR-003; Sistem_Mimarisi.md §6.3).
 *
 * 1) IdentityVerifier — self check-in: misafir telefonundan belge fotoğrafı + selfie + canlılık (aday Sumsub; yedek Regula, Türkiye'de).
 *    Biyometri özel nitelikli veri: açık rıza olmadan oturum açılmaz; görüntü bizden geçmez, sağlayıcıda sildirilir.
 *    Sonuç yalnızca imzalı webhook ile kabul edilir.
 *
 * 2) DocumentScanner — resepsiyon kimlik/pasaport tarayıcısı (masaüstü cihaz). Belgeden ad, soyad, belge no, uyruk,
 *    doğum tarihi okunur ve misafir kaydına / KBS'ye aktarılır. Görüntü saklanmaz.
 *    Not: panel tarayıcıda (web) çalıştığı için USB cihaza doğrudan erişemez. Seçenekler (TEYİT EDİLECEK, cihaz seçimine bağlı):
 *      a) cihaz üreticisinin yerel servisi / küçük bir masaüstü köprü uygulaması (localhost üzerinden),
 *      b) ağ ya da bulut API'si olan tarayıcı,
 *      c) cihaz yerine telefon/tablet kamerasıyla MRZ okuma (Regula/Sumsub web SDK).
 */
import type { AdapterContext } from '../../moduller/kanal/tipler.js';

export interface DocumentData {
  documentType: 'tc_kimlik' | 'pasaport' | 'diger';
  givenName: string;
  familyName: string;
  documentNumber: string;       // şifreli saklanır, loglanmaz
  nationality: string;          // ISO 3166-1 alpha-3
  birthDate: string;
  expiryDate?: string;
  mrzValid?: boolean;           // MRZ sağlama toplamı tuttu mu
  chipVerified?: boolean;       // NFC çip okunduysa
}

export interface IdentityVerifier {
  readonly provider: string;    // 'sumsub' | 'regula'
  testConnection(ctx: AdapterContext): Promise<void>;
  /** Misafire kısa ömürlü SDK belirteci; sağlayıcıya ad/soyad gönderilmez, yalnızca opak referans */
  startSession(ctx: AdapterContext, i: { guestRef: string; locale: string; documentTypes: DocumentData['documentType'][] }):
    Promise<{ sessionRef: string; clientToken: string; expiresAt: Date }>;
  fetchResult(ctx: AdapterContext, sessionRef: string): Promise<{
    decision: 'approved' | 'rejected' | 'needs_review';
    checks: { liveness: 'pass' | 'fail' | 'unknown'; faceMatch: 'high' | 'low' | 'unknown'; documentAuthentic: 'pass' | 'fail' | 'unknown' };
    document?: DocumentData;
    rejectReasons: string[];
  }>;
  deleteMedia(ctx: AdapterContext, sessionRef: string): Promise<{ deletedAt: Date }>;
  parseWebhook(ctx: AdapterContext, rawBody: Buffer, headers: Record<string, string>): Array<{ externalEventId: string; sessionRef: string; type: 'review_completed' | 'session_expired' }>;
}

export interface DocumentScanner {
  readonly provider: string;    // cihaz üreticisi / köprü
  readonly connection: 'local_bridge' | 'network' | 'cloud' | 'camera_sdk';
  testConnection(ctx: AdapterContext): Promise<void>;
  /** Resepsiyonda "Belgeyi tara": cihazdan okunan alanlar döner; görüntü döndürülmez */
  scan(ctx: AdapterContext, i: { stationId: string }): Promise<DocumentData>;
}
