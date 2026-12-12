# ADR-010 · Veri bölgesi: global ürün, otel başına bölge

*Durum: Veri bölgesi kararı kabul edildi (11 Aralık 2026); sağlayıcı: **Plan B seçildi (12 Aralık 2026, Seda)** · Yerine geçtiği: Sistem_Mimarisi.md İ4 "Veri Türkiye'de" · İlgili: ADR-003 (entegrasyon katmanı, KVKK envanteri), ADR-006 (otel ayrımı)*

## Bağlam

İ4 ilkesi ("veri Türkiye'de") ilk pazarı Türkiye olan bir ürün için alınmıştı. Ürün artık globalde düşünülüyor; Ege'den sonraki ilk pazar zaten Yunan adaları (AB, GDPR).

*Kaynak (KVKK):* 2024 değişikliğinden beri yeterlilik kararı olmayan ülkeye aktarım standart sözleşmeyle yapılabiliyor; sözleşme imzadan sonra 5 iş günü içinde Kurul'a bildiriliyor. Bulut sağlayıcısının yurt dışında olması aktarım sayılıyor. **[teyit edilecek: hukuk danışmanı]**

## Karar

1. **Tek kod, birden çok bölge.** Her bölgede ayrı bir kurulum çalışır: uygulama + worker + PostgreSQL. Bölgeler veri paylaşmaz.
2. **İlk bölge: AB (Frankfurt).** Pilot (Nisan 2027, 10 otel) ve Yunan adaları için. Türk otellerin verisi için KVKK standart sözleşmesi imzalanır ve bildirilir.
3. **Sağlayıcı: Plan B (12 Aralık 2026).** Supabase (PostgreSQL, Frankfurt) + Railway (API ve worker, Amsterdam) + Cloudflare (DNS, sonra) + Resend (e-posta). Kurulum: `docs/deploy/railway-supabase.md`.
   - Railway riski (aşağıda) kurulum adımlarındaki önlemlerle karşılanır: ayrı ve güçlü anahtarlar, her hesapta 2FA, Supabase'de Data API kapalı.
   - Plan A (DigitalOcean) ve B2 yedek olarak kalır; imaj her planda aynı, geçiş kod değişikliği istemez.
4. **Türkiye bölgesi sonra açılır.** Verisinin Türkiye'de kalmasını şart koşan bir müşteri olursa açılır. Aday: Google Cloud Türkiye bölgesi (Turkcell ile, Ankara; duyuruldu, henüz açık değil) ya da yerli bir sağlayıcı.

## Sağlayıcı: Plan B (seçildi)

Supabase (PostgreSQL, Frankfurt) + Railway (API ve worker, Amsterdam) + Cloudflare (DNS, saldırı koruması, ön yüz) + Resend (işlem e-postası). Vercel bilerek yok: ücretsiz planı ticari kullanıma kapalı, Pro kişi başı aylık $20; ön yüz sade bir sayfa, Cloudflare Pages ya da Netlify yeter.

| | Plan A: DigitalOcean | Plan B |
|---|---|---|
| Aylık (pilot, test sunucusu hariç) | ≈ $54 | ≈ $45 |
| Hesap / fatura | 1 | 4 |
| Yurt dışı alt işleyen (KVKK envanteri) | 1 | 4; Railway ve Resend kayıtları ABD'de |
| Veriye SQL ile bakmak | Zor | Kolay (Supabase paneli) |
| Kod değişikliği | Yok | Yok (Supabase yalnızca PostgreSQL olarak) |

Plan B'nin şartları (seçilirse):
- Supabase yalnızca veritabanı. Supabase Auth kullanılmaz; otomatik Data API kapatılır. Açık kalırsa tablolar anahtarla internete açılır.
- Uygulama Supabase'e kendi rolüyle bağlanır; otel ayrımı (`gina_app` + RLS) aynen çalışır.
- Railway, Resend ve Cloudflare KVKK aktarım envanterine yazılır.

**Railway riski (araştırıldı, 11 Aralık 2026):**
- 21 Ekim 2026'da Railway'in iç sistemlerine yetkisiz erişim oldu. Müşterilerin ortam değişkenleri (gizli anahtarlar) açığa çıkmış olabilir; Railway tüm anahtarların değiştirilmesini önerdi.
- Çalışan uygulamalar kapanmadı, ama derleme ve yayınlar durdu. Yeni kayıtlar bir süre kapalı kaldı, 2 Kasım'da yalnızca ücretli abonelikle açıldı.
- 2026'da başka olaylar da var: 30 Mart'ta bir önbellek hatası (bazı müşteriler oturum bilgisinin müşteriler arasında görüldüğünü bildirdi) ve 19 Mayıs'ta Google Cloud hesabı askıya alınmasıyla kesinti.
- Bölge Amsterdam seçilse de uygulama kayıtları (log) ABD'de tutuluyor.
- Bizim için anlamı: Şifreleme anahtarımız (`ENCRYPTION_KEY_V1`) ve veritabanı bağlantı bilgisi tam da bu tür ortam değişkenlerinde durur.

**Plan B2:** Supabase + DigitalOcean App Platform + Cloudflare + Resend. Supabase'in SQL paneli avantajını korur, Railway riskini dışarıda bırakır.

**Karar:** Plan B seçildi (12 Aralık 2026, Seda). Railway'in son olay raporu (soruşturma sonucu) yayınlanınca yeniden bakılır; sorun çıkarsa API ve worker DigitalOcean'a taşınır (Plan B2), veritabanı yerinde kalır.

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
- [x] Kurulum rehberi: `docs/deploy/railway-supabase.md` (Railway ayarları panelden; railway.json kullanılmaz, Railway'de kullanımdan kalktı)
- [ ] Bölgeler arası otel taşıma aracı (gerektiğinde)
