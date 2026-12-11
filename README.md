# GinaHotel platformu

Sahip paneli ve modülleri. Mimari: `Sistem_Mimarisi.md` (GinaHotel projesi) — TypeScript, modüler monolit, PostgreSQL.

## Şu an olanlar

| Parça | Yer | Not |
|---|---|---|
| Bütçe hesap motoru | `src/modules/budget/` | `ginahotel-butce` skill'inin Excel'iyle birebir aynı sonuç (testle doğrulanır) |
| Anahtar listesi (v1) | `src/modules/budget/keys.ts` | Tek kaynak. Anahtarlar İngilizce; R01–R03 ve G01–G12 Excel kodlarıyla aynı |
| API v1 · hesap | `src/api/v1/budgets.ts` | `GET /v1/budget-keys`, `POST /v1/budgets/calculate`; dokümantasyon `/docs` |
| API v1 · kayıtlı bütçe | `src/api/v1/stored-budgets.ts` | Bütçe oluşturma, taslak güncelleme, onay (kilit, yalnızca sahip), revizyon (VER-01..04). Giriş gerekir |
| Giriş, 2FA, roller | `src/modules/auth/`, `src/api/v1/auth.ts`, ADR-006 | Şifre + doğrulama uygulaması (TOTP) zorunlu, kurtarma kodları, davet, roller (`owner` / `consultant` / `staff`), hız sınırı, hesap kilitleme |
| Veritabanı | `db/migrations/` | Her işlem `gina_app` rolüyle çalışır, RLS (`app.hotel_ids`) çalışma anında uygulanır; alt tablolar `(id, hotel_id)` ile bağlı. `tests/tenancy.test.ts` bütün tabloları denetler |
| PMS çekirdeği | `db/migrations/004_pms_channel.sql`, `src/modules/pms/` | Oda tipi, oda, fiyat planı, günlük fiyat ve kısıtlar, rezervasyon defteri, gece geliri, müsaitlik |
| Kanal yöneticisi katmanı | `src/modules/channel/`, ADR-002 | Ortak adaptör arayüzü; gelen rezervasyon (tekil, sürüm sıralı, fazla satış uyarısı), müsaitlik/fiyat gönderimi (birleştirme, tam senkron), webhook `POST /v1/channel-connections/{id}/webhook`. Gerçek adaptör henüz yok; sahte adaptörle test ediliyor |
| Entegrasyon katmanı | `src/integration/`, ADR-003 | Şifreli bağlantılar, gelen kutusu, iş kuyruğu, hata sınıfları, çağrı kaydı, sağlık; sözleşmeler `src/integration/contracts/` |
| Test konsolu | `tools/api-test/` | Cenk için; `node tools/api-test/build.mjs` ile üretilir |

## Çalıştırma

```bash
npm install
export DATABASE_URL=postgres://gina:gina@localhost/gina
npm test          # motor + API + veritabanı testleri (geçici test veritabanı açar)
npm run dev       # http://localhost:3000/docs

# İlk GinaHotel yöneticisi (şifre ortam değişkeninde, kabuk geçmişine düşmesin)
ADMIN_PASSWORD='...' npm run admin:create -- cenk@ginahotel.com "Cenk"
```

Canlıda zorunlu ortam değişkenleri: `NODE_ENV=production`, `ENCRYPTION_KEY_V1` (32 bayt, base64; 2FA sırları ve entegrasyon anahtarları bununla şifrelenir), ters vekil arkasındaysa `TRUST_PROXY=1`.

## Anahtar kuralları

- Yayımlanan bir anahtarın adı ve anlamı değişmez, silinmez; gerekirse `deprecated` işaretlenir.
- Yeni anahtar eklenince `KEY_VERSION` bir artar.

## Dil kuralları (ADR-007)

- Yazılımın dili İngilizce: kod, dosya ve klasör adları, veritabanı tabloları, sütunlar ve durum değerleri, API, hata kodları, yorumlar.
- Kullanıcının gördüğü her metin dil dosyalarından gelir (Türkçe ve İngilizce; diğer diller paket olarak eklenir). API metin değil kod döner (`budget_locked`, `CHN-OVERBOOKING`).
- Türkçe kalanlar: özel adlar ve veriler (Excel'deki "Aktarım" sayfası, e-Fatura, GİB, gider kategori etiketleri) ve proje dokümanları (ADR'ler, mimari sayfa).

## Sıradaki

1. Folyo (misafir hesabı) ve self rezervasyon çekirdeği: teklif, 15 dk tutma, sahte ödeme sağlayıcısıyla onay — ADR-002.
2. PMS ve rezervasyon API'leri (giriş ve rollerle).
3. Ekranlar (React, PWA): giriş + 2FA kurulumu, PMS, bütçe.
4. Davet e-postası: davet belirteci API cevabından kalkar, e-postayla gider.
5. Bütçe Excel'inin "Aktarım" sayfasından içe aktarma.
