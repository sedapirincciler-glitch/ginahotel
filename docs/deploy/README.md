# Kurulum ve işletme (her barındırma planında aynı)

Sağlayıcı kararı: ADR-010, **Plan B seçildi** (Supabase + Railway + Cloudflare + Resend). Bu belge her planda geçerli; Plan B için adım adım kurulum: [`railway-supabase.md`](railway-supabase.md).

## Ne çalışır

| Süreç | Komut | Not |
|---|---|---|
| API + ön yüz | `node dist/server.js` (imajın varsayılanı) | `app.` ve `api.` aynı servise yönlenir; ön yüz `/` adresinde, API `/v1` altında, belgeler `/docs` |
| Arka plan süreci (worker) | `node dist/worker.js` | Süresi dolan tutmalar, iadeler, entegrasyon işleri; 15 sn'de bir |
| İlk yönetici | `ADMIN_PASSWORD='...' node dist/create-admin.js <e-posta> "<Ad>"` | Bir kez; ilk girişte 2FA kurulumu istenir |

İkisi de aynı Docker imajından çalışır (`Dockerfile`). Veritabanı şeması başlarken kendiliğinden güncellenir; API ve worker aynı anda başlasa da kilit sayesinde yalnızca biri günceller.

## Ortam değişkenleri (platformun panelinden girilir, koda ve sohbete yazılmaz)

| Değişken | Zorunlu | Açıklama |
|---|---|---|
| `DATABASE_URL` | Evet | PostgreSQL bağlantısı (yönetilen veritabanının verdiği adres, TLS ile) |
| `DATABASE_CA_CERT` | Plan B'de evet | Veritabanının CA sertifikası (PEM metni). Verilirse bağlantı şifreli ve doğrulanmış olur; o zaman `DATABASE_URL`'e `sslmode` yazılmaz |
| `DB_POOL_MAX` | Hayır (10) | Süreç başına en çok veritabanı bağlantısı. Plan B: `api` 8, `worker` 3 |
| `ENCRYPTION_KEY_V1` | Evet | 32 bayt, base64. 2FA sırları ve entegrasyon anahtarları bununla şifrelenir. **Kaybolursa kullanıcılar 2FA'yı yeniden kurar, entegrasyon anahtarları yeniden girilir.** Bir şifre yöneticisinde de saklayın |
| `DATA_REGION` | Hayır (`eu`) | ADR-010; bilinmeyen değerle uygulama başlamaz |
| `EMAIL_PROVIDER` | Hayır | ADR-012. Boşsa e-posta kapalı, davet bağlantısı ekranda gösterilir. Canlıda `resend` |
| `RESEND_API_KEY` | `EMAIL_PROVIDER=resend` ise | Resend panelinden, yalnızca gönderme yetkili anahtar. Gizli; yalnızca barındırma panelinde girilir |
| `TEAM_EMAIL` | İsteğe bağlı | Danışmanlık taleplerinin gideceği GinaHotel ekip adresi (K-36), ör. ekip@ginahotel.com. Yoksa talep yalnızca uyarı açar |
| `EMAIL_FROM` | `EMAIL_PROVIDER` varsa | Ör. `GinaHotel <no-reply@ginahotel.com>` |
| `APP_URL` | `EMAIL_PROVIDER` varsa | Uygulamanın adresi, https (ör. `https://app.ginahotel.com`); davet bağlantısı bununla kurulur |
| `TRUST_PROXY` | Evet (`1`) | Platformun yük dengeleyicisi arkasında gerçek istemci IP'si (hız sınırı ve kilitleme için) |
| `PORT` | Platform verir | Varsayılan 3000 |
| `WORKER_INTERVAL_MS` | Hayır | Worker sıklığı, varsayılan 15000 |

Anahtar üretmek: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`

## Sağlık kontrolü

`GET /health` → `{"ok":true}` (veritabanı da cevap veriyorsa), yoksa 503. Platform bunu yeni sürümü trafiğe almadan önce kontrol eder. Railway canlıdayken izlemez; süreç çökerse yeniden başlatır (Restart Policy: On Failure). Sürekli izleme için dış bir izleme servisi `/health`'i birkaç dakikada bir çağırır (**servis seçilecek**).

Veritabanı ya da havuz boşta bir bağlantıyı kapatırsa süreç düşmez; havuz yeni bağlantı açar (`src/db.ts`).

## Güvenlik başlıkları

Ön yüz sayfası katı bir içerik güvenlik politikasıyla (CSP) gelir: yalnızca kendi dosyaları ve Google Fonts yüklenir, başka siteye bağlanılmaz, başka bir sitenin içine gömülemez. Her cevapta `nosniff`, `no-referrer` ve HSTS var.

## Yayın akışı

1. Kod GitHub'a gönderilmeden önce `npm test` (PostgreSQL ile) ve `npm run build` geçer.
2. Platform `main` dalını izler: imajı derler (`npm run build` başarısızsa derleme durur), yeni sürümü başlatır, `/health` yeşil olunca trafiği ona verir.
3. Eski sürüm SIGTERM alır, açık istekleri bitirir, kapanır.
4. Sorun olursa platformun panelinden önceki sürüme dönülür. Veritabanı şeması yalnızca ileri gider; geri dönülecek sürüm yeni şemayla çalışabilmelidir (migration'lar yalnızca ekleme yapar).

## Davet bağlantısı

`https://app.ginahotel.com/#invite=<token>`. Token adresin `#` kısmında olduğu için sunucuya, kayıtlara ve ara sunuculara gitmez. Davet e-postası Resend ile gider (K-05); `EMAIL_PROVIDER` boşsa bağlantı ekranda gösterilir.

## Kontrol listesi (canlıya geçmeden)

- [ ] `ENCRYPTION_KEY_V1` üretildi, platforma ve şifre yöneticisine girildi
- [ ] Veritabanı yedeği açık, bir kez geri yükleme denendi
- [ ] (Plan B) Supabase Data API kapalı, Supabase Auth kullanılmıyor
- [ ] (Plan B) Kontrol sorgusu: `anon`/`authenticated` tablo yetkisi 0 (`railway-supabase.md` adım 2.7)
- [ ] (Plan B) Supabase havuz boyutu ≥ 25
- [ ] Dış izleme `/health`'i çağırıyor
- [ ] `TRUST_PROXY=1`
- [ ] İlk yönetici oluşturuldu, 2FA kuruldu, kurtarma kodları saklandı
- [ ] `app.` ve `api.` CNAME kayıtları girildi, HTTPS aktif
- [ ] OWASP ZAP otomatik taraması (zaman planı, Mart)
