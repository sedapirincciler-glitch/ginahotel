/**
 * Yasal bildirim sözleşmeleri (ADR-003 envanter #4 KBS, #5 TGA). Kaynak: Sistem_Mimarisi.md §6.6, §5.8.
 *
 * KBS (Kimlik Bildirim Sistemi) — misafir giriş ve çıkış bildirimi, Emniyet / Jandarma'ya entegratör üzerinden.
 *  - Tetik: resepsiyonda check-in, ya da self check-in'de ilk kapı açılışı (24 Kasım kararı). Çıkışta çıkış bildirimi.
 *  - Her misafir AYRI bildirilir ve ayrı iştir; birinin hatası diğerini engellemez.
 *  - Tekil anahtar: `kbs:giris:{misafirId}` / `kbs:cikis:{misafirId}` (çift bildirim olmaz).
 *  - Yeniden deneme tükenirse acil uyarı (panel + WhatsApp); otelci elle bildirip "elle bildirildi" işaretler.
 *  - Dış PMS modunda: dış PMS KBS bildirimi yapıyorsa biz yapmayız (çift bildirim olmasın) — otel ayarı.
 *  - Bildirim süresi ve sorumlu taraf hukukçuya sorulacak (mimari C2). Zorunlu alanlar entegratörle teyit edilecek.
 *
 * TGA (Türkiye Turizm Tanıtım ve Geliştirme Ajansı) günlük konaklama istatistiği — 16 Haziran 2026'dan beri zorunlu.
 *  - Tetik: gece batch'i, önceki günün kapanışından sonra. Tekil anahtar: `tga:{otelId}:{gün}`.
 *  - Yalnızca toplu sayılar gider; kişisel veri gitmez.
 *  - Yazılım platformu üzerinden gönderim yolu ve alan listesi TEYİT EDİLECEK (mimari Ek A3). Alanlar aşağıda [YER TUTUCU].
 *  - Dış PMS modunda TGA'yı dış PMS gönderir; biz göndermeyiz.
 */
import type { AdapterContext } from '../../moduller/kanal/tipler.js';

// ---------------------------------------------------------------- KBS

export interface KbsCapabilities {
  checkIn: boolean;
  checkOut: boolean;
  /** Anında kabul/ret mi, yoksa durum sorgusu mu */
  asyncStatus: boolean;
  /** Emniyet (polis) bölgesi, Jandarma bölgesi */
  regions: Array<'emniyet' | 'jandarma'>;
  /** Mükerrer bildirimi sağlayıcı kendisi engelliyor mu */
  idempotent: boolean;
}

/** Alan listesi entegratörle TEYİT EDİLECEK; asgari kayıt: ad, soyad, kimlik no, giriş-çıkış (mimari §6.6). */
export interface KbsGuest {
  givenName: string;
  familyName: string;
  documentType: 'tc_kimlik' | 'pasaport';
  documentNumber: string;      // şifreli saklanır; loglanmaz
  nationality: string;         // ISO 3166-1 alpha-3
  birthDate?: string;          // [YER TUTUCU] zorunlu mu?
}

export interface KbsReporter {
  readonly provider: string;   // 'bulutkbs' | 'kimlikbildirim' | ...
  readonly capabilities: KbsCapabilities;

  testConnection(ctx: AdapterContext): Promise<void>;
  reportCheckIn(ctx: AdapterContext, p: { guest: KbsGuest; checkInAt: Date; roomNo: string; expectedCheckOut: string }):
    Promise<{ submissionRef: string; status: 'accepted' | 'pending' }>;
  reportCheckOut(ctx: AdapterContext, p: { submissionRef?: string; guest: KbsGuest; checkOutAt: Date }):
    Promise<{ status: 'accepted' | 'pending' }>;
  getStatus?(ctx: AdapterContext, submissionRef: string): Promise<{ status: 'accepted' | 'pending' | 'rejected'; reason?: string }>;
}

// ---------------------------------------------------------------- TGA

export interface TgaCapabilities {
  dailyReport: boolean;
  /** Geçmiş bir gün için düzeltme gönderilebiliyor mu */
  corrections: boolean;
}

/** Günlük konaklama istatistiği. Alanlar TGA ile TEYİT EDİLECEK; yalnızca toplu sayılar, kişisel veri yok. */
export interface TgaDailyReport {
  date: string;                          // YYYY-MM-DD
  roomsAvailable: number;                // satışa açık oda
  roomsSold: number;                     // dolu oda
  arrivals: number;                      // giriş yapan misafir
  departures: number;                    // çıkış yapan misafir
  guestNights: number;                   // misafir gecesi
  byNationality: Array<{ nationality: string; guests: number; nights: number }>;   // [YER TUTUCU] istenen kırılım
  facilityRef?: string;                  // [YER TUTUCU] tesis/belge numarası
}

export interface TgaReporter {
  readonly provider: string;
  readonly capabilities: TgaCapabilities;

  testConnection(ctx: AdapterContext): Promise<void>;
  submitDailyReport(ctx: AdapterContext, report: TgaDailyReport): Promise<{ submissionRef: string; status: 'accepted' | 'pending' }>;
  submitCorrection?(ctx: AdapterContext, report: TgaDailyReport): Promise<{ submissionRef: string; status: 'accepted' | 'pending' }>;
}
