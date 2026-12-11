/**
 * Sesli asistan (telefon / çağrı merkezi) sözleşmesi — ADR-005, ADR-003 envanter #18. Faz 2.
 *
 * Yapı:
 *   Misafir otelin numarasını arar → otel numarayı yönlendirir → Türkiye'deki BTK lisanslı operatör (SIP hattı)
 *   → sesli AI platformu (konuşmayı metne çevirme, dil modeli, metni sese çevirme, aktarma)
 *   → platform bizim "araç" uç noktalarımızı çağırır (müsaitlik, fiyat, tutma, ödeme linki, aktarma)
 *   → çözemediği çağrıyı otelin belirlediği gerçek bir kişiye aktarır.
 *
 * Telefon operatörüne kod yazmıyoruz: numara ve SIP hattı yapılandırmadır. Bizim konuştuğumuz tek dış sistem
 * sesli AI platformudur; platform değişirse yalnızca bu adaptör değişir.
 *
 * Kurallar (ADR-005 S-01..S-12 ile aynı numaralar):
 *  S-01 Asistan çağrının başında yapay zekâ olduğunu ve (açıksa) kayıt yapıldığını söyler.
 *  S-02 Kart numarası, son kullanma tarihi, CVV telefonda ASLA sorulmaz, söylenirse yazıya geçirilmez (maskeleme).
 *       Ödeme yalnızca link ile: misafir kartını sağlayıcının 3D Secure sayfasında girer.
 *  S-03 Var olan rezervasyonla ilgili bilgi vermeden önce kimlik doğrulama: rezervasyon no + arayan numara ya da soyadı.
 *  S-04 Yazma işlemleri (tutma, ödeme linki, mesaj) tekil anahtarla yapılır: `ses:<callId>:<toolCallId>`.
 *  S-05 Tutma, self rezervasyondaki tutmayla aynıdır: müsaitliği düşürür ve kanallara gönderilir; süre dolunca düşer.
 *  S-08 İnsana aktarma koşulları ve aktarma başarısızsa geri arama görevi: ADR-005 §4.
 *  S-10 Ses kaydı varsayılan KAPALI; saklanan şey çağrı özeti ve sonucudur. Döküm saklama süresi hukukçu ile.
 */
import type { AdapterContext } from '../../moduller/kanal/tipler.js';

export interface VoiceCapabilities {
  inbound: boolean;
  outbound: boolean;             // ilk sürümde kullanılmaz (ADR-005 §7)
  coldTransfer: boolean;         // çağrıyı numaraya devret
  warmTransfer: boolean;         // önce görevliye özet ver, sonra bağla
  sipTrunk: boolean;             // kendi operatörümüzün numarasını getirebilme (BYOC)
  customLlm: boolean;            // dil modeli olarak Claude API'yi bağlayabilme
  toolWebhooks: boolean;         // konuşma sırasında bizim uç noktalarımızı çağırma
  recordingOptional: boolean;    // kayıt kapatılabiliyor mu
  languages: string[];           // ör. ['tr', 'en', 'de', 'ru'] — Türkçe kalite test edilecek
  dataRegion: string;            // KVKK yurt dışı aktarım envanteri için
}

/** Otel bazında asistan ayarı. Metinler otelden gelir; asistan uydurmaz, bilmediğini aktarır. */
export interface VoiceAgentConfig {
  hotelId: string;
  greeting: string;              // S-01 duyurusunu içerir
  languages: string[];
  /** Otelin bilgi bankası: adres, giriş-çıkış saatleri, kahvaltı, otopark, evcil hayvan, iptal politikası … */
  knowledge: { topic: string; answer: string }[];
  transferTargets: TransferTarget[];
  /** Telefonla tutmanın süresi (dakika). Self rezervasyon 15 dk; telefonda varsayılan 30 — analist teyidi */
  holdMinutes: number;
  recording: boolean;            // S-10, varsayılan false
  toolEndpoint: string;          // https://<api>/v1/voice/tools/<connectionId> (imzalı)
}

export interface TransferTarget {
  name: string;                  // "Resepsiyon", "Nöbetçi", "GinaHotel merkez"
  phone: string;                 // E.164
  /** Haftanın günü (1=Pzt) ve saat aralığı, otelin saat diliminde */
  hours: { days: number[]; from: string; to: string }[];
  /** Çalmazsa kaç saniye sonra sıradakine geçilir */
  ringSeconds: number;
}

/** Asistanın çağırabileceği araçlar. Adlar API sözleşmesidir (İngilizce), değişmez. */
export type VoiceToolName =
  | 'hotel_info'            // bilgi bankasından cevap
  | 'check_availability'    // tarih, kişi, oda tipi → müsait mi
  | 'quote_price'           // fiyat planı, toplam, iptal koşulu
  | 'hold_booking'          // S-05: tutma oluştur (ad, telefon, e-posta isteğe bağlı)
  | 'send_payment_link'     // tutma için ödeme sayfası linki: whatsapp | sms | email
  | 'get_payment_status'    // misafir hattayken ödeme geldi mi
  | 'find_booking'          // S-03 doğrulamasıyla var olan rezervasyon
  | 'take_message'          // geri arama / not görevi
  | 'transfer_to_human';    // §4 koşulları; özetle aktar

export interface VoiceToolCall {
  callId: string;
  toolCallId: string;
  tool: VoiceToolName;
  args: Record<string, unknown>;
  callerNumber?: string;         // E.164; yalnızca doğrulama ve mesaj için
}

export interface VoiceToolResult {
  ok: boolean;
  /** Asistanın misafire söyleyeceği kısa, doğrulanmış bilgi */
  say?: string;
  data?: Record<string, unknown>;
  /** Araç başarısızsa asistan insana aktarmaya geçer (§4 K-7) */
  errorClass?: 'not_found' | 'not_available' | 'verification_failed' | 'temporary' | 'not_supported';
}

export type CallOutcome = 'resolved_by_ai' | 'booking_held' | 'paid' | 'transferred' | 'transfer_failed_callback' | 'abandoned';

export interface VoiceCallEvent {
  externalEventId: string;       // tekil; gelen kutusuna bu anahtarla yazılır
  callId: string;
  type: 'started' | 'transferred' | 'transfer_failed' | 'ended';
  at: Date;
  /** ended olayında: platformun özeti ve süre; döküm ancak saklama kuralı izin veriyorsa */
  summary?: string;
  durationSeconds?: number;
  transferredTo?: string;
}

export interface VoiceAgentProvider {
  readonly provider: string;
  readonly capabilities: VoiceCapabilities;

  testConnection(ctx: AdapterContext): Promise<void>;
  /** Otelin asistanını oluşturur ya da günceller (bilgi bankası, aktarma listesi, araç uç noktası) */
  upsertAgent(ctx: AdapterContext, config: VoiceAgentConfig): Promise<{ agentId: string }>;
  /** Telefon numarasını (SIP hattı) asistana bağlar */
  assignNumber(ctx: AdapterContext, agentId: string, phoneNumber: string): Promise<void>;
  /** Platformdan gelen araç çağrısı ve olay bildiriminin imzasını doğrular ve kanonik modele çevirir */
  parseToolCall(ctx: AdapterContext, headers: Record<string, string>, rawBody: Buffer): VoiceToolCall;
  parseEvent(ctx: AdapterContext, headers: Record<string, string>, rawBody: Buffer): VoiceCallEvent;
  /** Mutabakat: kaçan olay bildirimi için çağrı durumunu platformdan yeniden okur */
  getCall(ctx: AdapterContext, callId: string): Promise<VoiceCallEvent>;
}
