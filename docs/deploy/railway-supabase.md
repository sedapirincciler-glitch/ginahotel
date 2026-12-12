# Plan B kurulumu: Supabase + Railway (+ Resend, sonra Cloudflare)

Karar: ADR-010, 12 Aralık 2026. Genel kurallar (ortam değişkenleri, sağlık kontrolü, yayın akışı): [README.md](README.md).

Sonuç: GitHub'da `main` dalına giden her değişiklik Railway'de kendiliğinden derlenir ve yayına çıkar. `/health` yeşil olmadan trafik yeni sürüme geçmez.

**Sıra önemli:** önce Supabase (veritabanı adresi lazım), sonra Railway, en son alan adı.

---

## 0. Güvenlik önlemleri (Railway'in Ekim 2026 olayı yüzünden)

- Supabase, Railway, Resend, GitHub ve GoDaddy hesaplarının hepsinde **iki adımlı doğrulama** açık olsun.
- Gizli değerler (veritabanı şifresi, `ENCRYPTION_KEY_V1`, Resend anahtarı) **yalnızca** ilgili panele ve şifre yöneticisine girilir. Sohbete, e-postaya, koda yazılmaz.
- Veritabanına Railway için **ayrı bir kullanıcı** açılır (adım 1.4). Supabase'in ana `postgres` şifresi Railway'e hiç girilmez.
- Railway bir olay daha duyurursa: veritabanı şifresi ve Resend anahtarı değiştirilir. `ENCRYPTION_KEY_V1` değişirse 2FA ve entegrasyon anahtarları yeniden kurulur (bkz. README).

## 1. Supabase (veritabanı)

1. supabase.com → yeni organizasyon → **Pro** plan → yeni proje.
   - Ad: `ginahotel-eu` · Bölge: **Central EU (Frankfurt)** · Veritabanı şifresi: uzun, rastgele; şifre yöneticisine kaydet.
2. **Data API'yi kapat:** Project Settings → Data API → **Enable Data API** kapalı. Açık kalırsa tablolar internetten okunabilir hâle gelebilir.
3. Authentication kullanılmaz; hiçbir şey açma.
4. **Uygulama kullanıcısı:** SQL Editor'de çalıştır (şifreyi kendin üret, şifre yöneticisine kaydet):

   ```sql
   -- Railway bu kullanıcıyla bağlanır; tablolar onun olur, migration'ları o çalıştırır.
   create role gina_owner login password 'BURAYA_UZUN_RASTGELE_ŞİFRE' createrole;
   grant create on schema public to gina_owner;
   grant gina_owner to postgres;   -- aşağıdaki varsayılan yetki satırları için
   -- Supabase'in internete açık rolleri bizim tablolarımızı görmesin
   alter default privileges for role gina_owner in schema public revoke all on tables from anon, authenticated;
   alter default privileges for role gina_owner in schema public revoke all on sequences from anon, authenticated;
   alter default privileges for role gina_owner in schema public revoke all on functions from anon, authenticated;
   ```

   Uygulama her işlemi `gina_app` rolüyle yapar (RLS, ADR-006); `gina_app` rolünü ilk açılışta migration'lar kurar.
5. **Bağlantı adresi:** Üstteki **Connect** → **Session pooler** (port **5432**, adresi `...pooler.supabase.com`).
   - *Direct connection* kullanılmaz: IPv6, Railway dışarıya IPv6 ile bağlanamıyor.
   - *Transaction pooler* (6543) kullanılmaz: migration kilidi ve oturum ayarları oturum modunda çalışır.
   - Kullanıcı adını `postgres.<proje-kodu>` yerine `gina_owner.<proje-kodu>` yap, şifreyi adım 4'teki yap. Sonuna `sslmode` **ekleme**.
   - Örnek biçim: `postgresql://gina_owner.abcd1234:ŞİFRE@aws-0-eu-central-1.pooler.supabase.com:5432/postgres`
6. **Sertifika:** Project Settings → Database → **SSL Configuration** → sertifikayı indir. Dosyanın içeriğini (`-----BEGIN CERTIFICATE-----` dahil) Railway'de `DATABASE_CA_CERT` olarak gireceksin. **Enforce SSL** açık olsun.
7. **Yedek:** Pro planda günlük yedek var (7 gün). Canlıya geçmeden bir kez geri yüklemeyi dene (README kontrol listesi).

## 2. Railway (API ve worker)

1. railway.com → **Pro** plan → New Project → **Deploy from GitHub repo** → `sedapirincciler-glitch/ginahotel`.
   - Railway kök dizindeki `Dockerfile`'ı kendiliğinden kullanır. Repoda `railway.json` yok ve eklenmeyecek: Railway bu yöntemi kullanımdan kaldırdı. Ayarlar panelden yapılır.
