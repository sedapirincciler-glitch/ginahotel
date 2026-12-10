# GinaHotel platformu

Sahip paneli ve modülleri. Mimari: `Sistem_Mimarisi.md` (GinaHotel projesi) — TypeScript, modüler monolit, PostgreSQL.

## Şu an olanlar

| Parça | Yer | Not |
|---|---|---|
| Bütçe hesap motoru | `src/moduller/butce/` | `ginahotel-butce` skill'inin Excel'iyle birebir aynı sonuç (testle doğrulanır) |
| Anahtar listesi (v1) | `src/moduller/butce/anahtarlar.ts` | Tek kaynak. Anahtarlar İngilizce; R01–R03 ve G01–G12 Excel kodlarıyla aynı |
| API v1 | `src/api/v1/budgets.ts` | `GET /v1/budget-keys`, `POST /v1/budgets/calculate`; dokümantasyon `/docs` |

## Çalıştırma

```bash
npm install
npm test          # motor + API testleri
npm run dev       # http://localhost:3000/docs
```

## Anahtar kuralları

- Yayımlanan bir anahtarın adı ve anlamı değişmez, silinmez; gerekirse `deprecated` işaretlenir.
- Yeni anahtar eklenince `ANAHTAR_SURUMU` bir artar.
- API sözleşmesi İngilizcedir; iç modül adları Türkçe kalır.

## Sıradaki

1. PostgreSQL şeması: otel, bütçe, versiyon, `butce_kalemi` (anahtarlarla), RLS.
2. Bütçe kaydetme / versiyonlama / onaylama API'leri (VER-01..04).
3. Bütçe Excel'inin "Aktarım" sayfasından içe aktarma.
4. Bütçe skill'ini anahtar listesiyle hizalama.
