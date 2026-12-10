# ADR-002 · Kanal yöneticileriyle ortak entegrasyon katmanı

| | |
|---|---|
| Durum | Kabul edildi (taslak v1), 10 Aralık 2026 |
| Bağlam | Light PMS kararı (27 Kasım): PMS'i kendimiz yazıyoruz. OTA dağıtımı kanal yöneticisi üzerinden yapılır. Her otel farklı bir kanal yöneticisi kullanabilir. |
| İlgili | Sistem_Mimarisi.md §1.2 İ3 (adaptör katmanı), İ6 (idempotent dış çağrılar), §5.5 (webhook gelen kutusu), §6.7 (ReservationSource) |

## Karar

Tüm kanal yöneticileri **tek bir arayüzün** (`ChannelManagerAdapter`) arkasında durur. PMS çekirdeği hiçbir sağlayıcıyı tanımaz; yalnızca ortak (kanonik) modeli bilir. Yeni bir kanal yöneticisi = yeni bir adaptör dosyası + eşleştirme ekranı; çekirdekte değişiklik yok.

```
            ┌──────────── GinaHotel PMS (envanter ve fiyatın sahibi) ─────────────┐
            │ oda tipi · fiyat planı · rezervasyon defteri · gece geliri          │
            │        │ müsaitlik değişti                    ▲ rezervasyon yaz      │
            │        ▼                                      │                      │
            │  ARI giden kutusu (birleştirir)      rezervasyon alım motoru         │
            │        │                              (tekil, sürüm sıralı)          │
            └────────┼──────────────────────────────────────┼──────────────────────┘
                     │ pushAri()                 parseWebhook() / pullBookings()
            ┌────────▼──────────────────────────────────────┴──────────────────────┐
            │  ChannelManagerAdapter  (Channex | SiteMinder | ... | sahte/test)     │
            └──────────────────────────────────────────────────────────────────────┘
```

### Yön ve gerçeğin sahibi

