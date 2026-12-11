# ADR-008 · Kendi rezervasyon motorumuz ve folyo

*Durum: Kabul edildi (11 Aralık 2026) · İlgili: ADR-002 (kanal yöneticisi, self rezervasyon), ADR-003 (entegrasyon katmanı), ADR-006 (roller), ADR-007 (dil)*

## Bağlam

Otelin kendi web sitesinden komisyonsuz rezervasyon almak ürünün ana vaatlerinden biri (Light PMS kapsamı). Misafir oda seçer, kapora ya da tam tutar öder, rezervasyon onaylanır. Ödeme ve konaklama aynı hesapta, yani folyoda görünür. Resepsiyonsuz modelde ödemenin büyük kısmı bağlantıyla, kalanı POS ya da nakit ile alınır.

## Karar

1. **Akış:** teklif → 15 dakikalık tutma → ödeme sağlayıcısının sayfası → imzalı bildirim + yeniden okuma → onay. Ön ödeme oranı 0 olan planlarda tutma yok, doğrudan onay (otelde ödeme).
2. **Rezervasyon defterine tek giriş** yine `writeReservation` (ADR-002). Motor kanal yöneticisinden gelen rezervasyonla aynı kilit ve müsaitlik kuralını kullanır; tutma da müsaitliği düşürür ve tüm kanallara gönderilir.
3. **Folyo** rezervasyon başına bir tane, rezervasyon para biriminde. Satırlar değişmez; düzeltme ters kayıtla. Tutarlar bakiyeye etkisine göre işaretli (borç +, ödeme −). Bakiye = satırların toplamı.
4. **Ödeme sağlayıcısı entegrasyon katmanından** (`payment` alanı, otel başına bağlantı). Kart verisi bize hiç gelmez, para otelin üye işyeri hesabına gider. iyzico gelene kadar sahte sağlayıcı (`src/integration/adapters/fake-payment.ts`) kullanılır.
5. **Arka plan işleri** aynı kodla çalışan ayrı süreçte (`npm run worker`).

## Kurallar

Rezervasyon motoru (`src/modules/booking/engine.ts`):

| Kod | Kural |
|---|---|
| B-01 | Fiyat her zaman sunucuda, günlük fiyatlardan hesaplanır; tarayıcıdan gelen fiyat yok sayılır |
| B-02 | Kendi motorumuzda fazla satış yok: oda tipi kilitlenir, müsaitlik aynı işlemde yeniden kontrol edilir |
| B-03 | Tutma 15 dakika. Süresi dolan tutma odayı bırakır; geç gelen ödeme ancak oda hâlâ boşsa onaylar, değilse uyarı + iade işi |
| B-04 | Aynı istek anahtarıyla tekrar gelen istek aynı tutmayı döner (ikinci oda tutulmaz) |
| B-05 | Ödeme sonucu yalnızca imzası doğrulanmış bildirim **ve** sağlayıcıdan yeniden okumayla kabul edilir; tarayıcının "ödendi" dönüşü kanıt değildir. Aynı bildirim tekrar gelirse ikinci kez işlenmez; işlenirken hata alan bildirim tekrar gelince yeniden denenir |
| B-06 | Ön ödeme = toplam × fiyat planının ön ödeme oranı. Oran 1 ise tam ödeme, 0 ise otelde ödeme |
| B-07 | Kart verisi bizden geçmez; para otelin hesabına gider |
| B-08 | Misafir rezervasyonunu yalnızca tutmada bir kez verilen misafir anahtarıyla görür (bizde özeti saklanır) |
| B-09 | Yalnızca bizim PMS'imizi kullanan otellerde açık (`booking_source = gina_pms`) |
| B-10 | Süresi dolan tutmanın gece borçları folyoda ters kayıtla kapatılır |
| B-11 | Karşılanamayan ödeme iş kuyruğuyla iade edilir; sağlayıcı iade yapamıyorsa otele elle iade uyarısı gider |

