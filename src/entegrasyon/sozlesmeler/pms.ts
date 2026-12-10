/**
 * Dış PMS sözleşmesi (ADR-003): GinaHotel PMS'ini kullanmayan ama diğer modülleri (bütçe, P&L, KPI, gelir yönetimi,
 * self check-in, misafir mesajları) kullanan oteller için.
 *
 * Kurallar:
 *  - Otelin `rezervasyon_kaynagi = 'dis_pms'`. Rezervasyonlar bizde AYNA olarak durur (kaynak 'dis_pms'), salt okunurdur.
 *  - Ayna, kanal katmanıyla aynı yazım kapısını kullanır (rezervasyonYaz): tekil, revizyon sıralı, geceye bölünmüş gelir.
 *  - Kanal yöneticisine müsaitlik/fiyat biz göndermeyiz; dağıtım dış PMS'in işidir.
 *  - Yazma yetenekleri (rezervasyon oluşturma, folyoya kalem, oda durumu) PMS'e göre değişir; desteklemeyende özellik kapalıdır.
 *  - HotelRunner adaptörü yazılmaz (kayıt defteri ve veritabanı reddeder).
 */
import type { AdapterContext, BookingEvent, RemoteItem, VerifiedEvent } from '../../moduller/kanal/tipler.js';

export interface PmsCapabilities {
  reservationsRead: boolean;
  /** Değişiklikleri anında bildiriyor mu; yoksa düzenli sorgu */
  webhooks: boolean;
  /** Geçmiş yıl rezervasyonları (geçen yıl kıyası, pace) */
  history: boolean;
  /** Oda envanteri ve kapalı/bakım odaları (KPI paydası) */
  roomsRead: boolean;
  /** Kendi rezervasyon motorumuzdan gelen rezervasyonu dış PMS'e yazmak */
  reservationsWrite: boolean;
  /** Check-in ekstralarını, ödemeleri folyoya işlemek */
  folioPost: boolean;
  /** Housekeeping: oda durumu oku/yaz */
  roomStatusRead: boolean;
  roomStatusWrite: boolean;
  /** Fiyat yazma (Faz 2 gelir yönetimi önerisi, sahip onayıyla) */
  ratesWrite: boolean;
}

export interface PmsRoom { remoteId: string; number: string; remoteRoomTypeId: string; active: boolean }
export interface PmsClosure { remoteRoomId: string; from: string; to: string; reason?: string }

export interface PmsAdapter {
  readonly provider: string;
  readonly capabilities: PmsCapabilities;

  testConnection(ctx: AdapterContext): Promise<void>;
  listRoomTypes(ctx: AdapterContext): Promise<RemoteItem[]>;
  listRooms?(ctx: AdapterContext): Promise<{ rooms: PmsRoom[]; closures: PmsClosure[] }>;

  /** Artımlı: değişen rezervasyonlar (BookingEvent kanal katmanıyla aynı kanonik model) */
  pullReservations(ctx: AdapterContext, cursor?: string): Promise<{ events: VerifiedEvent[]; nextCursor?: string }>;
  /** Geçmiş içe aktarma: konaklama tarih aralığıyla */
  pullHistory?(ctx: AdapterContext, from: string, to: string, cursor?: string): Promise<{ events: VerifiedEvent[]; nextCursor?: string }>;
  parseWebhook?(ctx: AdapterContext, rawBody: Buffer, headers: Record<string, string>): VerifiedEvent[];

  createReservation?(ctx: AdapterContext, booking: BookingEvent): Promise<{ remoteId: string }>;
  postFolioItem?(ctx: AdapterContext, item: { remoteReservationId: string; description: string; amount: string; currency: string; kind: 'charge' | 'payment' }): Promise<void>;
  setRoomStatus?(ctx: AdapterContext, remoteRoomId: string, status: 'dirty' | 'clean' | 'inspected'): Promise<void>;
}
