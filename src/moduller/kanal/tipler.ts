/**
 * Kanal yöneticisi ortak sözleşmesi (ADR-002). Entegrasyon tipleri İngilizce; OpenTravel kavramlarıyla hizalı:
 *   AriUpdate    ≈ OTA_HotelAvailNotif / OTA_HotelRateAmountNotif
 *   BookingEvent ≈ OTA_HotelResNotif
 * Çekirdek hiçbir sağlayıcıyı tanımaz; yalnızca bu dosyadaki tipleri bilir.
 */

export type ErrorKind = 'transient' | 'rate_limited' | 'auth' | 'permanent' | 'not_supported';
export class AdapterError extends Error {
  constructor(public kind: ErrorKind, message: string, public retryAfterSec?: number) { super(message); }
}

export type Restriction = 'minStay' | 'maxStay' | 'closedToArrival' | 'closedToDeparture' | 'stopSell';

export interface Capabilities {
  availability: boolean;
  rates: boolean;
  /** Kişi sayısına göre fiyat */
  occupancyPricing: boolean;
  restrictions: Restriction[];
  bookingWebhook: boolean;
  bookingPull: boolean;
  /** Rezervasyonun alındığını kanal yöneticisine bildirme */
  bookingAck: boolean;
  /** Tek güncellemede en fazla gün aralığı */
  maxDaysPerUpdate: number;
  /** Tek çağrıda en fazla güncelleme */
  maxUpdatesPerCall: number;
  /** Kanal fiyatları vergi dahil mi bekliyor */
  ratesTaxIncluded: boolean;
}

export interface AdapterContext {
  connectionId: string;
  hotelId: string;
  settings: Record<string, unknown>;
  /** Çözülmüş kimlik bilgileri (API anahtarı vb.); loglanmaz */
  credentials?: Record<string, string>;
  idempotencyKey: string;
}

/** Bir aralık için müsaitlik / fiyat / kısıt. Alan yoksa o şey gönderilmez. */
export interface AriUpdate {
  remoteRoomTypeId: string;
  /** Yalnızca fiyat ve kısıtlarda */
  remoteRatePlanId?: string;
  dateFrom: string; // YYYY-MM-DD, dahil
  dateTo: string;   // YYYY-MM-DD, dahil
  availability?: number;
  /** Ondalık metin; float kullanılmaz */
  rate?: string;
  currency?: string;
  minStay?: number | null;
  maxStay?: number | null;
  closedToArrival?: boolean;
  closedToDeparture?: boolean;
  stopSell?: boolean;
}

export interface BookingRoom {
  remoteRoomTypeId: string;
  remoteRatePlanId?: string;
  adults: number;
  children: number;
  /** Gece bazlı tutar varsa (kaynak_gecelik); yoksa toplam eşit bölünür */
  nightly?: Array<{ date: string; amount: string }>;
  amount?: string;
}

export interface BookingEvent {
  externalId: string;
  /** Artan revizyon numarası; yoksa olay zamanı (ms) kullanılır */
  revision: number;
  status: 'new' | 'modified' | 'cancelled';
  /** 'booking.com', 'expedia', 'airbnb', 'direct', ... */
  channel: string;
  arrival: string;
  departure: string;
  currency: string;
  total: string;
  taxIncluded?: boolean;
  commission?: string;
  bookedAt?: string;
  cancelledAt?: string;
  rooms: BookingRoom[];
  guest?: { name?: string; email?: string; phone?: string };
  /** Kart verisi kabul edilmez. Yalnızca kim tahsil ediyor ve ödeme sağlayıcısı belirteci. */
  payment?: { collectedBy: 'ota' | 'hotel'; token?: string };
}

export interface VerifiedEvent {
  externalEventId: string;
  booking: BookingEvent;
}

export interface RemoteItem { id: string; name: string; roomTypeId?: string }

export interface ChannelManagerAdapter {
  readonly provider: string;
  readonly capabilities: Capabilities;

  testConnection(ctx: AdapterContext): Promise<void>;
  /** Eşleştirme ekranı için kanal yöneticisindeki oda tipleri ve fiyat planları */
  listRemote(ctx: AdapterContext): Promise<{ roomTypes: RemoteItem[]; ratePlans: RemoteItem[] }>;
  pushAri(ctx: AdapterContext, updates: AriUpdate[]): Promise<void>;
  /** Ham gövde üzerinden imza doğrular; geçersizse AdapterError('permanent') */
  parseWebhook?(ctx: AdapterContext, rawBody: Buffer, headers: Record<string, string>): VerifiedEvent[];
  pullBookings?(ctx: AdapterContext, cursor?: string): Promise<{ events: VerifiedEvent[]; nextCursor?: string }>;
  acknowledge?(ctx: AdapterContext, externalEventIds: string[]): Promise<void>;
}
