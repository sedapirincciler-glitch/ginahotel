# Plan B kurulumu: Supabase + Railway (+ Resend, sonra Cloudflare)

Karar: ADR-010, 12 Aralık 2026 (bağlantılar ve veri akışı: ADR-010 "Ek: Plan B bağlantıları"). Genel kurallar (ortam değişkenleri, yayın akışı): [README.md](README.md).

Sonuç: GitHub'da `main` dalına giden her değişiklik Railway'de kendiliğinden derlenir ve yayına çıkar. `/health` yeşil olmadan trafik yeni sürüme geçmez.

**Sıra önemli:** önce Supabase (veritabanı adresi lazım), sonra Railway, sonra Resend, en son alan adı.

Son kontrol: 12 Aralık 2026, Supabase ve Railway'in resmi belgelerine göre. Panelde bir ad farklıysa en yakın seçeneği seç, bu belgeye not düş.

---

## 0. Güvenlik önlemleri (Railway'in Ekim 2026 olayı yüzünden)

- Supabase, Railway, Resend, GitHub ve GoDaddy hesaplarının hepsinde **iki adımlı doğrulama** açık olsun.
- Gizli değerler (veritabanı şifresi, `ENCRYPTION_KEY_V1`, Resend anahtarı) **yalnızca** ilgili panele ve şifre yöneticisine girilir. Sohbete, e-postaya, koda yazılmaz.
- Veritabanına Railway için **ayrı bir kullanıcı** açılır (adım 1.5). Supabase'in ana `postgres` şifresi Railway'e hiç girilmez.
- Railway bir olay daha duyurursa: `gina_owner` şifresi ve Resend anahtarı değiştirilir. `ENCRYPTION_KEY_V1` değişirse 2FA ve entegrasyon anahtarları yeniden kurulur (bkz. README).

## 1. Supabase (veritabanı)

1. supabase.com → yeni organizasyon → **Pro** plan → yeni proje.
   - Ad: `ginahotel-eu` · Bölge: **Central EU (Frankfurt)** · Veritabanı şifresi: uzun, rastgele; şifre yöneticisine kaydet.
   - Oluşturma ekranında Data API seçenekleri varsa: **Data API kapalı**, "Automatically expose new tables" işaretsiz.
2. **Data API'yi kapat** (oluştururken kapatmadıysan): Data API sayfası → **Enable Data API** kapalı. Kapalıyken Supabase'in otomatik REST/GraphQL adresleri hiç cevap vermez.
3. Authentication kullanılmaz; hiçbir şey açma.
4. **Havuz boyutu:** Database → Settings → Connection pooling → **Pool Size** en az **25**. (Uygulama en çok 11 bağlantı açar; yayın sırasında eski ve yeni sürüm kısa süre birlikte çalışır, 22'ye çıkabilir. Micro sunucunun sınırı 60 doğrudan bağlantı, 200 havuz istemcisi.)
5. **Uygulama kullanıcısı:** SQL Editor'de çalıştır.
   - Şifreyi kendin üret: **yalnızca harf ve rakam, 32+ karakter** (ör. şifre yöneticisinde "sembol yok"). Sembol olursa bağlantı adresinde kodlanması gerekir, hata kaynağı olur.
   - Şifreyi şifre yöneticisine kaydet.

   ```sql
   -- Railway bu kullanıcıyla bağlanır; tablolar onun olur, migration'ları o çalıştırır.
   -- createrole: ilk açılışta uygulamanın kısıtlı rolü gina_app'i kurmak için (ADR-006).
   create role gina_owner login password 'BURAYA_UZUN_RASTGELE_ŞİFRE' createrole;
   grant create on schema public to gina_owner;
   -- Supabase panelindeki tablo görünümü ve SQL Editor bizim tabloları görebilsin
   grant gina_owner to postgres;
   ```

   - Çalıştırdıktan sonra sorguyu SQL Editor'deki kayıtlı sorgulardan **sil** (şifre içinde kalmasın).
   - `anon` ve `authenticated` rolleri için ayrıca bir şey yapma: tablolar `gina_owner`'ın olduğu için bu rollere yetki verilmez (adım 2.7'de kontrol edilir).
