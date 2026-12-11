# ADR-004 · Gelir yönetimi: MVP ile kuluçka Ar-Ge projesinin sınırı

| | |
|---|---|
| Durum | Kabul edildi, 11 Aralık 2026 |
| Karar veren | Ürün yöneticisi |
| İlgili | Is_Analisti_Faz1_Spec.md (REV-01..10, UYR-08), Sistem_Mimarisi.md §6.1 (ayrı Python worker), Ajan_2_Kulucka_Hibe_Raporu.md (hakem: "Ar-Ge'nin zaten tamamlanmış olması" olumsuz) |

## Karar

1. **Gelir yönetimi ve bütçe MVP'de (Mart 2027) kesin var.**
2. **Fiyat öneri motoru Teknopark İzmir kuluçka programında Ar-Ge projesi olarak geliştirilir**, MVP'den önce bitirilmez.
3. MVP, motorun sonradan takılacağı **sözleşmeyi** (`src/modules/revenue/recommender.ts`) ve onay ekranını içerir; motor geldiğinde MVP değişmez.

## MVP kapsamı

- Gelir yönetimi paneli: kesinleşmiş rezervasyon (OTB), rezervasyon hızı (pace), geçen yıl ve bütçe kıyası, oda tipi × gün fiyat takvimi.
- Fiyat ve kısıt yönetimi (gunluk_fiyat) → kanal yöneticilerine gönderim (ADR-002).
- Kurallı uyarılar: bütçe sapması, UYR-02 (yakın tarihte boş oda), UYR-04 (rezervasyon hızı), UYR-08 (fiyat 14 gündür değişmedi).
- Rakip fiyat tablosu: elle giriş / CSV (soru P10).
- Öneri onay ekranı ve "kural tabanlı" basit öneri sağlayıcısı (yalnızca bütçe/pace sapmasına göre yön önerir, tutar önermez) — motor gelene kadar.

## Kuluçka Ar-Ge kapsamı

- Talep tahmini ve fiyat esnekliği; kâr odaklı en iyi fiyat (komisyon ve oda başı maliyet dahil).
- Rakip fiyatının otomatik toplanması ve yorumlanması.
- Otopilot (eşik içinde onaysız), MinLOS önerisi.
- Ölçüm: öneri uygulandı mı, gelir ve kâra etkisi (RPT-05 önce/sonra).
- Teknoloji: ayrı Python worker olabilir; aynı veritabanını salt okunur görünümlerle okur, önerileri sözleşmeye uygun yazar.

## Kurallar

1. Hiçbir öneri sahip onayı olmadan kanala gitmez; otopilot yalnızca sahibin açtığı eşik içinde (REV-05, NFR-07).
2. Her öneri gerekçesiyle saklanır (girdiler, sürüm, güven).
3. Kuluçka başladığında Ar-Ge çalışma kayıtları (kim, ne zaman, ne) tutulur; Ar-Ge dışı işler (kurulum, danışmanlık) ayrı izlenir.

## Açık sorular

- P10 rakip fiyat kaynağı, P11 geçmiş veri, P12 taban/tavan ve otopilot eşiği (`docs/analysis/integration-questions.md`).
- Kuluçka başlangıç tarihi (başvuru değerlendirmesi ~30 gün).