| Veri | Yön | Gerçeğin sahibi |
|---|---|---|
| Müsaitlik (oda tipi × gün) | PMS → kanal yöneticisi | **PMS** (rezervasyonlardan hesaplanır, elle girilmez) |
| Fiyat (fiyat planı × gün × kişi sayısı) | PMS → kanal yöneticisi | **PMS** (Faz 2'de gelir yönetimi önerisi + sahip onayı) |
| Kısıtlar (MinLOS, MaxLOS, CTA, CTD, satış kapalı) | PMS → kanal yöneticisi | **PMS** |
| OTA rezervasyonları (yeni, değişiklik, iptal) | Kanal yöneticisi → PMS | **Kanal** (OTA'da satıldıysa satılmıştır) |

### Ortak model

OpenTravel (OTA) standardının kavramlarıyla hizalı, çünkü sağlayıcıların çoğu ya bu standardı ya da ona çok yakın JSON API'leri kullanır: `OTA_HotelAvailNotif` → `AriUpdate`, `OTA_HotelResNotif` → `BookingEvent`. Entegrasyon tipleri İngilizce (dış sözleşme); veritabanı ve iç modüller Türkçe.

### Yetenekler (capabilities)

Sağlayıcılar aynı şeyi yapamaz. Adaptör ne yapabildiğini bildirir; çekirdek ona göre davranır:
`availability`, `rates`, `occupancyPricing`, `restrictions[]`, `bookingWebhook`, `bookingPull`, `bookingAck`, `maxDaysPerUpdate`, `maxUpdatesPerCall`, `ratesTaxIncluded`. Ör. webhook yoksa çekirdek düzenli sorgu yapar; MinLOS desteklenmiyorsa o kısıt gönderilmez ve otelciye uyarı çıkar.

### Kurallar

1. **Hiçbir rezervasyon kaybolmaz.** Gelen her olay önce `kanal_gelen_kutusu`na ham hâliyle yazılır (sağlayıcı + dış olay kimliği tekil), sonra işlenir. Eşleşmeyen oda tipi ya da fiyat planı gelirse rezervasyon reddedilmez; "eşleşmemiş" olarak kaydedilir ve otelciye uyarı çıkar.
2. **Tekil ve sürüm sıralı.** Rezervasyon `(bağlantı, dış kimlik)` ile tekildir. Kanal yöneticisinin sürüm/revizyon numarası daha eski olan olay yok sayılır. Aynı olay iki kez gelirse sonuç değişmez.
3. **Değişiklik = yeniden üretim.** Değişen rezervasyonun odaları ve gece gelirleri silinip yeniden yazılır (mimari §4.4 ile aynı ilke).
4. **Her rezervasyon değişikliği tüm kanallara müsaitlik gönderir.** Booking'den gelen bir rezervasyon, Expedia'daki müsaitliği de düşürmelidir. Etkilenen günler "kirli" işaretlenir; ARI giden kutusu otelin **bütün** bağlantıları için güncellenir.
5. **Giden kutusu birleştirir.** Aynı oda tipi, fiyat planı ve gün için bekleyen birden fazla güncelleme varsa yalnızca en sonuncusu gönderilir. Gönderici ardışık ve aynı değerli günleri tek aralıkta birleştirir, sağlayıcının çağrı başına sınırına göre böler.
6. **Fazla satış (overbooking) reddedilmez.** OTA'da satılmış bir rezervasyon müsaitlik yoksa da kaydedilir, yüksek öncelikli uyarı çıkar ve o günler için tüm kanallara 0 gönderilir.
7. **Kart bilgisi saklanmaz.** Kanal yöneticisi kart verisi gönderirse alınmaz; yalnızca ödeme sağlayıcısının belirteci (token) ve "OTA tahsil etti / otel tahsil edecek" bilgisi tutulur (PCI DSS).
8. **Mutabakat.** Webhook kaçabilir: düzenli `pullBookings` sorgusu ve günde bir kez tüm müsaitlik ve fiyatın yeniden gönderimi (tam senkron).
9. **Hata sınıfları** mimari §6.2 ile aynı: `transient`, `rate_limited` yeniden denenir; `auth`, `permanent`, `not_supported` uyarıya döner.
10. **HotelRunner adaptörü yazılmaz** (25 Kasım kararı). Kayıt defteri bu adı reddeder.

## Kendi rezervasyon motorumuz (self rezervasyon) — PMS'in içinde

10 Aralık kararı: otelin sitesinden doğrudan rezervasyon PMS'in bir modülüdür (eski plandaki "hazır sağlayıcı, Faz 5" yerine).

- Rezervasyon motoru **iç bir kanaldır** (`kanal = 'direkt'`, kaynak `rezervasyon_motoru`). Kanal yöneticisi rezervasyonlarıyla aynı defter, aynı gece geliri, aynı "her değişiklik tüm kanallara müsaitlik gönderir" kuralı.
- Müsaitliği ve fiyatı aynı kaynaktan okur (oda tipi × gün müsaitliği, fiyat planı). Ayrı bir envanter tutulmaz.
- **Fark: fazla satış yasak.** Kural 6 OTA'lar içindir. Kendi motorumuzda satış, müsaitlik kontrolüyle **aynı veritabanı işleminde** yapılır (oda tipi × gün satırlarında kilit). Ödeme adımı için kısa süreli tutma (hold, varsayılan 15 dk) açılır; süre dolarsa oda serbest kalır.
- **Ödeme:** iyzico ile ön provizyon ya da tahsilat; kart verisi bizden geçmez (iyzico'nun ödeme formu/sayfası). Ödeme sonucu yalnızca sunucuya gelen doğrulanmış bildirimle kabul edilir (mimari İ5 ile aynı ilke).
- **Ödeme katmanı** kanal katmanıyla aynı desende: `PaymentProvider` arayüzü (aday iyzico; sonra PayTR vb.). Kapsam: rezervasyon motorunda ön provizyon/tahsilat, folyoda link ile tahsilat ve iade. Kart verisi yalnızca sağlayıcının 3D Secure ödeme sayfasında girilir (PCI SAQ A hedefi). Para doğrudan otelin kendi üye işyeri hesabına gider; GinaHotel para tutmaz (6493 sayılı Kanun riski, hukuk teyidi açık). OTA sanal kartlarının (VCC) yazılımdan tahsili ilk sürümde yok; GinaHotel abonelik faturası (ADM-05) ayrı konu.
- Misafir sayfası ayrı, hafif bir paket (mimari §2.2'deki misafir sayfası gibi), otelin alan adına gömülebilir.
- İptal politikası ve ön ödeme kuralı fiyat planındadır (iade edilebilir / edilemez, ön ödeme yüzdesi).

## Değerlendirilen alternatifler

| Seçenek | Neden seçilmedi |
|---|---|
| Yalnızca Channex | Otelin mevcut kanal yöneticisini değiştirmesini şart koşar; satışı zorlaştırır |
| Her sağlayıcıya ayrı akış | Fazla satış, sürüm sıralama ve tekillik kuralları her seferinde yeniden yazılır; hata riski yüksek |
| Doğrudan OTA bağlantısı (Booking, Expedia) | Sertifikasyon yükü, tek yazılımcıyla sürdürülemez |

## Sıradaki adaptörler

1. Channex (açık API, PMS ortaklık modeli) — ilk gerçek adaptör.
2. Pilot otellerin kullandığı kanal yöneticileri (Cenk'in envanterine göre).

## Açık sorular

- Fiyatlar kanal yöneticisine vergi dahil mi gidecek? Türkiye'de OTA fiyatları genelde KDV ve konaklama vergisi dahil gösterilir; bizim bütçe ve KPI'larımız vergi hariç. Adaptör `ratesTaxIncluded` ile dönüştürür; vergi oranları otel ayarından gelir.
- Kişi sayısına göre fiyat (occupancy pricing) ilk sürümde mi, yoksa yalnızca oda fiyatı mı?
- Kanal bazında fiyat farkı (ör. Booking'de +%10) PMS'te mi tutulacak, kanal yöneticisinde mi?
