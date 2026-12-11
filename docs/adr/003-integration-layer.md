# ADR-003 · Ortak entegrasyon katmanı ve entegrasyon envanteri

| | |
|---|---|
| Durum | Kabul edildi (taslak v1), 10 Aralık 2026 |
| Genelleştirdiği | ADR-002 (kanal yöneticisi katmanı) |
| İlgili | Sistem_Mimarisi.md İ2 (hazır al), İ3 (adaptör), İ4 (veri Türkiye'de — ADR-010 ile değişti: veri otelin bölgesinde), İ5 (sunucu doğrulamadan güven yok), İ6 (idempotent dış çağrı), §7.1 (entegrasyon sırası); Light_PMS_Kapsami.md |

## 1. Entegrasyon envanteri

Yön: **→** bizden dışarı, **←** dışarıdan bize, **↔** iki yönlü. Durum: ✅ çekirdek var · 🟡 sözleşme (arayüz) yazıldı, adaptör yok · ⬜ henüz yok. *(11 Aralık: durumlar koda göre düzeltildi.)*

| # | Alan | Ne için | Yön | Aday sağlayıcı | Faz | Durum | Kişisel veri / yurt dışı |
|---|---|---|---|---|---|---|---|
| 0 | **Dış PMS** | GinaHotel PMS kullanmayan otel: rezervasyon özeti, anlık misafir sorgusu, isteğe bağlı yazma | ↔ | Elektraweb, Opera, Sedna, Mews (HotelRunner **yok**) | Modüler | 🟡 `contracts/pms.ts` | Kişisel veri saklanmaz (teyit edilecek) |
| 1 | **Kanal yöneticisi** | OTA dağıtımı: müsaitlik, fiyat, kısıt → ; rezervasyon ← | ↔ | Channex, SiteMinder, pilotların kullandıkları (HotelRunner **yok**) | PMS | ✅ ADR-002 | Misafir adı, iletişim · yurt dışı |
| 2 | **Ödeme** | Self rezervasyonda provizyon/tahsilat, ödeme linki, depozito, iade | ↔ | iyzico (sonra PayTR) | PMS | 🟡 `contracts/payment.ts` | Kart verisi bizde **yok** (token) |
| 3 | **e-Fatura / e-Arşiv** | Her tahsilatın faturası; otel kendi VKN'si ve entegratörüyle keser | → | Özel entegratör (pilotların kullandığı) | PMS | 🟡 `contracts/einvoice.ts` | Misafir adı, VKN/TCKN · Türkiye |
| 4 | **KBS** | Misafir giriş/çıkış bildirimi (yasal); resepsiyon check-in'i ve self check-in | → | Bulut KBS, Kimlik Bildirim Sistemi | PMS | 🟡 `contracts/legal.ts` | Kimlik no, uyruk · Türkiye |
| 5 | **TGA günlük istatistik** | Gecelik konaklama istatistiği (16 Haz 2026'dan beri zorunlu) | → | TGA servisi (yol teyit edilecek) | PMS | 🟡 `contracts/legal.ts` (alanlar yer tutucu) | Toplu sayılar |
| 6 | **Mesajlaşma** | Rezervasyon onayı, ödeme linki, check-in linki, kapı kodu, otelciye kritik uyarı | → (teslim durumu ←) | WhatsApp: Twilio/Meta · SMS: Netgsm · e-posta: işlemsel servis | 1 (e-posta), 3 | ⬜ | Telefon, e-posta · yurt dışı (Twilio) |
| 7 | **Kur** | EUR/TRY bütçe ve raporlama (NFR-05) | ← | TCMB | 1 | ⬜ | Yok |
| 8 | **Muhasebe** | Gerçekleşen giderler (bugün Excel) | ← | Logo, Mikro, Paraşüt vb. (pilotlara göre) | 1–2 | ⬜ | Tedarikçi bilgisi |
| 9 | **Kimlik doğrulama** | Resepsiyonsuz check-in: belge + selfie | ↔ | Sumsub (yedek Regula, Türkiye'de) | 3 | ⬜ | Biyometri · özel nitelikli, yurt dışı |
| 10 | **Akıllı kilit / anahtar kutusu** | Kapı kodu, açılış olayı | ↔ | Seam (TTLock, Nuki, KeyNest, igloohome) | 3 | ⬜ | Kod (şifreli) · yurt dışı |
| 11 | **Yapay zekâ (LLM)** | Misafir sohbeti, sahip asistanı, yorum analizi | → | Claude API | 2–4 | ⬜ | Mesaj içeriği · yurt dışı |
| 12 | **Rakip fiyat verisi** | Gelir yönetimi | ← | Seçilecek (Ajan_3 raporu) | 2 | ⬜ | Yok |
| 13 | **Etkinlik ve tatil takvimi** | Talep tahmini | ← | Seçilecek | 2 | ⬜ | Yok |
| 14 | **Yorum kaynakları** | Booking, Google, TripAdvisor yorumları | ← | Seçilecek | 4 | ⬜ | Misafir adı |
| 15 | **Wi-Fi / 5651** | Erişim kayıtları (yasal) | ← | Seçilecek | 3 | ⬜ | Cihaz/IP |
| 15b | **Restoran/bar POS, yazar kasa ("odaya yolla")** | Harcamayı oda hesabına yazma | ← | POS firmaları bize bağlanır (açık API uç noktası) | 2 | 🟡 `contracts/room-charge.ts` | Misafir adı (kısaltılmış) |
| 16 | **Kendi açık API'miz + giden webhook** | Dış geliştiriciler, fizibilite `model.json` API'si, otelin diğer sistemleri | → | — | 2 | ⬜ | Otel izniyle |
| 18 | **Sesli asistan / çağrı merkezi** | Telefonu AI karşılar: bilgi, müsaitlik, fiyat, tutma, ödeme linki; çözemezse insana aktarır (ADR-005) | ↔ | Ses platformu: ElevenLabs / Retell (PoC); hat: TR operatör SIP (Verimor, Netgsm) | 2 | 🟡 `contracts/voice.ts` | Arayan no, çağrı özeti · ses yurt dışı olabilir |
| 17 | **Şablon tabloları** (Cenk) | Bütçe/fizibilite kuralları → `model.json` | ← | Claude Sheets / Google Sheets | — | (skill ile) | Yok |

## 2. Karar: tek bir entegrasyon katmanı + iç olay yolu

**Adlandırma (10 Aralık):** Bu yapıya "service bus" denmez. Service bus ayrı çalışan bir ara katman ürünü (Azure Service Bus, RabbitMQ, kurumsal ESB) anlamına gelir; bizde öyle bir sistem yoktur. Doğru adlar:
- **Entegrasyon katmanı (integration hub):** dış sistemlerle konuşan adaptörler, bağlantılar, gelen kutusu, iş kuyruğu.
- **Olay yolu (event bus, outbox):** modüllerin birbirini doğrudan çağırmadan haberleştiği, aynı veritabanındaki olay kuyruğu.

**Veri yolu kuralı:** Biz hiçbir zaman OTA'larla doğrudan konuşmayız. Müsaitlik ve fiyat: PMS → entegrasyon katmanı (iş kuyruğu) → kanal yöneticisi adaptörü → kanal yöneticisi → OTA'lar. Rezervasyon ters yönde aynı yoldan gelir.


Her dış hizmet aynı altyapıyı kullanır; alanlar (ödeme, KBS, mesaj …) yalnızca kendi **sözleşmesini** (arayüz) tanımlar. Kanal yöneticisi katmanı (ADR-002) bu katmanın ilk alanıdır.

| Parça | Ne yapar | Tablo / dosya |
|---|---|---|
| **Kayıt defteri** | `alan + sağlayıcı → adaptör`. Yasaklı sağlayıcılar (HotelRunner) her alanda reddedilir | `src/integration/registry.ts` |
| **Bağlantı** | Otel × alan × sağlayıcı; sandbox/canlı, ayarlar, durum (aktif, durduruldu, bozuk), sağlık (son başarılı çağrı, ardışık hata) | `integration_connection` |
| **Kimlik bilgileri** | API anahtarları AES-256-GCM ile şifreli; anahtar uygulama dışından (ortam değişkeni → ileride KMS), anahtar sürümü şifreli metinde. API cevabında asla dönmez | `src/integration/encryption.ts` |
| **Gelen kutusu** | Her webhook önce imza doğrulanır, ham olay tekil anahtarla yazılır, hemen 200 döner; işleme worker'da | `integration_inbox` |
| **İş kuyruğu (giden)** | Dışarıya her çağrı bir iş: tekil anahtar (aynı iş iki kez yapılmaz), hata sınıfına göre yeniden deneme, üst sınırda uyarı. `FOR UPDATE SKIP LOCKED` ile birden fazla worker güvenle çalışır | `integration_job` |
| **Hata sınıfları** | `transient`, `rate_limited` → yeniden dene · `auth` → bağlantı "bozuk" + uyarı · `permanent`, `not_supported` → uyarı | `src/integration/errors.ts` |
| **Çağrı kaydı** | Her dış çağrı: alan, işlem, süre, sonuç, hata sınıfı. **Yük ve kişisel veri yazılmaz** | `integration_call_log` |
| **Sağlık** | Ardışık hata eşiği ve "son başarılı çağrı" panelde; bozuk bağlantı yüksek öncelikli uyarı | `integration_connection` |
| **Katalog API'si** | Hangi alanlar var, hangi sağlayıcılar kayıtlı, otelin bağlantıları ve sağlığı | `GET /v1/integrations/...` |

### Yeniden deneme politikası (mimari §5.6 ile uyumlu)

Bekleme: `min(taban × 2^(deneme-1), tavan)` + küçük rastgele sapma. `rate_limited` ise sağlayıcının verdiği süre. Varsayılan: taban 30 sn, tavan 1 saat, en fazla 8 deneme. Alan kendi politikasını verebilir (ör. KBS yasal süreye göre).

### Kişisel veri kuralları

- Sağlayıcıya **en az veri** gider (mimari İ4). Her sözleşmede kişisel alanlar açıkça işaretlidir.
- Yurt dışındaki her sağlayıcı KVKK yurt dışı aktarım envanterine girer (tablodaki son sütun).
- Çağrı kaydı ve hata metinleri kişisel veri içermez; adaptörler hata mesajını maskeleyerek üretir.

## 3. Sıra (öneri)

1. Ortak katman (bu ADR) ✅
2. Ödeme (iyzico) + kendi rezervasyon motoru
3. Kanal yöneticisi: Channex adaptörü (test hesabı gerekiyor)
4. e-posta gönderimi + kur (TCMB) — Faz 1 raporları için
5. KBS + e-Fatura — PMS'in canlıya çıkabilmesi için şart
6. Faz 3: kimlik doğrulama, kilit, WhatsApp

## 4. Açık sorular

- e-Fatura entegratörü ve KBS entegratörü seçimi (API veriyorlar mı, test ortamı var mı?).
- TGA bildirimi yazılım platformu üzerinden yapılabiliyor mu (mimari Ek A3)?
- Pilot otellerin muhasebe programları.
- Şifreleme anahtarının saklanacağı yer (barındırma sağlayıcısının KMS'i var mı? mimari §8 kriter 5).