2. İlk servisin adı **`api`**. Settings:
   - Region: **EU West (Amsterdam)**
   - Branch: `main` (her gönderimde kendiliğinden yayın)
   - Healthcheck Path: `/health`
   - Restart policy: On failure
   - Networking → **Generate Domain** (ilk deneme adresi; alan adı adım 4'te)
3. `api` → **Variables** (Raw Editor ile hepsini birden girebilirsin):

   | Değişken | Değer |
   |---|---|
   | `NODE_ENV` | `production` |
   | `DATA_REGION` | `eu` |
   | `TRUST_PROXY` | `1` |
   | `DATABASE_URL` | adım 1.5'teki adres |
   | `DATABASE_CA_CERT` | adım 1.6'daki sertifikanın içeriği |
   | `DB_POOL_MAX` | `8` |
   | `ENCRYPTION_KEY_V1` | `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` ile üret; **şifre yöneticisine de kaydet** |
   | `APP_URL` | önce Railway'in verdiği `https://...up.railway.app`, alan adı bağlanınca `https://app.ginahotel.com` |

   `PORT`'u girme, Railway kendisi verir.
4. **Worker:** Aynı projede servisi çoğalt (… → Duplicate) ya da aynı repodan ikinci servis aç, adı **`worker`**.
   - Settings → **Custom Start Command:** `node --enable-source-maps dist/worker.js`
   - Healthcheck Path: boş · Domain: yok
   - Variables: `api` ile aynı (`DATABASE_URL`, `DATABASE_CA_CERT`, `ENCRYPTION_KEY_V1`, `DATA_REGION`, `NODE_ENV`, `APP_URL`, e-posta değişkenleri). `DB_POOL_MAX` = `3`. Railway'de değişkeni diğer servisten referansla alabilirsin (`${{api.DATABASE_URL}}`), böylece bir yerde değişir.
5. İlk yayından sonra `https://...up.railway.app/health` → `{"ok":true}`. İlk açılışta migration'lar çalışır; birkaç saniye sürebilir.
6. **İlk yönetici:** `api` servisinde (… → **Shell** ya da Railway CLI `railway ssh`):

   ```sh
   ADMIN_PASSWORD='GÜÇLÜ_ŞİFRE' node dist/create-admin.js seda@ginahotel.com "Seda Pirinççiler"
   ```

   İlk girişte 2FA kurulur; kurtarma kodlarını sakla.

## 3. Resend (e-posta)

1. resend.com → Domains → `ginahotel.com` ekle, bölge **Ireland (eu-west-1)**.
2. Resend'in verdiği DNS kayıtlarını (DKIM `TXT`, gönderim alt alanı için `MX` ve SPF `TXT`) **GoDaddy'de yeni satır olarak** ekle. Mevcut Google e-posta kayıtlarına dokunma. Resend kendi alt alanını (`send.` gibi) kullandığı için Google'ın kayıtlarıyla çakışmaz.
3. API Keys → yalnızca **Sending access**, yalnızca `ginahotel.com` için anahtar üret.
4. Railway'de `api` ve `worker` değişkenlerine ekle:

   | Değişken | Değer |
   |---|---|
   | `EMAIL_PROVIDER` | `resend` |
   | `RESEND_API_KEY` | adım 3'teki anahtar |
   | `EMAIL_FROM` | `GinaHotel <no-reply@ginahotel.com>` |
   | `TEAM_EMAIL` | ekip adresi (isteğe bağlı) |

## 4. Alan adı (GoDaddy, Cloudflare sonra)

1. Railway → `api` → Settings → Networking → **Custom Domain** → `app.ginahotel.com`, sonra `api.ginahotel.com`. Railway her biri için bir hedef adres (ve gerekirse doğrulama kaydı) verir.
2. GoDaddy → `ginahotel.com` → DNS → **Yeni kayıt**: Railway'in verdiği `CNAME` (ve varsa `TXT`) kayıtları. Ayrıntı ve dokunulmayacak kayıtlar: proje belgesi `Barindirma_ve_Alan_Adi.md`.
3. Railway'de alan adı yeşil olunca `APP_URL`'i `https://app.ginahotel.com` yap.
4. **Cloudflare:** DNS'i GoDaddy'den taşımak (17 kayıt, e-posta dahil) ayrı ve dikkatli bir adım; ilk gün şart değil. Taşırken `app` ve `api` kayıtları önce "DNS only" (gri bulut) girilir, Railway sertifikası alındıktan sonra proxy açılır.

## 5. Yayın akışı

1. Değişiklik → `npm test` (PostgreSQL ile) ve `npm run build` geçer → `main`'e gönderilir.
2. Railway `api` ve `worker`'ı derler ve başlatır. `api` için `/health` yeşil olmadan trafik geçmez.
3. Sorun olursa Railway → Deployments → önceki sürüm → **Redeploy**. Şema yalnızca ileri gider (migration'lar yalnızca ekleme yapar).

## 6. KVKK envanteri

Supabase (AB), Railway (AB; kayıtları ABD'de), Resend (ABD), Cloudflare (taşındığında) alt işleyen olarak yazılır (ADR-010 R-06, ADR-003).
