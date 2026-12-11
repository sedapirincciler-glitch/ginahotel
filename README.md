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
| Kendi rezervasyon motorumuz | `src/modules/booking/`, `src/api/v1/booking.ts`, ADR-008 | Teklif (fiyat sunucuda, kısıtlar), 15 dk tutma (fazla satış yok), ön ödeme / tam ödeme / otelde ödeme, imzalı ödeme bildirimi + sağlayıcıdan yeniden okuma, süresi dolan tutma, geç gelen ödemede iade işi. Ödeme şimdilik sahte sağlayıcıyla; iyzico adaptörü bekliyor |
| Folyo (misafir hesabı) | `src/modules/folio/`, ADR-008 | Konaklama, ekstra, ödeme (online, POS, nakit, havale, OTA), iade. Satır silinmez, ters kayıtla düzeltilir; bakiye sıfırsa kapanır |
| PMS kurulumu ve resepsiyon | `src/modules/pms/setup.ts`, `operations.ts`, `src/api/v1/pms.ts`, ADR-009 | Oda tipi, oda, fiyat planı, tarih aralığına toplu fiyat/kısıt (hafta günü seçimiyle), arızalı oda; takvim, liste, elle rezervasyon, oda atama, check-in/out, iptal |
| PMS ön yüzü (TR/EN) | `web/src/app/` | Takvim, rezervasyonlar, rezervasyon + folyo, yeni rezervasyon, fiyat ve kısıtlar, odalar ve planlar, uyarılar. React; metinler `web/src/i18n.ts` |
| Tarayıcı demosu | `web/src/demo/`, `npm run demo:build` | Sunucusuz demo: PostgreSQL tarayıcıda (PGlite), aynı migration'lar ve modüller; kanal simülatörü ve web rezervasyonu. `npm run demo:smoke` Node'da dener |
| Giriş ekranları (gerçek uygulama) | `web/src/auth/`, `web/src/main.tsx`, `npm run build` | Şifre → doğrulama kodu; ilk girişte 2FA kurulumu (QR), kurtarma kodları; davet kabulü (`#invite=`); çıkış, otel seçimi. API ön yüzü aynı adresten sunar |
| Performans ve bütçe-gerçekleşen | `src/modules/budget/performance.ts`, `src/api/v1/performance.ts`, `web/src/app/Performance.tsx`, ADR-011 | PMS'ten aylık gerçekleşen ve alınmış, bütçe sapması (fiyat ve hacim etkisi), yıl sonu tahmini; geçen yıldan bütçe önerisi (kaynak etiketli) |
| Giden e-posta | `src/modules/notify/email.ts`, ADR-012 | İş kuyruğundan gönderim, şifreli davet bağlantısı, TR/EN şablon, yeniden deneme ve uyarı. Sağlayıcı adaptörü K-05 kararını bekliyor; sahte sağlayıcıyla test ediliyor |
| Otel ekibi ekranı | `web/src/app/Team.tsx` | Üyeler, roller, davet (bağlantı şimdilik elle gönderilir), ekipten çıkarma; personel bu sayfayı görmez |
| Paketleme | `Dockerfile`, `docs/deploy/README.md` | Her barındırma planında aynı imaj; `/health`, güvenlik başlıkları, düzgün kapanma, kilitli şema güncellemesi |
| Arayüz dili | `PATCH /v1/me` | Kullanıcı başına `tr` / `en` (ADR-007) |
| Worker | `src/worker.ts` (`npm run worker`) | 15 sn'de bir: süresi dolan tutmalar, entegrasyon işleri (iade vb.) |
| Entegrasyon katmanı | `src/integration/`, ADR-003 | Şifreli bağlantılar, gelen kutusu, iş kuyruğu, hata sınıfları, çağrı kaydı, sağlık; sözleşmeler `src/integration/contracts/` |
| Test konsolu | `tools/api-test/` | Cenk için; `node tools/api-test/build.mjs` ile üretilir |

## Çalıştırma

```bash
npm install
export DATABASE_URL=postgres://gina:gina@localhost/gina
npm test          # motor + API + veritabanı testleri (geçici test veritabanı açar)
npm run dev       # http://localhost:3000/docs
npm run worker    # arka plan işleri (aynı kod, ayrı süreç)
npm run build     # canlı için: dist/ (sunucu, worker) + web/dist-app (ön yüz)

# İlk GinaHotel yöneticisi (şifre ortam değişkeninde, kabuk geçmişine düşmesin)
ADMIN_PASSWORD='...' npm run admin:create -- cenk@ginahotel.com "Cenk"
```

Canlıda zorunlu ortam değişkenleri: `NODE_ENV=production`, `DATA_REGION` (`eu` varsayılan, ADR-010), `ENCRYPTION_KEY_V1` (32 bayt, base64; 2FA sırları ve entegrasyon anahtarları bununla şifrelenir), ters vekil arkasındaysa `TRUST_PROXY=1`.

## Anahtar kuralları

- Yayımlanan bir anahtarın adı ve anlamı değişmez, silinmez; gerekirse `deprecated` işaretlenir.
- Yeni anahtar eklenince `KEY_VERSION` bir artar.

## Dil kuralları (ADR-007)

- Yazılımın dili İngilizce: kod, dosya ve klasör adları, veritabanı tabloları, sütunlar ve durum değerleri, API, hata kodları, yorumlar.
- Kullanıcının gördüğü her metin dil dosyalarından gelir (Türkçe ve İngilizce; diğer diller paket olarak eklenir). API metin değil kod döner (`budget_locked`, `CHN-OVERBOOKING`).
- Türkçe kalanlar: özel adlar ve veriler (Excel'deki "Aktarım" sayfası, e-Fatura, GİB, gider kategori etiketleri) ve proje dokümanları (ADR'ler, mimari sayfa).

## Sıradaki

Bekleyen kararların tam listesi proje dokümanlarında: `claude/Kararlar.md`.

1. Bütçe giriş ekranı: Excel yükleme, form ya da ikisi (K-01). PMS'ten dolan kısım hazır (ADR-011).
2. **Karar bekleyenler:** barındırma (Plan A / B / B2, ADR-010) → sağlayıcıya özel kurulum dosyası; e-posta sağlayıcısı (Postmark / Resend) → yalnızca adaptör (katman hazır, ADR-012); Channex test hesabı → Channex adaptörü.
3. iyzico adaptörü (sandbox): sahte sağlayıcının geçtiği testlerin aynısından geçmeli.
4. Bütçe Excel'inin "Aktarım" sayfasından içe aktarma (K-01'e bağlı).
