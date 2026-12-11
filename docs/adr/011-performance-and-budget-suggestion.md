# ADR-011 · Performans, bütçe-gerçekleşen ve bütçe önerisi

*Durum: Kabul (kurallar uygulandı; K-16 ve K-17 Cenk'in kararını bekliyor). Tarih: 11 Aralık 2026.*

## Bağlam

Bütçe giriş ekranının yöntemi (Excel yükleme, form ya da ikisi) henüz karar bekliyor (Kararlar K-01). Hangi yöntem seçilirse seçilsin iki şey ortak:

1. PMS'teki gerçekleşen rakamlar bütçeyle karşılaştırılır (Faz 1'in asıl değeri: "bütçeden saptınız, nedeni şu").
2. Bütçenin bir kısmı PMS'ten otomatik dolar: oda sayısı, kapalı oda geceleri, geçen yılın aylık doluluk ve ADR'si, kanal karması ve komisyon oranı.

Bu ADR bu iki ortak parçayı tanımlar. Giriş ekranı K-01 kararından sonra bunların üzerine kurulur.

## Karar

`src/modules/budget/performance.ts` üç fonksiyon sunar; API `src/api/v1/performance.ts`:

| Uç | Ne verir | Yetki |
|---|---|---|
| `GET /v1/hotels/:hotelId/performance?year=` | Ay ay satılan oda gecesi, doluluk, ADR, RevPAR, oda geliri, komisyon, kanal kırılımı; gerçekleşen ve cepteki (alınmış) ayrı | `reports.financial` (sahip, danışman) |
| `GET /v1/budgets/:id/variance` | Bütçe-gerçekleşen, fiyat ve hacim etkisi, yıl sonu tahmini, kalan aylar için alınmış | `budget.read` |
| `GET /v1/hotels/:hotelId/budget-suggestion?year=` | Geçen yılın PMS verisinden bütçe başlangıç değerleri, kaynak etiketiyle | `budget.edit` |
| `GET /v1/hotels/:hotelId/budgets` | Otelin bütçeleri (yıl, aktif sürüm) | `budget.read` |

Ön yüz: "Performans" sayfası (`web/src/app/Performance.tsx`). Personel görmez.

## Kurallar

- **P-01** Satılan oda gecesi = onaylı rezervasyonun gecesi (`night_revenue.counts`). İptal, no-show, tutma ve süresi dolan sayılmaz.
- **P-02** Oda geliri vergi hariçtir (KPI-02): `net_amount`. Vergi durumu bilinmeyen gecede brüt tutar kullanılır ve ay bunu sayıyla belirtir (`nights_tax_unknown`).
- **P-03** Satışa açık oda gecesi = oda × gün − kapalı oda gecesi (KPI-01). Oda sayısı PMS'teki aktif odalardan; oteli PMS'te odası yoksa (dış PMS) `hotel.room_count`.
- **P-04** Raporlama para biriminden farklı gelir çevrilmez, ayrı gösterilir. *(K-17: kur kaynağı ve günü teyit edilecek.)*
- **P-05** Komisyon, rezervasyonun komisyonunun gecelere gelir oranında dağıtılmasıyla bulunur.
- **P-06** Otelin bugününden önceki gece gerçekleşen, bugün ve sonrası "cepte" (on the books).
- **P-07** Sapma yalnızca biten aylar için hesaplanır. Fiyat etkisi = (gerçek ADR − bütçe ADR) × gerçek oda gecesi; hacim etkisi = (gerçek − bütçe oda gecesi) × bütçe ADR. İkisinin toplamı oda geliri sapmasına eşittir. İçinde bulunulan ve sonraki aylarda "bütçenin yüzde kaçı alınmış" gösterilir.
- **P-08** Yıl sonu tahmini = biten aylar gerçekleşen + kalan aylar bütçe; kalan aylar için alınmış rezervasyonlar yanında gösterilir. *(K-16: "kalan aylarda alınmış bütçeyi geçerse onu kullan" gibi bir kural Cenk'le teyit edilecek.)*
- **P-09** Bütçe önerisi geçen yılın PMS verisidir; her değer `source: 'pms'` taşır. Satışı olmayan ay için öneri yapılmaz (`no_sales_last_year`); kapalı mıydı, satış mı olmadı, PMS bilemez. Hiçbir değer uydurulmaz (AK-BUD02-5). Giderler, kâr hedefi, ADR artışı, enflasyon, bütçe kuru ve oda dışı gelir PMS'ten gelmez (`not_from_pms`).

## Alternatifler

- **Yıl sonu tahmininde kalan aylar için alınmışı kullanmak:** Yaz sezonu rezervasyonları kışın henüz gelmediği için tahmini olduğundan düşük gösterir. Seçilmedi; K-16'ya bırakıldı.
- **Farklı para birimindeki geliri güncel kurla çevirmek:** Hangi kurun (rezervasyon günü, konaklama günü, TCMB alış) kullanılacağı iş kuralı. Karar verilmeden çevirmek yanlış rakamı doğru gibi gösterir.

## Kapsam dışı (şimdilik)

- Gider tarafının gerçekleşeni (kâr-zarar): giderlerin girişi K-01 ile birlikte gelecek. Bu ADR yalnızca oda geliri tarafını kapsar.
- Haftalık kırılım ve haftalık kâr-zarar yorumu.

## Açık sorular

| # | Soru | Kime |
|---|---|---|
| K-16 | Yıl sonu tahmin kuralı | Cenk |
| K-17 | Döviz kuru kaynağı ve günü | Cenk |
| K-02 | Kaynak etiketi kuralının bütçe giriş ekranına uygulanması | Seda |

## Testler

`tests/performance.test.ts`: elle hesaplanmış senaryo (kapalı oda, iptal, TRY gelir, vergi dahil/hariç/bilinmiyor, bugünle bölünen konaklama), fiyat ve hacim etkisinin sapmaya eşitliği, yıl sonu tahmini, geçmişi olmayan otel için boş öneri, yetki (personel 403, başka otel 404, girişsiz 401).
