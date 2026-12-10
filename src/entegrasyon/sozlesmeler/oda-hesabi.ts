/**
 * "Odaya yolla" — restoran/bar POS'u ve yazar kasalardan oda hesabına (folyoya) harcama yazma. FAZ 2 (öneri).
 *
 * Yaklaşım: her POS markasına adaptör yazmak yerine KENDİ AÇIK API'MİZDE uç nokta açarız; POS firması bize bağlanır.
 *   GET  /v1/posting/rooms/{roomNo}/guests   → odada konaklayan misafir(ler), kredi limiti / izin durumu
 *   POST /v1/posting/charges                 → harcamayı folyoya yaz (tekil POS fiş referansıyla)
 *   POST /v1/posting/charges/{id}/void       → iptal
 * Gerekirse yaygın PMS arayüz protokolleri (ör. FIAS benzeri) için ayrı bir köprü değerlendirilir — TEYİT EDİLECEK.
 *
 * Kurallar:
 *  - Yalnızca konaklayan (check-in yapmış, çıkmamış) misafirin odasına yazılır; misafir oda hesabına yazmaya izin vermiş olmalı.
 *  - Tekil anahtar: `pos:{baglantiId}:{posFisNo}` — aynı fiş iki kez yazılmaz.
 *  - POS'a misafirin yalnızca adının baş harfleri / soyadı döner (doğrulama için); iletişim ve kimlik bilgisi dönmez.
 *  - Yazar kasadan bilgi fişi mi çıkacağı ve harcamanın otel faturasına nasıl gireceği mali müşavirle TEYİT EDİLECEK (H5).
 *  - Dış PMS modunda bu uç nokta kapalı; POS dış PMS'e bağlanır.
 */
export interface RoomGuestLookup {
  roomNo: string;
  guests: Array<{ guestRef: string; displayName: string; checkOut: string; postingAllowed: boolean; creditLimit?: string }>;
}

export interface PostChargeRequest {
  posReference: string;          // POS fiş numarası (tekil)
  outlet: string;                // "Restoran", "Bar", "Spa"
  roomNo: string;
  guestRef: string;
  items: Array<{ description: string; quantity: string; unitPrice: string; vatRate: string }>;
  total: string;
  currency: string;
  postedAt: string;
  cashierRef?: string;
}

export interface PostChargeResult {
  chargeId: string;
  status: 'posted' | 'rejected';
  rejectReason?: 'guest_not_in_house' | 'posting_not_allowed' | 'credit_limit' | 'duplicate';
}