Vergi: brüt gece fiyatı = net × (1 + KDV + konaklama vergisi), gece geliriyle aynı formül. **[teyit edilecek: mali müşavir]** — konaklama vergisinin KDV matrahına girip girmediği.

Folyo (`src/modules/folio/folio.ts`):

| Kod | Kural |
|---|---|
| F-01 | Rezervasyon başına bir folyo, rezervasyon para biriminde |
| F-02 | Satır değişmez ve silinmez; düzeltme ters kayıtla yapılır, bir satır yalnızca bir kez ters çevrilir |
| F-03 | Borç ve iade +, ödeme −; bakiye satırların toplamı |
| F-04 | Kapalı folyoya satır yazılmaz; folyo yalnızca bakiye 0 iken kapanır |
| F-05 | İstek anahtarı olan satır bir kez yazılır (POS fişi, ödeme bildirimi, tekrar gelen istek) |

Uyarı kodları: `PAY-MISMATCH` (bildirim bizim ödememizle tutmuyor), `BKG-PAID-NO-ROOM` (oda satıldıktan sonra gelen ödeme).

## API

Misafir (giriş yok, IP başına dakikada 30 istek): `POST /v1/booking/hotels/{hotelId}/quote`, `POST …/holds`, `GET /v1/booking/reservations/{id}` ve `POST …/payment` (`X-Guest-Token` başlığı).

Personel (giriş + rol): `GET /v1/hotels/{hotelId}/reservations/{id}/folio`, `POST …/folio/lines`, `POST …/folio/lines/{lineId}/reverse`, `POST …/folio/close`.

Ödeme bildirimi: `POST /v1/payment-connections/{id}/webhook`.

Hatalar kod olarak döner: `not_available`, `hold_expired`, `invalid_state`, `payment_not_configured`, `booking_disabled`, `balance_not_zero`, `already_reversed`, `folio_closed`.

## Alternatifler

- **Ödemeyi tarayıcı dönüşüyle onaylamak:** sahteciliğe açık, reddedildi (mimari İ5).
- **Folyo satırını düzenlenebilir yapmak:** denetim izi kaybolur, e-Fatura/e-Arşiv ile mutabakat zorlaşır; reddedildi.
- **Tutma olmadan doğrudan ödeme:** ödeme sırasında oda başkasına satılabilir; reddedildi.
- **Ayrı bir rezervasyon motoru servisi:** tek yazılımcı ölçütüne uymuyor; modüler monolit içinde kalır.

## Açık sorular

1. Konaklama vergisinin KDV matrahına dahil olup olmadığı. **→ Mali müşavir**
2. İptal ve iade politikası metinleri ile iadenin otomatik mi yoksa sahip onayıyla mı yapılacağı. **→ Cenk / Analist**
3. Dış PMS'li otelde kendi motorumuz açılacak mı? Dış PMS yazma desteği olursa evet (ADR-003). **→ Analist**
4. Ön ödeme oranı plan başına mı, sezon başına mı? Şu an plan başına. **→ Cenk**
5. Folyo kapandıktan sonra fatura: e-Arşiv/e-Fatura adaptörü (ADR-003 envanteri). **→ Mimar**

## Uygulama durumu

- [x] Şema: `db/migrations/005_folio_booking.sql` (RLS, bileşik bağlantılar; `tests/tenancy.test.ts` denetler)
- [x] Motor, folyo, sahte ödeme sağlayıcısı, worker
- [x] Testler: `tests/booking.test.ts` (eşzamanlı 5 istek / 2 oda, sahte bildirim, tekrar gelen bildirim, süre dolumu, geç ödeme + iade, folyo kuralları, başka otelin personeli)
- [ ] iyzico adaptörü (sandbox) — aynı testlerden geçmeli
- [ ] İptal akışı ve iptal politikası
- [ ] Misafir ekranları (TR/EN)