6. **Bağlantı adresi:** Üstteki **Connect** → **Session pooler** (port **5432**).
   - Adresi panelden **kopyala**, elle yazma: sunucu adı (`aws-0-…` ya da `aws-1-…`) projeye göre değişir, tahmin edilemez.
   - *Direct connection* kullanılmaz: IPv6, Railway dışarıya IPv6 ile bağlanamıyor.
   - *Transaction pooler* (6543) kullanılmaz: migration kilidi ve rol değiştirme oturum modunda çalışır.
   - Kullanıcı adını `postgres.<proje-kodu>` yerine **`gina_owner.<proje-kodu>`** yap (proje kodunu silme; yoksa "Tenant or user not found" hatası), şifreyi adım 5'teki yap. Sonuna `sslmode` **ekleme**.
   - Biçim: `postgresql://gina_owner.<proje-kodu>:ŞİFRE@<panelden-kopyalanan-sunucu>.pooler.supabase.com:5432/postgres`
7. **Sertifika:** Database → Settings → **SSL Configuration** → **Download certificate**. Dosyayı bir metin düzenleyicide aç; içeriğin tamamını (`-----BEGIN CERTIFICATE-----` ve `-----END CERTIFICATE-----` dahil) Railway'de `DATABASE_CA_CERT` olarak gireceksin. Aynı bölümde **Enforce SSL** açık olsun.
8. **Yedek:** Pro planda günlük yedek var (7 gün). Canlıya geçmeden bir kez geri yüklemeyi dene (README kontrol listesi).

## 2. Railway (API ve worker)

1. railway.com → **Pro** plan → New Project → **Deploy from GitHub repo** → `sedapirincciler-glitch/ginahotel`.
   - Railway kök dizindeki `Dockerfile`'ı kendiliğinden kullanır. Repoda `railway.json` yok ve eklenmeyecek: Railway bu yöntemi kullanımdan kaldırdı. Ayarlar panelden yapılır.
   - İlk derleme değişkenler girilmeden başlayıp hata verebilir; sorun değil, adım 3'ten sonra yeniden yayınlanır.
