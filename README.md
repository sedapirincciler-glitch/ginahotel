# GinaHotel platformu

Sahip paneli ve modülleri. Mimari: `Sistem_Mimarisi.md` (GinaHotel projesi) — TypeScript, modüler monolit, PostgreSQL.

## Şu an olanlar

| Parça | Yer | Not |
|---|---|---|
| Bütçe hesap motoru | `src/moduller/butce/` | `ginahotel-butce` skill'inin Excel'iyle birebir aynı sonuç (testle doğrulanır) |
| Anahtar listesi (v1) | `src/moduller/butce/anahtarlar.ts` | Tek kaynak. Anahtarlar İngilizce; R01–R03 ve G01–G12 Excel kodlarıyla aynı |
| API v1 · hesap | `src/api/v1/budgets.ts` | `GET /v1/budget-keys`, `POST /v1/budgets/calculate`; dokümantasyon `/docs` |
| API v1 · kayıtlı bütçe | `src/api/v1/stored-budgets.ts` | Otel, bütçe oluşturma, taslak güncelleme, onay (kilit), revizyon (VER-01..04) |
| Veritabanı | `db/migrations/001_butce.sql` | otel, butce, butce_versiyonu, butce_kalemi; RLS (`app.otel_ids`) |
| PMS çekirdeği | `db/migrations/002_pms_kanal.sql`, `src/moduller/pms/` | Oda tipi, oda, fiyat planı, günlük fiyat ve kısıtlar, rezervasyon defteri, gece geliri, müsaitlik |
| Kanal yöneticisi katmanı | `src/moduller/kanal/`, ADR-002 | Ortak adaptör arayüzü; gelen rezervasyon (tekil, sürüm sıralı, fazla satış uyarısı), müsaitlik/fiyat gönderimi (birleştirme, tam senkron), webhook `POST /v1/channel-connections/{id}/webhook`. Gerçek adaptör henüz yok; sahte adaptörle test ediliyor |
| Test konsolu | `tools/api-test/` | Cenk için; `node tools/api-test/build.mjs` ile üretilir |

## Çalıştırma

```bash
npm install
export DATABASE_URL=postgres://gina:gina@localhost/gina
npm test          # motor + API + veritabanı testleri (geçici test veritabanı açar)
npm run dev       # http://localhost:3000/docs
```

## Anahtar kuralları

- Yayımlanan bir anahtarın adı ve anlamı değişmez, silinmez; gerekirse `deprecated` işaretlenir.
- Yeni anahtar eklenince `ANAHTAR_SURUMU` bir artar.
- API sözleşmesi İngilizcedir; iç modül adları Türkçe kalır.

## Sıradaki

0. Kendi rezervasyon motorumuz (teklif, 15 dk tutma, onay) + ödeme katmanı (iyzico) — ADR-002.

1. Kimlik ve roller (2FA, sahip/BY/FU); onayı yalnızca sahip verebilsin. O zamana kadar kayıtlı bütçe API'leri dışarı açılmaz.
2. Uygulama veritabanına tablo sahibi olmayan bir rolle bağlansın (RLS'in gerçekten devreye girmesi için).
3. Bütçe Excel'inin "Aktarım" sayfasından içe aktarma.
4. Bütçe skill'ini anahtar listesiyle hizalama.
