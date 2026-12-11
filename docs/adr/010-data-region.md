# ADR-010 · Veri bölgesi: global ürün, otel başına bölge

*Durum: Kabul edildi (11 Aralık 2026) · Yerine geçtiği: Sistem_Mimarisi.md İ4 "Veri Türkiye'de" · İlgili: ADR-003 (entegrasyon katmanı, KVKK envanteri), ADR-006 (otel ayrımı)*

## Bağlam

İ4 ilkesi ("veri Türkiye'de") ilk pazarı Türkiye olan bir ürün için alınmıştı. Ürün artık globalde düşünülüyor; Ege'den sonraki ilk pazar zaten Yunan adaları (AB, GDPR).

*Kaynak (KVKK):* 2024 değişikliğinden beri yeterlilik kararı olmayan ülkeye aktarım standart sözleşmeyle yapılabiliyor; sözleşme imzadan sonra 5 iş günü içinde Kurul'a bildiriliyor. Bulut sağlayıcısının yurt dışında olması aktarım sayılıyor. **[teyit edilecek: hukuk danışmanı]**

## Karar

1. **Tek kod, birden çok bölge.** Her bölgede ayrı bir kurulum çalışır: uygulama + worker + PostgreSQL. Bölgeler veri paylaşmaz.
2. **İlk bölge: AB (Frankfurt).** Pilot (Nisan 2027, 10 otel) ve Yunan adaları için. Türk otellerin verisi için KVKK standart sözleşmesi imzalanır ve bildirilir.
3. **Sağlayıcı: DigitalOcean.**
   - Uygulama sunucusu ve yönetilen PostgreSQL Frankfurt'ta.
   - Seçim ölçütü: tek kişi işletebilir, fiyat sabit, yedekleme sağlayıcıda.
   - Fiyatlar maliyet tablosunda.
4. **Türkiye bölgesi sonra açılır.** Verisinin Türkiye'de kalmasını şart koşan bir müşteri olursa açılır. Aday: Google Cloud Türkiye bölgesi (Turkcell ile, Ankara; duyuruldu, henüz açık değil) ya da yerli bir sağlayıcı.

## Kurallar

| Kod | Kural |
|---|---|
| R-01 | Her otelin bir veri bölgesi vardır (`hotel.data_region`: `eu`, `tr`). |
| R-02 | Otel, onu oluşturan kurulumun bölgesine yazılır (`DATA_REGION`, varsayılan `eu`). |
| R-03 | Bilinmeyen bir `DATA_REGION` ile uygulama ve worker başlamaz. |
| R-04 | Bir otelin kişisel verisi bölgesinden çıkmaz. Bölgeler arası ortak bir şey gerekirse (ör. GinaHotel yönetim paneli) yalnızca anonim özet taşır. |
| R-05 | Bir oteli başka bölgeye taşımak elle yapılan, kayıtlı bir işlemdir (dışa aktar → içe al → eski bölgede sil). Otomatik değildir. |
| R-06 | Yurt dışı alt işleyiciler (kanal yöneticisi, ödeme, e-posta, dil modeli) KVKK/GDPR envanterine yazılır (ADR-003 tablosu). |

## Alternatifler

- **Yalnızca Türkiye'de barındırma:** Global ürün için her yeni pazarda yeniden karar gerektirir; AB müşterisi için GDPR aktarım sorunu tersine döner.
- **Tek global veritabanı, tüm oteller bir yerde:** Basit ama veri yerelliği isteyen müşteriyi kaybettirir; R-04 ile çelişir.
- **AWS:** Fiyatı benzer, faturalama karmaşık (depolama, yedek, trafik ayrı). Ölçek büyüyünce yeniden değerlendirilir.
- **Hetzner:** En ucuzu; 2026'da iki zam, en ucuz sunucuları satışta değil, yönetilen veritabanı yok.

## Açık sorular

1. Türk otellerle yapılacak sözleşmede veri bölgesi ve alt işleyici maddeleri. **→ Hukuk danışmanı**
2. Standart sözleşmenin tarafları: veri sorumlusu otel, veri işleyen GinaHotel; DigitalOcean alt işleyen. **→ Hukuk danışmanı**
3. Kayıt sırasında otelin bölge seçimi: otomatik (ülkeye göre) mi, elle mi? **→ Analist**

## Uygulama durumu

- [x] `db/migrations/007_data_region.sql`, `src/config.ts` (`DATA_REGION`), otel oluşturma bölgeyi yazar, başlangıç kontrolü
- [x] `tests/region.test.ts`
- [ ] Kurulum betikleri (DigitalOcean hesabı açılınca)
- [ ] Bölgeler arası otel taşıma aracı (gerektiğinde)