2. İlk servisin adı **`api`**. Settings:
   - Region: **EU West Metal (Amsterdam, Netherlands)**
   - Branch: `main` (her gönderimde kendiliğinden yayın)
   - Healthcheck Path: `/health` (Railway bunu yalnızca yayın anında kontrol eder; canlıdaki sürekli izleme ayrı, bkz. adım 2.8)
   - Restart Policy: **On Failure**
   - Start Command: boş bırak (imajın varsayılanı API'yi başlatır)
   - Networking → **Generate Domain** (ilk deneme adresi; alan adı adım 4'te)
3. `api` → **Variables** (Raw Editor ile hepsini birden girebilirsin):

   | Değişken | Değer |
   |---|---|
   | `NODE_ENV` | `production` |
   | `DATA_REGION` | `eu` |
   | `TRUST_PROXY` | `1` |
   | `DATABASE_URL` | adım 1.6'daki adres |
   | `DATABASE_CA_CERT` | adım 1.7'deki sertifikanın içeriği |
   | `DB_POOL_MAX` | `8` |
   | `ENCRYPTION_KEY_V1` | `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` ile üret; **şifre yöneticisine de kaydet** |
   | `APP_URL` | önce Railway'in verdiği `https://...up.railway.app`, alan adı bağlanınca `https://app.ginahotel.com` |

   `PORT`'u girme, Railway kendisi verir.
4. **Worker:** Aynı projede `api` servisini çoğalt (servis → … → **Duplicate**) ya da aynı repodan ikinci servis aç, adı **`worker`**.
   - Settings → **Custom Start Command:** `node --enable-source-maps dist/worker.js`
   - Region: `api` ile aynı (Amsterdam) · Restart Policy: On Failure
   - Healthcheck Path: **boş** · Public domain: **yok** (çoğaltınca geldiyse sil)
   - Variables: `api` ile aynı, yalnızca `DB_POOL_MAX` = `3`. Değeri elle kopyalamak yerine referans verebilirsin: `DATABASE_URL` = `${{api.DATABASE_URL}}` (aynısı `DATABASE_CA_CERT`, `ENCRYPTION_KEY_V1`, e-posta değişkenleri için). Böylece şifre bir yerde değişir.
5. İlk yayından sonra `https://...up.railway.app/health` → `{"ok":true}`. İlk açılışta migration'lar çalışır; birkaç saniye sürebilir. `api` ve `worker` aynı anda başlasa da kilit sayesinde yalnızca biri çalıştırır.
6. **İlk yönetici:** `api` servisinde (… → **Shell** ya da Railway CLI `railway ssh`):

   ```sh
   ADMIN_PASSWORD='GÜÇLÜ_ŞİFRE' node dist/create-admin.js seda@ginahotel.com "Seda Pirinççiler"
   ```

   İlk girişte 2FA kurulur; kurtarma kodlarını sakla.
7. **Kontrol (Supabase SQL Editor'de):**

   ```sql
   select current_setting('server_version') as surum,
          (select count(*) from pg_tables where schemaname = 'public' and tableowner = 'gina_owner') as bizim_tablolar,
          (select count(*) from information_schema.role_table_grants
            where table_schema = 'public' and grantee in ('anon', 'authenticated')) as disariya_acik_yetki,
          (select count(*) from schema_migrations) as migration;
   ```

   Beklenen: `bizim_tablolar` 50'den fazla, **`disariya_acik_yetki` = 0**, `migration` = repodaki `db/migrations` dosya sayısı. `disariya_acik_yetki` 0 değilse canlıya geçme, mimara sor.
8. **Sürekli izleme:** Railway yayından sonra `/health`'i izlemez; süreç çökerse yeniden başlatır, ama veritabanı erişilemezse haber vermez. Bir dış izleme servisi `https://app.ginahotel.com/health`'i 5 dakikada bir çağırsın ve e-posta atsın (servis seçimi açık, bkz. README).

## 3. Resend (e-posta)

1. resend.com → Domains → `ginahotel.com` ekle, bölge **Ireland (eu-west-1)**.
   - **Receiving (gelen e-posta) açma.** Kök alan adında açılırsa `ginahotel.com`'a gelen e-postaları Google yerine Resend almaya başlayabilir.
   - "Auto Configure" düğmesini kullanma; kayıtları elle gir, neyin eklendiğini gör.
2. Resend'in verdiği kayıtları **GoDaddy → DNS → Add New Record** ile yeni satır olarak ekle. Değerleri Resend panelinden kopyala; "Ad" alanına alan adını yazma (`send`, `send.ginahotel.com` değil):

   | Tür | Ad | Değer | Öncelik |
   |---|---|---|---|
   | MX | `send` | Resend'in verdiği (`feedback-smtp…amazonses.com`) | 10 |
   | TXT | `send` | Resend'in verdiği SPF (`v=spf1 include:amazonses.com ~all`) | – |
   | TXT | `resend._domainkey` | Resend'in verdiği DKIM (`p=…`) | – |

   - Google'ın kayıtlarına (kökteki `@` MX'ler, kökteki SPF `TXT`, `google._domainkey`) **dokunma.** Resend'in kayıtları `send.` alt alanında ve `resend._domainkey`'de; ad farklı olduğu için çakışmaz.
   - `send` adında başka bir kayıt (özellikle `CNAME`) varsa önce bana sor.
   - `_dmarc` kaydı: zaten varsa ikincisini ekleme. Yoksa şimdilik ekleme; ayrı adım (Google e-postasını da etkiler).
3. Resend'de **Verify** → yeşil olana kadar bekle (genelde dakikalar, en çok 72 saat).
4. API Keys → yalnızca **Sending access**, yalnızca `ginahotel.com` için anahtar üret.
5. Railway'de `api` değişkenlerine ekle, `worker`'a referansla ver:

   | Değişken | Değer |
   |---|---|
   | `EMAIL_PROVIDER` | `resend` |
   | `RESEND_API_KEY` | adım 4'teki anahtar |
   | `EMAIL_FROM` | `GinaHotel <no-reply@ginahotel.com>` |
   | `TEAM_EMAIL` | ekip adresi (isteğe bağlı) |

## 4. Alan adı (GoDaddy, Cloudflare sonra)

1. Railway → `api` → Settings → Networking → **+ Custom Domain** → `app.ginahotel.com`; sonra aynı şekilde `api.ginahotel.com`. Port sorulursa uygulamanın dinlediği port (Railway'in önerdiği) seçilir.
2. Railway her biri için **iki kayıt** verir: bir `CNAME` ve bir `TXT` (sahiplik doğrulaması). **İkisi de gerekli**; yalnızca `CNAME` ile doğrulanmaz.
3. GoDaddy → `ginahotel.com` → DNS → **Add New Record**: Railway'in verdiği `CNAME` ve `TXT` kayıtları, adları ve değerleri panelden kopyalanarak. Ayrıntı ve dokunulmayacak kayıtlar: proje belgesi `Barindirma_ve_Alan_Adi.md`.
4. Railway'de alan adı yeşil olunca (sertifika genelde 1 saat içinde) `APP_URL`'i `https://app.ginahotel.com` yap.
5. **Cloudflare:** DNS'i GoDaddy'den taşımak (17 kayıt, e-posta dahil) ayrı ve dikkatli bir adım; ilk gün şart değil. Taşırken `app` ve `api` kayıtları **"DNS only" (gri bulut)** kalır. Proxy (turuncu bulut) açılacaksa Cloudflare SSL/TLS ayarı **Full** olmalı (Railway'e göre "Full (Strict)" düzgün çalışmıyor); bu ayrı bir karardır.

## 5. Yayın akışı

1. Değişiklik → `npm test` (PostgreSQL ile) ve `npm run build` geçer → `main`'e gönderilir.
2. Railway `api` ve `worker`'ı derler ve başlatır. `api` için `/health` yeşil olmadan trafik geçmez.
3. Sorun olursa Railway → Deployments → önceki sürüm → **Redeploy**. Şema yalnızca ileri gider (migration'lar yalnızca ekleme yapar).

## 6. KVKK envanteri

Supabase (AB), Railway (AB; kayıtları ABD'de), Resend (ABD şirketi, gönderim AB bölgesinden), Cloudflare (taşındığında) alt işleyen olarak yazılır (ADR-010 R-06, ADR-003).

## Kaynaklar (12 Aralık 2026'da okundu)

- Supabase: Connect / "Tenant or user not found" (kullanıcı adı `ROL.proje-kodu`, sunucu adı panelden), Compute and Disk (Micro: 60 doğrudan, 200 havuz istemcisi), Supavisor terimleri (havuz boyutu kullanıcı + veritabanı + mod başına), SSL Enforcement (sertifika Database Settings → SSL Configuration; havuzda da geçerli), Data API (kapalıyken hiçbir adres cevap vermez), Ekim 2026 değişikliği (yeni tablolar `anon`/`authenticated`'a otomatik açılmaz).
- Railway: Healthchecks (yalnızca yayın anında; `healthcheck.railway.app` adıyla; varsayılan 300 sn), Regions (EU West Metal, Amsterdam), Domains (`CNAME` + `TXT` ikisi de gerekli; Cloudflare proxy'de SSL "Full").
- Resend: GoDaddy rehberi (`send` MX + SPF TXT, `resend._domainkey` DKIM), "MX kayıtlarımla çakışır mı" (alt alan olduğu için çakışmaz).
