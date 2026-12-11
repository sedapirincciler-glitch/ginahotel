# GinaHotel platformu

Sahip paneli ve modülleri. Mimari: `Sistem_Mimarisi.md` (GinaHotel projesi) — TypeScript, modüler monolit, PostgreSQL.

## Şu an olanlar

| Parça | Yer | Not |
|---|---|---|
| Bütçe hesap motoru | `src/moduller/butce/` | `ginahotel-butce` skill'inin Excel'iyle birebir aynı sonuç (testle doğrulanır) |
| Anahtar listesi (v1) | `src/moduller/butce/anahtarlar.ts` | Tek kaynak. Anahtarlar İngilizce; R01–R03 ve G01–G12 Excel kodlarıyla aynı |
| API v1 · hesap | `src/api/v1/budgets.ts` | `GET /v1/budget-keys`, `POST /v1/budgets/calculate`; dokümantasyon `/docs` |
| API v1 · kayıtlı bütçe | `src/api/v1/stored-budgets.ts` | Bütçe oluşturma, taslak güncelleme, onay (kilit, yalnızca sahip), revizyon (VER-01..04). Giriş gerekir |
| Giriş, 2FA, roller | `src/moduller/kimlik/`, `src/api/v1/auth.ts`, ADR-006 | Şifre + doğrulama uygulaması (TOTP) zorunlu, kurtarma kodları, davet, roller (sahip / danışman / personel), hız sınırı, hesap kilitleme |
| Veritabanı | `db/migrations/` | Her işlem `gina_app` rolüyle çalışır, RLS (`app.otel_ids`) çalışma anında da uygulanır (004) |
| PMS çekirdeği | `db/migrations/002_pms_kanal.sql`, `src/moduller/pms/` | Oda tipi, oda, fiyat planı, günlük fiyat ve kısıtlar, rezervasyon defteri, gece geliri, müsaitlik |
| Kanal yöneticisi katmanı | `src/moduller/kanal/`, ADR-002 | Ortak adaptör arayüzü; gelen rezervasyon (tekil, sürüm sıralı, fazla satış uyarısı), müsaitlik/fiyat gönderimi (birleştirme, tam senkron), webhook `POST /v1/channel-connections/{id}/webhook`. Gerçek adaptör henüz yok; sahte adaptörle test ediliyor |
| Test konsolu | `tools/api-test/` | Cenk için; `node tools/api-test/build.mjs` ile üretilir |

## Çalıştırma

```bash
npm install
export DATABASE_URL=postgres://gina:gina@localhost/gina
npm test          # motor + API + veritabanı testleri (geçici test veritabanı açar)
npm run dev       # http://localhost:3000/docs

# İlk GinaHotel yöneticisi (şifre ortam değişkeninde, kabuk geçmişine düşmesin)
YONETICI_SIFRE='...' npm run admin:create -- cenk@ginahotel.com "Cenk"
```

Canlıda zorunlu ortam değişkenleri: `NODE_ENV=production`, `ENTEGRASYON_ANAHTARI_V1` (32 bayt, base64; 2FA sırları ve entegrasyon anahtarları bununla şifrelenir), ters vekil arkasındaysa `TRUST_PROXY=1`.

## Anahtar kuralları

- Yayımlanan bir anahtarın adı ve anlamı değişmez, silinmez; gerekirse `deprecated` işaretlenir.
- Yeni anahtar eklenince `ANAHTAR_SURUMU` bir artar.
- API sözleşmesi İngilizcedir; iç modül adları Türkçe kalır.

## Sıradaki

1. Folyo (misafir hesabı) ve self rezervasyon çekirdeği: teklif, 15 dk tutma, sahte ödeme sağlayıcısıyla onay — ADR-002.
2. PMS ve rezervasyon API'leri (giriş ve rollerle).
3. Ekranlar (React, PWA): giriş + 2FA kurulumu, PMS, bütçe.
4. Davet e-postası: davet belirteci API cevabından kalkar, e-postayla gider.
5. Bütçe Excel'inin "Aktarım" sayfasından içe aktarma.
